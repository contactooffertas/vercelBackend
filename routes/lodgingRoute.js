const router=require("express").Router();
const mongoose=require("mongoose");
const Category=require("../models/categoryModel"),Lodging=require("../models/lodgingModel"),Review=require("../models/lodgingReviewModel"),Business=require("../models/businessModel"),ServiceProvider=require("../models/serviceProviderModel"),User=require("../models/userModel");
const auth=require("../middleware/authMiddleware");
const {institutions}=require("../utils/lodgingInstitutions");
const {parseLodgingQuery,queryClause,sortFor,canSuggest}=require("../utils/lodgingSearch");
const {groups,destinationReference,referenceStages,annotate}=require("../utils/lodgingDestinations");
const {ensureCategories}=require("../utils/searchService");
const {findForbiddenInObject}=require("../utils/contentPolicy");
const fail=(status,message)=>Object.assign(new Error(message),{status});
const wrap=fn=>async(req,res)=>{try{res.set("Cache-Control","private, no-store");await fn(req,res);}catch(e){if(!e.status)console.error("[lodging]",e.message);res.status(e.status||(e.name==="ValidationError"?400:e.name==="VersionError"?409:500)).json({message:e.status||e.name==="ValidationError"?e.message:e.name==="VersionError"?"La ficha cambió. Actualizá el estado.":"No pudimos completar la operación."});}};
const oid=id=>{if(typeof id!=="string"||!mongoose.isValidObjectId(id))throw fail(400,"Identificador inválido");return new mongoose.Types.ObjectId(id);};
const activeCategory=async()=>{await ensureCategories();return Category.findOne({slug:"hospedaje",active:true}).lean();};
const requiredCategory=async()=>{const cat=await activeCategory();if(!cat)throw fail(404,"Hospedaje no disponible.");return cat;};
const string=(value,max)=>{if(typeof value!=="string")return "";return value.trim().slice(0,max);};
const int=(v,fallback,max)=>{const n=Number(v??fallback);if(!Number.isInteger(n)||n<0||n>max)throw fail(400,"Página inválida");return n;};
const coordinate=(lat,lng)=>{if(lat===undefined&&lng===undefined)return null;const a=Number(lat),b=Number(lng);if(lat===""||lng===""||lat===undefined||lng===undefined||!Number.isFinite(a)||!Number.isFinite(b)||Math.abs(a)>90||Math.abs(b)>180||(a===0&&b===0))throw fail(400,"Ubicación inválida");return [b,a];};
const {randomUUID,createHash}=require('node:crypto');
const Evidence=require('../models/lodgingEvidenceModel'),Application=require('../models/lodgingApplicationModel');
const V=require('../utils/lodgingVerification');
const Notice=require('../models/notificationModel'), lodgingNotices=require('../utils/lodgingNotices');
const {isAdminCommerceId}=require('../utils/adminCommerce');
const {take}=require('../trafficGuard');
const upload=require('multer')({storage:require('multer').memoryStorage(),limits:{fileSize:V.maxBytes,files:1,fields:0,parts:2}}).single('proof');
const available=V.publicFilter;
const checkUser=async(req)=>{const owner=oid(req.user.id);if(!await User.exists({_id:owner,verified:true,blocked:{$ne:true}}))throw fail(403,'Verificá tu correo primero.');return owner;};
const checkAdmin=async(req)=>{if(!await isAdminCommerceId(req.user.id))throw fail(403,'Solo administración oficial.');};
const rate=(owner,action,burst)=>{if(!take('lodging:'+action+':'+owner,burst,burst/6))throw fail(429,'Esperá unos minutos e intentá nuevamente.');};
const scope=(d)=>[d.lodging,d.owner,d.revision,d.kind].join(':');
const proofQuery=(doc)=>({lodging:doc._id,revision:doc.reviewVersion,expiresAt:{$gt:new Date()}});
const noticeSafely=async(doc,kind)=>{try{return await lodgingNotices.enqueue(doc,kind);}catch(e){console.error("[lodging notice]",kind,e.message);return null;}};
const noticeKinds=["submitted","received","approved","rejected","revoked","blocked","application","contact"];
const proofsFor=doc=>Evidence.find(proofQuery(doc)).select('kind hash expiresAt').lean();

const publicStages=[
 {$lookup:{from:User.collection.name,localField:"owner",foreignField:"_id",as:"account",pipeline:[{$match:{verified:true,blocked:{$ne:true}}},{$project:{_id:1}}]}},
 {$match:{"account.0":{$exists:true}}},
 {$lookup:{from:Business.collection.name,localField:"businessId",foreignField:"_id",as:"business",let:{listingOwner:"$owner"},pipeline:[{$match:{blocked:{$ne:true},suspended:{$ne:true},categories:"hospedaje",$expr:{$eq:["$owner","$$listingOwner"]}}},{$project:{name:1,phone:1,logo:1}}]}},
 {$lookup:{from:Business.collection.name,localField:"owner",foreignField:"owner",as:"blockedBusiness",pipeline:[{$match:{$or:[{blocked:true},{suspended:true}]}},{$limit:1},{$project:{_id:1}}]}},
 {$lookup:{from:ServiceProvider.collection.name,localField:"owner",foreignField:"owner",as:"blockedProfessional",pipeline:[{$match:{blocked:true}},{$limit:1},{$project:{_id:1}}]}},
 {$match:{$or:[{businessId:{$ne:null},"business.0":{$exists:true}},{businessId:null,"blockedBusiness.0":{$exists:false},"blockedProfessional.0":{$exists:false}}]}},
 {$set:{business:{$ifNull:[{$arrayElemAt:["$business",0]},null]}}}
];
const photoBase="https://new-backend-lovat.vercel.app/api/lodging/";
const imageURL=(kind)=>({$concat:[photoBase,{$toString:"$_id"},"/photo/"+kind]});
const ownerAllowed=async(doc,owner)=>{
 if(!await User.exists({_id:owner,verified:true,blocked:{$ne:true}}))return false;
 if(doc.businessId)return !!await Business.exists({_id:doc.businessId,owner,blocked:{$ne:true},suspended:{$ne:true},categories:"hospedaje"});
 return !await Business.exists({owner,$or:[{blocked:true},{suspended:true}]})&&!await ServiceProvider.exists({owner,blocked:true});
};
const ratings=[
 {$lookup:{from:Review.collection.name,localField:"_id",foreignField:"lodging",as:"reviews",pipeline:[{$match:{status:"approved"}},{$group:{_id:null,rating:{$avg:"$rating"},reviewCount:{$sum:1}}}]}},
 {$set:{rating:{$ifNull:[{$arrayElemAt:["$reviews.rating",0]},0]},reviewCount:{$ifNull:[{$arrayElemAt:["$reviews.reviewCount",0]},0]}}}
];
const project={$project:{name:1,subtype:1,description:1,neighborhood:1,address:1,image:imageURL("front"),photos:V.photoKinds.map(imageURL),location:1,price:1,isStudentFriendly:1,flexible:1,addressVerified:1,business:1,distanceMeters:1,rating:1,reviewCount:1,reviewedAt:1,verifiedUntil:1,updatedAt:1}};
router.get("/config",wrap(async(req,res)=>{const cat=await activeCategory();res.json({active:!!cat,subcategories:cat?.subcategories||[],institutions:cat?institutions:[],groups:cat?groups:[]});}));
router.get("/",wrap(async(req,res)=>{
 const cat=await requiredCategory();
 const q=string(req.query.q,120),specific=string(req.query.institution,100);
 const intent=parseLodgingQuery(q);
 const explicit=specific?institutions.find(i=>i.slug===specific):null;
 if(specific&&!explicit)throw fail(400,"Institución desconocida");
 const student=req.query.student!=="0",favoritesOnly=Boolean(req.query.ids);
 const groupSlug=string(req.query.group,100),group=groups.find(g=>g.slug===groupSlug);
 if(groupSlug&&!group)throw fail(400,"Zona educativa desconocida");
 const point=coordinate(req.query.destinationLat,req.query.destinationLng);
 const label=string(req.query.destinationLabel,180);
 if(point&&!label)throw fail(400,"Elegí una dirección de destino");
 const ref=destinationReference({intent,explicit,group,destination:point?{point,label}:null,student,favoritesOnly});
 if(!ref)return res.json({items:[],more:false,institution:null,reference:null,needsDestination:true,alternatives:false,sort:"nearest"});
 const hasDistance=ref.mode!=="saved";
 let requestedSort=string(req.query.sort,30)||(hasDistance?"nearest":"recommended");
 if(!["recommended","nearest","rating","price"].includes(requestedSort))throw fail(400,"Orden inválido");
 if(requestedSort==="nearest"&&!hasDistance)requestedSort="recommended";
 const unit=string(req.query.unit,10);if(unit&&!["month","night"].includes(unit))throw fail(400,"Unidad inválida");
 if(requestedSort==="price"&&!unit)throw fail(400,"Elegí precio por mes o noche para comparar");
 const allowedSlugs=cat.subcategories.map(x=>x.slug);
 const baseMatch={...available(),subtype:{$in:allowedSlugs}};
 const match={...baseMatch};
 if(req.query.type){if(!allowedSlugs.includes(req.query.type))throw fail(400,"Tipo inválido");match.subtype=req.query.type;}
 const clause=queryClause(intent,allowedSlugs);if(clause)Object.assign(match,clause);
 if(unit)match["price.unit"]=unit;
 if(req.query.maxPrice!==undefined&&req.query.maxPrice!==""){const max=Number(req.query.maxPrice);if(!unit||!Number.isFinite(max)||max<=0)throw fail(400,"Elegí unidad y un presupuesto válido");match["price.amount"]={$lte:max};}
 if(favoritesOnly){const ids=string(req.query.ids,2400).split(",").filter(Boolean);if(ids.length>80)throw fail(400,"Demasiados favoritos");match._id={$in:ids.map(oid)};}
 const limit=Math.max(1,int(req.query.limit,16,30)),page=int(req.query.page,0,100);
 const minRating=req.query.minRating?Math.min(5,Math.max(1,Number(req.query.minRating)||1)):null;
 const studentRank={$set:{studentRank:{$add:[{$cond:["$isStudentFriendly",3,0]},{$cond:[{$in:["$subtype",["pensiones-estudiantiles","residencias-universitarias"]]},3,0]},{$cond:[{$eq:["$price.unit","month"]},2,0]},{$cond:["$flexible",1,0]}]}}};
 const run=async(alternatives)=>{
  const filter=alternatives?baseMatch:match;
  // No maxDistance: faraway approved accommodations stay in the results.
  const stages=referenceStages(filter,ref);
  const sort=sortFor(requestedSort,hasDistance,alternatives);
  const ordering=sort==="nearest"?{distanceMeters:1}:sort==="price"?{"price.amount":1}:sort==="rating"?{rating:-1,reviewCount:-1}:{...(student?{studentRank:-1}:{}),addressVerified:-1,rating:-1,reviewCount:-1};
  const rows=await Lodging.aggregate([...stages,...publicStages,...ratings,...(!alternatives&&minRating?[{$match:{rating:{$gte:minRating}}}]:[]),studentRank,{$sort:{...ordering,_id:1}},{$skip:page*limit},{$limit:limit+1},project]).option({maxTimeMS:5000});
  return {rows,sort};
 };
 const hasFilters=Boolean(clause||req.query.type||unit||minRating);
 let alternatives=!favoritesOnly&&hasFilters&&req.query.alternatives==="1"&&page>0;
 let result=await run(alternatives);
 if(!alternatives&&canSuggest({favoritesOnly,hasFilters,page,rows:result.rows})){
  alternatives=true;result=await run(true);
 }
 res.json({items:result.rows.slice(0,limit).map(row=>annotate(row,ref)),more:result.rows.length>limit,institution:ref.institution||null,reference:{mode:ref.mode,label:ref.label,institutions:ref.institutions},alternatives,sort:result.sort});

}));
// Private notifications in the existing bell, across devices.
router.get("/notices",auth,wrap(async(req,res)=>{
 const user=oid(req.user.id);
 const rows=await Notice.find({userId:user,read:false,$or:[{"meta.lodgingEvent":{$in:noticeKinds}},{"meta.courierKey":{$exists:true}}]}).select("title message meta.url meta.courierKey").sort({createdAt:-1}).limit(20).lean();
 res.json(rows.map(n=>({id:String(n._id),title:n.title,body:n.message,url:n.meta.url,kind:n.meta.courierKey?"courier":"lodging"})));
}));
router.patch("/notices/:id/read",auth,wrap(async(req,res)=>{
 await Notice.updateOne({_id:oid(req.params.id),userId:oid(req.user.id),$or:[{"meta.lodgingEvent":{$in:noticeKinds}},{"meta.courierKey":{$exists:true}}]},{$set:{read:true}});
 res.json({ok:true});
}));
router.get("/mine",auth,wrap(async(req,res)=>{
 const owner=oid(req.user.id);
 const businesses=await Business.find({owner,blocked:{$ne:true},suspended:{$ne:true}}).select("name address location logo categories").lean();
 const items=await Lodging.find({owner}).select("-searchText").sort({updatedAt:-1}).limit(100).lean();
 const evidence=items.length?await Evidence.find({owner:oid(req.user.id),lodging:{$in:items.map(x=>x._id)},expiresAt:{$gt:new Date()}}).select('lodging revision kind expiresAt createdAt').lean():[];
 // Repair missing owner receipts for existing pending requests, only on their own account.
 const pending=items.filter(i=>i.verificationStatus==="pending");
 if(pending.length){
  const ids=pending.map(i=>lodgingNotices.eventId(i,"received"));
  const existing=new Set((await Notice.find({_id:{$in:ids},userId:owner}).select("_id").lean()).map(n=>String(n._id)));
  await Promise.all(pending.filter(i=>!existing.has(lodgingNotices.eventId(i,"received"))).map(i=>noticeSafely({...i,owner},"received")));
 }
 res.json({businesses,items:items.map(i=>{const docs=evidence.filter(e=>String(e.lodging)===String(i._id)&&e.revision===i.reviewVersion);return {...i,proofs:docs.map(e=>e.kind),proofDetails:docs.map(({kind,createdAt,expiresAt})=>({kind,createdAt,expiresAt}))};})});
}));
async function save(req,res){
 const cat=await requiredCategory(),data=req.body||{},owner=oid(req.user.id);
 await checkUser(req);rate(owner,"save",10);if(!req.params.id&&await Lodging.countDocuments({owner})>=10)throw fail(409,"Límite de diez fichas por cuenta. Contactá a administración.");
 const business=data.businessId?await Business.findOne({_id:oid(data.businessId),owner,blocked:{$ne:true},suspended:{$ne:true},categories:"hospedaje"}).select("name location address").lean():null;
 if(data.businessId&&!business)throw fail(403,"El negocio debe ser tuyo y tener el rubro Hospedaje.");
 if(!await ownerAllowed({businessId:business?._id},owner))throw fail(403,"No se puede inscribir desde esta cuenta.");
 let doc=req.params.id?await Lodging.findOne({_id:oid(req.params.id),owner}).select("+owner"):new Lodging({owner,category:"hospedaje"});
 if(!doc)throw fail(404,"Ficha no encontrada");
 if(doc.blocked)throw fail(403,"Ficha bloqueada por administración");
 if(doc.verificationStatus==="pending")throw fail(409,"La inscripción está en revisión. No se puede modificar hasta que administración resuelva.");
 if(doc.category!=="hospedaje")throw fail(409,"Categoría de la ficha modificada");
 if(!cat.subcategories.some(s=>s.slug===data.subtype))throw fail(400,"Elegí un tipo de alojamiento");
 const name=string(data.name,120),exact=V.exactAddress(data.street,data.streetNumber,data.locality);
 if(!name||!exact)throw fail(400,"Ingresá calle, altura exacta y localidad.");
 const {address,street,number,locality}=exact;
 const location=coordinate(data.lat,data.lng);
 if(!Array.isArray(location)||location.length!==2||!location.every(Number.isFinite)||location[0]<-61.0||location[0]>-60.3||location[1]<-33.3||location[1]>-32.6)throw fail(400,"Ubicá el alojamiento en Rosario o su área cercana.");
 const description=string(data.description,1500),neighborhood=string(data.neighborhood,100);
 if(await findForbiddenInObject({name,address,description,neighborhood}))throw fail(400,"El contenido contiene términos no permitidos.");
 let price=null;if(data.amount!==""&&data.amount!==undefined&&data.amount!==null){const amount=Number(data.amount);if(!Number.isFinite(amount)||amount<=0||amount>1e10||!["month","night"].includes(data.unit))throw fail(400,"Precio inválido");price={amount,unit:data.unit,currency:"ARS"};}
 const oldRevision=doc.reviewVersion;
 Object.assign(doc,{verificationStatus:'draft',reviewVersion:randomUUID(),addressVerified:false,photosVerified:false,reviewSubmittedAt:null,reviewedAt:null,verifiedUntil:null,reviewer:null,reviewReference:null,reviewHashes:[],reviewNote:null});
 Object.assign(doc,{name,address,street,streetNumber:number,locality,location:{type:"Point",coordinates:location},businessId:business?._id||null,subtype:data.subtype,description,neighborhood,image:"",price,isStudentFriendly:data.isStudentFriendly===true,flexible:data.flexible===true,active:data.active!==false});
 await doc.save();if(oldRevision)await Evidence.deleteMany({lodging:doc._id,revision:oldRevision});res.status(req.params.id?200:201).json({id:doc._id});
}
router.post("/mine",auth,wrap(save));
router.post('/mine/:id/evidence/:kind',auth,wrap(async(req,res)=>{
 const owner=await checkUser(req);rate(owner,'proof',18);
 const doc=await Lodging.findOne({_id:oid(req.params.id),owner,blocked:false,verificationStatus:{$in:['draft','rejected']}}).lean();
 if(!doc||!V.kinds.includes(req.params.kind))throw fail(409,'Ficha o documento no disponible para edición.');
 await new Promise((resolve,reject)=>upload(req,res,e=>e?reject(fail(400,'Adjuntá una imagen JPG o PNG de hasta 750 KB.')):resolve()));
 const file=req.file;if(!file||!V.isImage(file.buffer,file.mimetype))throw fail(400,'Imagen JPG o PNG inválida (máximo 750 KB).');
 await Evidence.init();
 const meta={lodging:doc._id,owner,revision:doc.reviewVersion,kind:req.params.kind};
 const photo=V.photoKinds.includes(meta.kind);const bytes=photo?V.normalizePhoto(file.buffer,file.mimetype):file.buffer;if(!bytes)throw fail(400,'Foto inválida. Elegí una foto JPG nítida del lugar.');
 const hash=createHash('sha256').update(bytes).digest('hex');
 if(photo&&await Evidence.exists({lodging:doc._id,revision:doc.reviewVersion,kind:{$in:V.photoKinds},hash}))throw fail(409,'Esa foto ya fue adjuntada. Elegí otra vista del lugar.');
 try{await Evidence.create({...meta,mime:file.mimetype,hash,...V.encrypt(bytes,scope(meta)),expiresAt:new Date(Date.now()+90*V.day)});}catch(e){if(e.code===11000)throw fail(409,'Ya hay un documento de este tipo. Editá la ficha si necesitás reemplazarlo.');throw e;}
 if(!await Lodging.exists({_id:doc._id,reviewVersion:doc.reviewVersion,verificationStatus:{$in:['draft','rejected','pending','approved']},blocked:false})){await Evidence.deleteOne(meta);throw fail(409,'La ficha cambió; volvé a adjuntar.');}
 res.status(201).json({ok:true});
}));
router.post('/mine/:id/submit',auth,wrap(async(req,res)=>{
 const owner=await checkUser(req);rate(owner,'submit',6);
 if(req.body?.accepted!==true)throw fail(400,'Aceptá las condiciones de inscripción.');
 const cat=await requiredCategory();
 const doc=await Lodging.findOne({_id:oid(req.params.id),owner,blocked:false}).lean();
 if(doc?.verificationStatus==='pending'){const [,receipt]=await Promise.all([noticeSafely(doc,'submitted'),noticeSafely({...doc,owner},'received')]);return res.json({ok:true,verificationStatus:'pending',reviewSubmittedAt:doc.reviewSubmittedAt,noticeQueued:!!receipt});}
 if(!doc||doc.verificationStatus!=="draft"||!cat.subcategories.some(s=>s.slug===doc.subtype)||!V.canSubmit(doc.verificationStatus,await proofsFor(doc)))throw fail(409,'Adjuntá los tres documentos y las tres fotos diferentes requeridas.');
 if(!V.exactAddress(doc.street,doc.streetNumber,doc.locality))throw fail(409,'Completá la dirección exacta antes de enviar.');
 if(!await ownerAllowed(doc,owner))throw fail(403,'Cuenta o negocio no disponible.');
 const reviewSubmittedAt=new Date();
 const result=await Lodging.updateOne({_id:doc._id,reviewVersion:doc.reviewVersion,verificationStatus:'draft',blocked:false},{$set:{verificationStatus:'pending',reviewSubmittedAt,addressVerified:false,photosVerified:false,verifiedUntil:null,reviewNote:null},$inc:{__v:1}});
 if(!result.modifiedCount)throw fail(409,'La ficha cambió; recargá.');
 const [,receipt]=await Promise.all([noticeSafely(doc,'submitted'),noticeSafely({...doc,owner},'received')]);
 res.json({ok:true,verificationStatus:'pending',reviewSubmittedAt,noticeQueued:!!receipt});
}));

router.put("/mine/:id",auth,wrap(save));
router.patch("/mine/:id/pause",auth,wrap(async(req,res)=>{const doc=await Lodging.findOneAndUpdate({_id:oid(req.params.id),owner:oid(req.user.id),verificationStatus:"approved",blocked:false},{$set:{active:false},$inc:{__v:1}},{new:true});if(!doc)throw fail(404,"Ficha no encontrada");res.json({ok:true});}));
router.patch("/mine/:id/resume",auth,wrap(async(req,res)=>{
 const owner=await checkUser(req),cat=await requiredCategory();
 const doc=await Lodging.findOne({_id:oid(req.params.id),owner,blocked:false,category:"hospedaje",verificationStatus:"approved",addressVerified:true,photosVerified:true,verifiedUntil:{$gt:new Date()},subtype:{$in:cat.subcategories.map(s=>s.slug)}}).lean();
 if(!doc||!await ownerAllowed(doc,owner))throw fail(409,"No hay una aprobación vigente para publicar.");
 const result=await Lodging.updateOne({_id:doc._id,reviewVersion:doc.reviewVersion,verificationStatus:"approved",blocked:false,verifiedUntil:{$gt:new Date()}},{$set:{active:true},$inc:{__v:1}});
 if(!result.matchedCount)throw fail(409,"La ficha cambió. Actualizá el estado.");
 res.json({ok:true});
}));
async function getPublic(id){
 const cat=await requiredCategory();const rows=await Lodging.aggregate([{$match:{...available(),_id:oid(id),subtype:{$in:cat.subcategories.map(x=>x.slug)}}},...publicStages,...ratings,project]).option({maxTimeMS:5000});
 if(!rows.length)throw fail(404,"Alojamiento no disponible");return rows[0];
}
router.get("/sitemap",wrap(async(req,res)=>{const cat=await activeCategory();if(!cat)return res.json([]);res.json(await Lodging.aggregate([{$match:{...available(),subtype:{$in:cat.subcategories.map(x=>x.slug)}}},...publicStages,{$sort:{_id:1}},{$limit:10000},{$project:{updatedAt:1}}]).option({maxTimeMS:5000}));}));
router.get('/applications',auth,wrap(async(req,res)=>{
 const user=await checkUser(req);
 const rows=await Application.find({$or:[{owner:user},{applicant:user}],expiresAt:{$gt:new Date()}}).sort({updatedAt:-1}).limit(100).populate('lodging','name').populate('applicant','name').populate('owner','name').lean();
 res.json(rows.map(r=>({_id:r._id,lodging:r.lodging,purpose:r.purpose,arrivalMonth:r.arrivalMonth,acceptedAt:r.acceptedAt,updatedAt:r.updatedAt,status:r.status,incoming:String(r.owner?._id)===String(user),contact:String(r.owner?._id)===String(user)?r.applicant:r.owner})));
}));
// Contact intents are private and are not confirmed messages or bookings.
router.get('/contacts',auth,wrap(async(req,res)=>{
 const user=await checkUser(req);
 const rows=await Notice.find({userId:user,"meta.lodgingEvent":"contact"}).select("meta createdAt").sort({createdAt:-1}).limit(100).lean();
 res.json(rows.map(n=>({_id:n._id,lodging:{_id:n.meta.lodgingId,name:n.meta.lodgingName},contact:{_id:n.meta.actorId,name:n.meta.actorName},channel:n.meta.channel,createdAt:n.createdAt})));
}));
router.patch('/applications/:id',auth,wrap(async(req,res)=>{
 const user=await checkUser(req);const status=req.body?.status;
 const filter={_id:oid(req.params.id),expiresAt:{$gt:new Date()}};
 if(status==='withdrawn'){filter.applicant=user;filter.status={$in:['pending','contacted','unavailable']};}
 else if(['contacted','unavailable'].includes(status)){filter.owner=user;filter.status={$in:['pending','contacted']};}
 else throw fail(400,'Estado inválido.');
 if(!(await Application.updateOne(filter,{$set:{status}})).modifiedCount)throw fail(409,'Solicitud no disponible o sin cambios.');
 res.json({ok:true});
}));
router.post('/:id/apply',auth,wrap(async(req,res)=>{
 const user=await checkUser(req),body=req.body||{};rate(user,'apply',8);
 if(body.accepted!==true||!['study','work'].includes(body.purpose)||typeof body.arrivalMonth!=='string'||!/^\d{4}-(0[1-9]|1[0-2])$/.test(body.arrivalMonth))throw fail(400,'Completá los datos y confirmá que sos mayor de edad.');
 const now=new Date(),last=new Date(now);last.setUTCMonth(last.getUTCMonth()+24);
 const month=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Argentina/Cordoba',year:'numeric',month:'2-digit'});if(body.arrivalMonth<month.format(now)||body.arrivalMonth>month.format(last))throw fail(400,'Elegí un mes dentro de los próximos 24 meses.');
 const listing=await getPublic(req.params.id),doc=await Lodging.findOne({_id:listing._id,...available()}).select('+owner').lean();
 if(!doc||String(doc.owner)===String(user))throw fail(403,'No podés solicitar tu propio alojamiento.');
 await Application.init();
 const filter={lodging:doc._id,applicant:user};
 const values={owner:doc.owner,purpose:body.purpose,arrivalMonth:body.arrivalMonth,status:'pending',acceptedAt:now,expiresAt:new Date(+now+180*V.day)};
 let existing=await Application.findOne(filter).lean();
 if(existing&&(existing.status==='withdrawn'||existing.expiresAt<=now)){await Application.updateOne({...filter,_id:existing._id,$or:[{status:'withdrawn'},{expiresAt:{$lte:now}}]},{$set:values});existing=await Application.findOne(filter).lean();}
 if(!existing){try{existing=await Application.create({...filter,...values});}catch(e){if(e.code!==11000)throw e;existing=await Application.findOne(filter).lean();}}
 let notified=false;
 // Only the pending request triggers a notice; retries resolve to the same durable ID.
 if(existing?.status==="pending"){
  try{const actor=await User.findOne({_id:user,verified:true,blocked:{$ne:true}}).select("name").lean();
   if(actor)notified=!!await lodgingNotices.interaction(doc,actor,"application",{application:existing});
  }catch(e){console.error("[lodging application notice]",e.message);}
 }
 res.json({ok:true,status:existing.status,notified});
}));
router.get('/:id/photo/:kind',wrap(async(req,res)=>{
 if(!V.photoKinds.includes(req.params.kind))throw fail(404,'Foto no disponible.');
 const cat=await requiredCategory();
 const [doc]=await Lodging.aggregate([{$match:{_id:oid(req.params.id),...available(),subtype:{$in:cat.subcategories.map(x=>x.slug)}}},...publicStages,{$project:{reviewVersion:1,reviewHashes:1}}]).option({maxTimeMS:5000});
 if(!doc)throw fail(404,'Foto no disponible.');
 const proof=await Evidence.findOne({...proofQuery(doc),kind:req.params.kind,hash:{$in:doc.reviewHashes||[]}}).select('+data +iv +tag');
 if(!proof)throw fail(404,'Foto no disponible.');
 const bytes=V.decrypt(proof,scope(proof));
 if(!V.normalizePhoto(bytes,proof.mime)||createHash('sha256').update(bytes).digest('hex')!==proof.hash)throw fail(404,'Foto no disponible.');
 res.set({'Content-Type':'image/jpeg','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'"}).send(bytes);
}));
router.get('/:id/contact',auth,wrap(async(req,res)=>{
 const user=await checkUser(req),listing=await getPublic(req.params.id);
 const doc=await Lodging.findOne({_id:listing._id,...available()}).select('+owner').lean();
 if(!doc||String(doc.owner)===String(user))throw fail(403,'Contacto no disponible.');
 res.json({participantId:doc.owner});
}));
router.post('/:id/contact',auth,wrap(async(req,res)=>{
 const user=await checkUser(req),channel=req.body?.channel;
 if(!["chat","whatsapp"].includes(channel))throw fail(400,"Canal inválido.");
 rate(user,"contact",12);
 const listing=await getPublic(req.params.id);
 if(channel==="whatsapp"&&!listing.business?.phone)throw fail(404,"WhatsApp no disponible.");
 const doc=await Lodging.findOne({_id:listing._id,...available()}).select('+owner').lean();
 if(!doc||String(doc.owner)===String(user))throw fail(403,"Contacto no disponible.");
 const actor=await User.findOne({_id:user,verified:true,blocked:{$ne:true}}).select("name").lean();
 if(!actor)throw fail(403,"Contacto no disponible.");
 const notice=await lodgingNotices.interaction(doc,actor,"contact",{channel});
 if(!notice)throw fail(409,"No pudimos registrar la consulta. Intentá nuevamente.");
 res.json({participantId:doc.owner,notified:true});
}));
router.get("/:id",wrap(async(req,res)=>res.json(annotate(await getPublic(req.params.id),null))));
router.get('/:id/reviews',wrap(async(req,res)=>{
 const listing=await getPublic(req.params.id);
 const items=await Review.find({lodging:listing._id,status:'approved',comment:{$exists:true,$ne:''}}).select('rating comment updatedAt -_id').sort({updatedAt:-1}).limit(30).lean();
 res.json({items});
}));
router.post("/:id/review",auth,wrap(async(req,res)=>{
 const lodging=await getPublic(req.params.id),reviewer=oid(req.user.id);
 await checkUser(req);rate(reviewer,"review",6);
 if(await Lodging.exists({_id:lodging._id,owner:reviewer}))throw fail(403,"No podés puntuar tu alojamiento.");
 const rating=Number(req.body.rating);if(!Number.isInteger(rating)||rating<1||rating>5)throw fail(400,"Elegí de 1 a 5 estrellas.");
 const comment=string(req.body.comment,500);if(comment.length<10||typeof req.body.comment!=="string"||req.body.comment.length>500||await findForbiddenInObject({comment}))throw fail(400,"Escribí una reseña de 10 a 500 caracteres, sin contenido prohibido.");
 await Review.findOneAndUpdate({lodging:lodging._id,reviewer},{$set:{rating,comment,status:"pending"}},{upsert:true,runValidators:true});
 res.json({ok:true,message:"Tu valoración está pendiente de moderación. No certifica una estadía."});
}));
module.exports=router;
module.exports.adminList=wrap(async(req,res)=>{
 await checkAdmin(req);
 const [items,reviews]=await Promise.all([Lodging.find().select("+owner name address location addressVerified photosVerified active blocked category verificationStatus reviewVersion reviewSubmittedAt reviewedAt verifiedUntil reviewNote").sort({reviewSubmittedAt:-1,updatedAt:-1}).limit(100).lean(),Review.find({status:"pending"}).select("rating comment lodging updatedAt").populate("lodging","name").sort({createdAt:1}).limit(100).lean()]);
 const evidence=items.length?await Evidence.find({lodging:{$in:items.map(i=>i._id)},expiresAt:{$gt:new Date()}}).select('lodging revision kind expiresAt createdAt').lean():[];
 const approved=items.filter(i=>i.verificationStatus==="approved");
 const mailNotices=approved.length?await Notice.find({_id:{$in:approved.map(i=>lodgingNotices.eventId(i,"approved"))}}).select("meta.emailState").lean():[];
 const emailById=new Map(mailNotices.map(n=>[String(n._id),n.meta.emailState]));
 res.json({items:items.map(({owner,...i})=>({...i,ownSubmission:String(owner)===String(req.user.id),approvalNotice:emailById.has(lodgingNotices.eventId(i,"approved")),approvalEmail:i.verificationStatus==="approved"?(emailById.get(lodgingNotices.eventId(i,"approved"))||"missing"):undefined,proofs:evidence.filter(e=>String(e.lodging)===String(i._id)&&e.revision===i.reviewVersion)})),reviews});
});
module.exports.adminEvidence=wrap(async(req,res)=>{
 await checkAdmin(req);const e=await Evidence.findOne({_id:oid(req.params.id),expiresAt:{$gt:new Date()}}).select('+data +iv +tag');
 if(!e||!await Lodging.exists({_id:e.lodging,reviewVersion:e.revision}))throw fail(404,'Comprobante no disponible.');
 const bytes=V.decrypt(e,scope(e));
 if(!V.isImage(bytes,e.mime)||createHash('sha256').update(bytes).digest('hex')!==e.hash)throw fail(409,'Comprobante inválido.');
 res.set({'Content-Type':e.mime,'Content-Disposition':'attachment; filename="comprobante.'+(e.mime==='image/png'?'png':'jpg')+'"','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'"}).send(bytes);
});
module.exports.adminVerify=wrap(async(req,res)=>{
 await checkAdmin(req);const id=oid(req.params.id),body=req.body||{},doc=await Lodging.findById(id).select("+owner").lean();
 if(!doc)throw fail(404,'Ficha no encontrada.');
 const filter={_id:id,reviewVersion:doc.reviewVersion,verificationStatus:doc.verificationStatus};
 let updates;
 if(body.action==="retry-notice"){
  if(doc.verificationStatus!=="approved"||doc.blocked||body.revision!==doc.reviewVersion||String(doc.owner)===String(req.user.id))throw fail(409,"La ficha no tiene una aprobación vigente.");
  rate(req.user.id,"retry-notice",8);
  const notice=await noticeSafely(doc,"approved");if(!notice)throw fail(503,"No se pudo registrar el aviso. La aprobación no cambió.");return res.json({ok:true,noticeQueued:true});
 }
 if(body.action==='approve'){
  if(String(doc.owner)===String(req.user.id))throw fail(403,'La cuenta revisora no puede aprobar su propia ficha.');
  if(doc.blocked||doc.verificationStatus!=='pending'||body.revision!==doc.reviewVersion||!V.approvalValid(body))throw fail(409,'Revisá documentos, fotos, referencia y vencimiento (máximo 180 días).');
  const cat=await requiredCategory();
  if(doc.category!==cat.slug||!cat.subcategories.some(s=>s.slug===doc.subtype))throw fail(409,'La categoría o el tipo de hospedaje no está activo.');
  const proofs=await proofsFor(doc);
  if(!V.canSubmit('draft',proofs)||!V.exactAddress(doc.street,doc.streetNumber,doc.locality)||!await ownerAllowed(doc,doc.owner))throw fail(409,'Faltan documentos, fotos distintas, domicilio exacto o cuenta habilitada.');
  // Keep only approved public photos for the validity of the review; private documents retain their original TTL.
  await Evidence.updateMany({...proofQuery(doc),kind:{$in:V.photoKinds}},{$max:{expiresAt:new Date(body.verifiedUntil)}});
  updates={verificationStatus:'approved',addressVerified:true,photosVerified:true,verifiedUntil:new Date(body.verifiedUntil),reviewedAt:new Date(),reviewer:oid(req.user.id),reviewReference:body.reference.trim(),reviewHashes:proofs.map(x=>x.hash),reviewNote:null};
 }else if(body.action==='reject'||body.action==='revoke'){
  if(body.revision!==doc.reviewVersion||typeof body.note!=='string'||body.note.trim().length<5||body.note.length>500)throw fail(400,'Indicá el motivo.');
  updates={verificationStatus:'rejected',addressVerified:false,photosVerified:false,verifiedUntil:null,reviewNote:body.note.trim(),reviewedAt:new Date(),reviewer:oid(req.user.id)};
 }else if(body.action==='block')updates={blocked:true,verificationStatus:'rejected',addressVerified:false,photosVerified:false,verifiedUntil:null,reviewNote:'Bloqueado por administración.'};
 else if(body.action==='unblock')updates={blocked:false,verificationStatus:'draft',addressVerified:false,photosVerified:false,verifiedUntil:null,reviewVersion:randomUUID()};
 else throw fail(400,'Acción inválida.');
 filter.blocked=doc.blocked;
 if(!(await Lodging.updateOne(filter,{$set:updates,$inc:{__v:1}})).modifiedCount)throw fail(409,'Ficha modificada o sin cambios.');
 const kind={approve:'approved',reject:'rejected',revoke:'revoked',block:'blocked'}[body.action];
 const notice=kind?await noticeSafely({...doc,...updates},kind):null;
 res.json({ok:true,verificationStatus:updates.verificationStatus,active:doc.active,verifiedUntil:updates.verifiedUntil,noticeQueued:!!notice});
});
module.exports.adminReview=wrap(async(req,res)=>{
 await checkAdmin(req);
 if(!["approved","rejected"].includes(req.body.status)||!req.body.updatedAt||!Number.isFinite(new Date(req.body.updatedAt).getTime()))throw fail(400,"Estado inválido");
 const review=await Review.findOneAndUpdate({_id:oid(req.params.id),status:"pending",updatedAt:new Date(req.body.updatedAt)},{$set:{status:req.body.status}},{new:true});if(!review)throw fail(409,"Valoración ya revisada");res.json({ok:true});
});


