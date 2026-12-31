const mongoose=require("mongoose");
const Category=require("../models/categoryModel"),Product=require("../models/productoModel"),Business=require("../models/businessModel"),Lodging=require("../models/lodgingModel");
const {categoryQueryValues,normalizeCategory}=require("../utils/categories");
const {fold}=require("../utils/lodgingInstitutions");
const fail=(status,message)=>Object.assign(new Error(message),{status});
const wrap=fn=>async(req,res)=>{try{await fn(req,res)}catch(e){res.status(e.status||500).json({message:e.status?e.message:"No se pudo guardar la categoría. No se aplicaron cambios."});}};
function parseSubcategories(value){
 if(!Array.isArray(value)||value.length>40)throw fail(400,"Subcategorías inválidas");
 const result=value.map(item=>{const name=String(typeof item==="string"?item:item?.name||"").trim();const slug=fold(typeof item==="string"?item:item?.slug||name).replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"");if(!name||name.length>100||!slug||slug.length>100)throw fail(400,"Subcategoría inválida");return {name,slug};});
 if(new Set(result.map(s=>s.slug)).size!==result.length)throw fail(400,"No repitas subcategorías");
 return result;
}
async function impact(c,session){
 const aliases=categoryQueryValues(c.slug);
 const wanted=mongoose.connection.db.collection("wanted");
 // Run sequentially: MongoDB does not support parallel operations in a transaction.
 const opts=session?{session}:{};
 const products=await Product.countDocuments({category:{$in:aliases}},opts);
 const businesses=await Business.countDocuments({categories:{$in:aliases}},opts);
 const lodgings=await Lodging.countDocuments({category:{$in:aliases}},opts);
 const requests=await wanted.countDocuments({slug:{$in:aliases},service:{$ne:true},closed:false},opts);
 const reserved=await Product.countDocuments({category:{$in:aliases},promoReservation:{$exists:true,$ne:null}},opts);
 return {products,businesses,lodgings,requests,reserved};
}
exports.parseSubcategories=parseSubcategories;
exports.impact=wrap(async(req,res)=>{const c=await Category.findById(req.params.id);if(!c)throw fail(404,"Categoría no encontrada");res.set("Cache-Control","no-store");res.json(await impact(c));});
exports.status=wrap(async(req,res)=>{
 const {isActive,action,targetSlug,expected}=req.body||{};
 if(typeof isActive!=="boolean")throw fail(400,"Indicá el estado de la categoría");
 if(isActive){const c=await Category.findByIdAndUpdate(req.params.id,{$set:{active:true}},{new:true,runValidators:true});if(!c)throw fail(404,"Categoría no encontrada");return res.json(c);}
 if(!["hide","move"].includes(action)||!expected)throw fail(400,"Confirmá el impacto antes de desactivar");
 const session=await mongoose.startSession();
 try{await session.withTransaction(async()=>{
  const c=await Category.findById(req.params.id).session(session);if(!c)throw fail(404,"Categoría no encontrada");
  if(!c.active)return;
  const seen=await impact(c,session);
  if(Object.keys(seen).some(k=>seen[k]!==expected[k]))throw fail(409,"Cambió la cantidad de elementos. Volvé a revisar antes de confirmar.");
  if(seen.reserved)throw fail(409,"Hay productos reservados en una campaña. Esperá a que finalice.");
  if(action==="move"){
    const target=await Category.findOne({slug:normalizeCategory(targetSlug),active:true}).session(session);
    if(!target||target.slug===c.slug)throw fail(400,"Elegí otra categoría activa");
    if(target.slug==="hospedaje"&&seen.products)throw fail(409,"Los productos no se convierten automáticamente en fichas de alojamiento.");
    if(seen.requests)throw fail(409,"Hay avisos de búsqueda abiertos. Cerrá esos avisos o elegí ocultar sin mover para conservar su historial.");
    if(seen.lodgings)throw fail(409,"Los alojamientos necesitan su ficha propia. Elegí ocultar sin mover; no se convierten en productos.");
    const aliases=categoryQueryValues(c.slug);
    await Product.updateMany({category:{$in:aliases}},{$set:{category:target.slug}},{session});
    await Business.updateMany({categories:{$in:aliases}},[{$set:{categories:{$setUnion:[{$filter:{input:"$categories",as:"cat",cond:{$not:[{$in:["$$cat",aliases]}]}}},[target.slug]]}}}],{session});
  }
  c.active=false;await c.save({session});
 });}finally{await session.endSession();}
 res.json({ok:true,isActive:false});
});
exports.update=wrap(async(req,res)=>{
 const c=await Category.findById(req.params.id);if(!c)throw fail(404,"Categoría no encontrada");
 if(req.body.slug&&normalizeCategory(req.body.slug)!==c.slug)throw fail(400,"El identificador público es permanente; creá una nueva categoría y reasigná los ítems.");
 if((typeof req.body.active==="boolean"&&req.body.active!==c.active)||(typeof req.body.isActive==="boolean"&&req.body.isActive!==c.active))throw fail(400,"Usá el control de estado para revisar el impacto");
 if(req.body.name!==undefined){const name=String(req.body.name).trim();if(!name||name.length>100)throw fail(400,"Nombre inválido");c.name=name;}
 if(req.body.iconName!==undefined)c.iconName=String(req.body.iconName).slice(0,60);
 if(req.body.subcategories!==undefined){const sub=parseSubcategories(req.body.subcategories);const removed=c.subcategories.filter(x=>!sub.some(y=>y.slug===x.slug)).map(x=>x.slug);if(await Lodging.exists({category:c.slug,subtype:{$in:removed}}))throw fail(409,"Hay fichas asociadas a una subcategoría que intentás quitar.");c.subcategories=sub;}
 if(req.body.order!==undefined)c.order=Number(req.body.order);
 await c.save();res.json(c);
});
