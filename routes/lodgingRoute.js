const router=require("express").Router();
const mongoose=require("mongoose");
const Category=require("../models/categoryModel"),Lodging=require("../models/lodgingModel"),Review=require("../models/lodgingReviewModel"),Business=require("../models/businessModel"),User=require("../models/userModel");
const auth=require("../middleware/authMiddleware");
const {institutions,matchInstitution,fold}=require("../utils/lodgingInstitutions");
const {ensureCategories}=require("../utils/searchService");
const {findForbiddenInObject}=require("../utils/contentPolicy");
const fail=(status,message)=>Object.assign(new Error(message),{status});
const wrap=fn=>async(req,res)=>{try{res.set("Cache-Control","private, no-store");await fn(req,res);}catch(e){if(!e.status)console.error("[lodging]",e.message);res.status(e.status||(e.name==="ValidationError"?400:500)).json({message:e.status||e.name==="ValidationError"?e.message:"No pudimos completar la operación."});}};
const oid=id=>{if(typeof id!=="string"||!mongoose.isValidObjectId(id))throw fail(400,"Identificador inválido");return new mongoose.Types.ObjectId(id);};
const activeCategory=async()=>{await ensureCategories();return Category.findOne({slug:"hospedaje",active:true}).lean();};
const requiredCategory=async()=>{const cat=await activeCategory();if(!cat)throw fail(404,"Hospedaje no disponible.");return cat;};
const escapeRegex=s=>s.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
const string=(value,max)=>{if(typeof value!=="string")return "";return value.trim().slice(0,max);};
const int=(v,fallback,max)=>{const n=Number(v??fallback);if(!Number.isInteger(n)||n<0||n>max)throw fail(400,"Página inválida");return n;};
const coordinate=(lat,lng)=>{if(lat===undefined&&lng===undefined)return null;const a=Number(lat),b=Number(lng);if(lat===""||lng===""||lat===undefined||lng===undefined||!Number.isFinite(a)||!Number.isFinite(b)||Math.abs(a)>90||Math.abs(b)>180||(a===0&&b===0))throw fail(400,"Ubicación inválida");return [b,a];};
const available={category:"hospedaje",active:true,blocked:false};
const publicStages=[
 {$lookup:{from:Business.collection.name,localField:"businessId",foreignField:"_id",as:"business",pipeline:[{$match:{blocked:{$ne:true},suspended:{$ne:true},categories:"hospedaje"}},{$project:{name:1,phone:1,logo:1}}]}},
 {$unwind:"$business"}
];
const ratings=[
 {$lookup:{from:Review.collection.name,localField:"_id",foreignField:"lodging",as:"reviews",pipeline:[{$match:{status:"approved"}},{$group:{_id:null,rating:{$avg:"$rating"},reviewCount:{$sum:1}}}]}},
 {$set:{rating:{$ifNull:[{$arrayElemAt:["$reviews.rating",0]},0]},reviewCount:{$ifNull:[{$arrayElemAt:["$reviews.reviewCount",0]},0]}}}
];
const project={$project:{name:1,subtype:1,description:1,neighborhood:1,address:1,image:1,location:1,price:1,isStudentFriendly:1,flexible:1,addressVerified:1,business:1,distanceMeters:1,rating:1,reviewCount:1,updatedAt:1}};
router.get("/config",wrap(async(req,res)=>{const cat=await activeCategory();res.json({active:!!cat,subcategories:cat?.subcategories||[],institutions:cat?institutions:[]});}));
router.get("/",wrap(async(req,res)=>{
 const cat=await requiredCategory();
 const q=string(req.query.q,120),specific=string(req.query.institution,100);
 const institution=specific?institutions.find(i=>i.slug===specific):matchInstitution(q);
 if(specific&&!institution)throw fail(400,"Institución desconocida");
 const point=institution?[institution.lng,institution.lat]:coordinate(req.query.lat,req.query.lng);
 const student=req.query.student==="1";const sort=string(req.query.sort,30)||"recommended";
 if(!["recommended","nearest","rating","price"].includes(sort))throw fail(400,"Orden inválido");
 if(sort==="nearest"&&!point)throw fail(400,"Elegí una institución o activá tu ubicación");
 const unit=string(req.query.unit,10);if(unit&&!["month","night"].includes(unit))throw fail(400,"Unidad inválida");
 if(sort==="price"&&!unit)throw fail(400,"Elegí precio por mes o noche para comparar");
 const match={...available,subtype:{$in:cat.subcategories.map(x=>x.slug)}};
 if(req.query.type){if(!cat.subcategories.some(x=>x.slug===req.query.type))throw fail(400,"Tipo inválido");match.subtype=req.query.type;}
 if(q&&!matchInstitution(q)&&!["hospedaje","alquiler estudiantes","alquiler para estudiantes","alojamiento","alojamientos"].includes(fold(q))){
  const term=fold(q);const subtype=cat.subcategories.find(x=>fold(x.name).includes(term)||term.includes(fold(x.name).split(" ")[0]));
  match.$or=[{searchText:{$regex:escapeRegex(fold(q))}},...(subtype?[{subtype:subtype.slug}]:[])];
 }
 if(unit)match["price.unit"]=unit;
 if(req.query.maxPrice!==undefined&&req.query.maxPrice!==""){const max=Number(req.query.maxPrice);if(!unit||!Number.isFinite(max)||max<=0)throw fail(400,"Elegí unidad y un presupuesto válido");match["price.amount"]={$lte:max};}
 if(req.query.ids){const ids=string(req.query.ids,2400).split(",").filter(Boolean);if(ids.length>80)throw fail(400,"Demasiados favoritos");match._id={$in:ids.map(oid)};}
 const limit=Math.max(1,int(req.query.limit,16,30)),page=int(req.query.page,0,100);
 const stages=point?[{$geoNear:{near:{type:"Point",coordinates:point},key:"location",distanceField:"distanceMeters",spherical:true,query:match}}]:[{$match:match}];
 const studentRank={$set:{studentRank:{$add:[{$cond:["$isStudentFriendly",3,0]},{$cond:[{$in:["$subtype",["pensiones-estudiantiles","residencias-universitarias"]]},3,0]},{$cond:[{$eq:["$price.unit","month"]},2,0]},{$cond:["$flexible",1,0]}]}}};
 const ordering=sort==="nearest"?{distanceMeters:1}:sort==="price"?{"price.amount":1}:sort==="rating"?{rating:-1,reviewCount:-1}:{...(student?{studentRank:-1}:{}),addressVerified:-1,rating:-1,reviewCount:-1,...(point?{distanceMeters:1}:{})};
 const rows=await Lodging.aggregate([...stages,...publicStages,...ratings,...(req.query.minRating?[{$match:{rating:{$gte:Math.min(5,Math.max(1,Number(req.query.minRating)||1))}}}]:[]),studentRank,{$sort:{...ordering,_id:1}},{$skip:page*limit},{$limit:limit+1},project]).option({maxTimeMS:5000});
 res.json({items:rows.slice(0,limit),more:rows.length>limit,institution:institution||null});
}));
router.get("/mine",auth,wrap(async(req,res)=>{
 const businesses=await Business.find({owner:oid(req.user.id),blocked:{$ne:true},suspended:{$ne:true}}).select("name address location logo categories").lean();
 const items=await Lodging.find({owner:oid(req.user.id)}).select("-searchText").sort({updatedAt:-1}).limit(100).lean();
 res.json({businesses,items});
}));
async function save(req,res){
 const cat=await requiredCategory(),data=req.body||{},owner=oid(req.user.id);
 const user=await User.findById(owner).select("verified role").lean();if(!user?.verified)throw fail(403,"Verificá tu correo primero.");
 const business=await Business.findOne({_id:oid(data.businessId),owner,blocked:{$ne:true},suspended:{$ne:true},categories:"hospedaje"}).select("name location address logo").lean();
 if(!business)throw fail(403,"El negocio debe ser tuyo y tener el rubro Hospedaje.");
 let doc=req.params.id?await Lodging.findOne({_id:oid(req.params.id),owner}).select("+owner"):new Lodging({owner,category:"hospedaje"});
 if(!doc)throw fail(404,"Ficha no encontrada");
 if(doc.blocked)throw fail(403,"Ficha bloqueada por administración");
 if(doc.category!=="hospedaje")throw fail(409,"Categoría de la ficha modificada");
 if(!cat.subcategories.some(s=>s.slug===data.subtype))throw fail(400,"Elegí un tipo de alojamiento");
 const name=string(data.name,120),address=string(data.address,180)||business.address;
 if(!name||!address)throw fail(400,"Completá el nombre y domicilio");
 const location=coordinate(data.lat,data.lng)||business.location?.coordinates;
 if(!Array.isArray(location)||location.length!==2||!location.every(Number.isFinite)||location[0]===0&&location[1]===0||location[0]<-61.0||location[0]>-60.3||location[1]<-33.3||location[1]>-32.6)throw fail(400,"Marcá una ubicación en Rosario o su área cercana.");
 const image=string(data.image,1000)||business.logo;
 if(!image||(!image.startsWith("https://")&&!/^\/assets\/[\w./-]+$/.test(image)))throw fail(400,"Cargá una foto en tu perfil comercial o indicá una URL HTTPS.");
 const description=string(data.description,1500),neighborhood=string(data.neighborhood,100);
 if(await findForbiddenInObject({name,address,description,neighborhood}))throw fail(400,"El contenido contiene términos no permitidos.");
 let price=null;if(data.amount!==""&&data.amount!==undefined&&data.amount!==null){const amount=Number(data.amount);if(!Number.isFinite(amount)||amount<=0||amount>1e10||!["month","night"].includes(data.unit))throw fail(400,"Precio inválido");price={amount,unit:data.unit,currency:"ARS"};}
 if(doc.address!==address||String(doc.businessId)!==String(business._id)||String(doc.location?.coordinates)!==String(location))doc.addressVerified=false;
 Object.assign(doc,{name,address,location:{type:"Point",coordinates:location},businessId:business._id,subtype:data.subtype,description,neighborhood,image,price,isStudentFriendly:data.isStudentFriendly===true,flexible:data.flexible===true,active:data.active!==false});
 await doc.save();res.status(req.params.id?200:201).json({id:doc._id});
}
router.post("/mine",auth,wrap(save));
router.put("/mine/:id",auth,wrap(save));
router.patch("/mine/:id/pause",auth,wrap(async(req,res)=>{const doc=await Lodging.findOneAndUpdate({_id:oid(req.params.id),owner:oid(req.user.id)},{$set:{active:false}},{new:true});if(!doc)throw fail(404,"Ficha no encontrada");res.json({ok:true});}));
async function getPublic(id){
 const cat=await requiredCategory();const rows=await Lodging.aggregate([{$match:{...available,_id:oid(id),subtype:{$in:cat.subcategories.map(x=>x.slug)}}},...publicStages,...ratings,project]).option({maxTimeMS:5000});
 if(!rows.length)throw fail(404,"Alojamiento no disponible");return rows[0];
}
router.get("/sitemap",wrap(async(req,res)=>{const cat=await activeCategory();if(!cat)return res.json([]);res.json(await Lodging.aggregate([{$match:{...available,subtype:{$in:cat.subcategories.map(x=>x.slug)}}},...publicStages,{$sort:{_id:1}},{$limit:10000},{$project:{updatedAt:1}}]).option({maxTimeMS:5000}));}));
router.get("/:id",wrap(async(req,res)=>res.json(await getPublic(req.params.id))));
router.post("/:id/review",auth,wrap(async(req,res)=>{
 const lodging=await getPublic(req.params.id),reviewer=oid(req.user.id);
 const user=await User.findById(reviewer).select("verified").lean();if(!user?.verified)throw fail(403,"Verificá tu correo.");
 if(await Business.exists({_id:lodging.business._id,owner:reviewer}))throw fail(403,"No podés puntuar tu alojamiento.");
 const rating=Number(req.body.rating);if(!Number.isInteger(rating)||rating<1||rating>5)throw fail(400,"Elegí de 1 a 5 estrellas.");
 await Review.findOneAndUpdate({lodging:lodging._id,reviewer},{$set:{rating,status:"pending"}},{upsert:true,runValidators:true});
 res.json({ok:true,message:"Tu valoración está pendiente de moderación. No certifica una estadía."});
}));
module.exports=router;
module.exports.adminList=wrap(async(req,res)=>{
 const [items,reviews]=await Promise.all([Lodging.find().select("name address addressVerified active blocked category").sort({updatedAt:-1}).limit(100).lean(),Review.find({status:"pending"}).select("rating lodging").populate("lodging","name").sort({createdAt:1}).limit(100).lean()]);
 res.json({items,reviews});
});
module.exports.adminVerify=wrap(async(req,res)=>{
 const updates={};for(const k of ["addressVerified","blocked"])if(typeof req.body[k]==="boolean")updates[k]=req.body[k];
 if(!Object.keys(updates).length)throw fail(400,"Sin cambios");
 const doc=await Lodging.findByIdAndUpdate(oid(req.params.id),{$set:updates},{new:true});if(!doc)throw fail(404,"Ficha no encontrada");res.json({ok:true});
});
module.exports.adminReview=wrap(async(req,res)=>{
 if(!["approved","rejected"].includes(req.body.status))throw fail(400,"Estado inválido");
 const review=await Review.findOneAndUpdate({_id:oid(req.params.id),status:"pending"},{$set:{status:req.body.status}},{new:true});if(!review)throw fail(409,"Valoración ya revisada");res.json({ok:true});
});
