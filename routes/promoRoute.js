const express=require('express');
const router=express.Router();
const auth=require('../middleware/authMiddleware');
const connect=require('../config/db');
const Campaign=require('../models/promoCampaignModel');
const Product=require('../models/productoModel');
const Business=require('../models/businessModel');
const {isAdminCommerceId}=require('../utils/adminCommerce');
const service=require('../utils/promoCampaign');
const {editable,hasAccepted,participantCount,publicStage,noticeAllowed}=require('../utils/promoRules');
const themes=['clasico','oceano','grafito','cobre','marfil'];
const wrap=fn=>async(req,res)=>{try{await connect();await fn(req,res);}catch(e){console.warn("[promo]",req.method,req.path,e.status||e.code||500,e.status?e.message:"");res.status(e.status|| (e.code===11000?409:500)).json({message:e.status?e.message:e.code===11000?'Ya hay una campaña activa.':'No se pudo completar la operación.'});}};
async function superAdmin(req){if(!await isAdminCommerceId(req.user.id))throw Object.assign(new Error('Solo administración oficial.'),{status:403});}
const dto=(c,entries=[])=>c?{id:c._id,type:c.type,status:c.status,test:c.test,min_products_trigger:c.min_products_trigger,count:c.entries.length,participantCount:participantCount(c),pausedAt:c.pausedAt,createdAt:c.createdAt,updatedAt:c.updatedAt,live_starts_at:c.live_starts_at,ends_at:c.ends_at,visuals:c.visuals,archivedAt:c.archivedAt,entries,serverNow:Date.now()}:null;
router.get('/public',wrap(async(req,res)=>{
  res.set('Cache-Control','no-store');
  const c=await service.readPublic();
  if(!c||c.test||c.pausedAt||!['COUNTDOWN_24H','LIVE'].includes(c.status))return res.json(null);
  let entries=[];
  if(c.status==='LIVE'){
    const v=require('../utils/categoryVisibility');const disabled=await v.inactiveValues();
    const products=await Product.find({_id:{$in:c.entries.map(e=>e.product)},promoLive:c.type,blocked:{$ne:true},paused:{$ne:true},...v.productGuard(disabled)}).select('stock name image images businessId category').lean();
    const b=await Business.find(v.and({_id:{$in:products.map(p=>p.businessId)},blocked:{$ne:true},suspended:{$ne:true}},v.businessGuard(disabled))).select('_id name city logo verified').lean();
    const allowed=new Map(b.map(x=>[String(x._id),x]));
    const byProduct=new Map(products.map(p=>[String(p._id),p]));
    entries=c.entries.flatMap(e=>{const p=byProduct.get(String(e.product));return p&&allowed.has(String(p.businessId))?[{product:e.product,business:e.business,name:p.name,image:p.image,images:p.images,stock:p.stock,category:p.category,businessName:allowed.get(String(p.businessId)).name,businessCity:allowed.get(String(p.businessId)).city,businessLogo:allowed.get(String(p.businessId)).logo,businessVerified:allowed.get(String(p.businessId)).verified,reference:e.reference,discount:e.discount,promoPrice:e.promoPrice,soldOut:p.stock<=0}]:[];});
  }
  if(+new Date(c.ends_at)<=Date.now()){await service.refresh();return res.json(null);}
  res.json(dto(c,entries));
}));
// Lightweight announcement for the global UI, including recruitment. Never expose
// test campaigns, paused campaigns, or product details on this endpoint.
router.get('/public/announcement',wrap(async(req,res)=>{
  res.set('Cache-Control','no-store');
  // Keep the announcement lightweight, but finalize expired campaigns even when
  // paused without depending on a scheduled job.
  const now=Date.now();
  let c=await Campaign.findOne({slot:'real',test:false,status:{$in:['RECRUITING','COUNTDOWN_24H','LIVE']}})
    .select('type status test pausedAt live_starts_at ends_at visuals').lean();
  if(c&&(+c.ends_at<=now||(!c.pausedAt&&c.status==='COUNTDOWN_24H'&&c.live_starts_at&&+c.live_starts_at<=now)))c=await service.refresh();
  if(!c||c.test||c.pausedAt||!['RECRUITING','COUNTDOWN_24H','LIVE'].includes(c.status)||+c.ends_at<=Date.now())return res.json(null);
  return res.json({id:String(c._id),type:c.type,status:c.status,test:false,live_starts_at:c.live_starts_at,ends_at:c.ends_at,visuals:c.visuals,serverNow:Date.now()});
}));
const eligibleBusiness=userId=>Business.findOne({owner:userId,blocked:{$ne:true},suspended:{$ne:true}}).select('_id');
const active=c=>c&&c.status!=='ENDED'?c:null;
function dispatchSoon(){
 const promise=require('../utils/promoNotice').dispatch().catch(e=>console.warn('[promo] dispatch',e.message));
 try{require('@vercel/functions').waitUntil(promise);}catch{ /* cron retries pending batches */ }
}
router.get('/merchant',auth,wrap(async(req,res)=>{
 res.set('Cache-Control','no-store');
 const [raw,b,isSuperAdmin]=await Promise.all([service.readPublic(),eligibleBusiness(req.user.id),isAdminCommerceId(req.user.id)]);
 const c=b?active(raw):null;
 const products=b?await Product.find({businessId:b._id}).select('name price discount stock paused blocked promoReservation').lean():[];
 res.json({campaign:dto(c,c?.entries.filter(e=>String(e.owner)===String(req.user.id)&&String(e.business)===String(b._id))||[]),products,hasBusiness:!!b,isSuperAdmin,accepted:!!(c&&hasAccepted(c,req.user.id,b._id))});
}));
router.get('/invitation',auth,wrap(async(req,res)=>{
 res.set('Cache-Control','no-store');
 const b=await eligibleBusiness(req.user.id);
 if(!b)return res.json(null);
 const c=await Campaign.findOne({slot:'real',test:false,pausedAt:{$exists:false},status:{$in:['RECRUITING','COUNTDOWN_24H']},ends_at:{$gt:new Date()}});
 if(!c||!editable(c.status)||hasAccepted(c,req.user.id,b._id)||(c.live_starts_at&&+c.live_starts_at<=Date.now()))return res.json(null);
 const name=c.type==='CYBER'?'Cyber Monday':'Black Friday';
 res.json({id:'promo-'+c._id,title:'Invitación a '+name,body:'Aceptá participar para sumar los productos de tu comercio.',url:'/campanas'});
}));
// One public update per stage, with a tailored invitation instead for unregistered merchants.
router.get('/updates',auth,wrap(async(req,res)=>{
 res.set('Cache-Control','no-store');
 const c=await Campaign.findOne({slot:'real',test:false,pausedAt:{$exists:false},ends_at:{$gt:new Date()}}).lean();
 const stage=publicStage(c);
 if(!stage||!noticeAllowed(c,stage))return res.json(null);
 const name=c.type==='CYBER'?'Cyber Monday':'Black Friday';
 if(stage==='PUBLIC_UPCOMING'){
  const b=await eligibleBusiness(req.user.id);
  if(b&&!hasAccepted(c,req.user.id,b._id))return res.json({id:'promo-'+c._id,title:'Invitación a '+name,body:'Participá voluntariamente con los productos y descuentos que elijas.',url:'/campanas',invitation:true});
 }
 return res.json({id:'promo-'+c._id+(stage==='PUBLIC_LIVE'?'-PUBLIC_LIVE':''),title:stage==='PUBLIC_LIVE'?'¡Comenzó '+name+'!':'¡Se viene '+name+'!',body:stage==='PUBLIC_LIVE'?'Descubrí las ofertas de los comercios participantes.':'Los comercios están preparando sus ofertas. Te avisaremos cuando empiece.',url:stage==='PUBLIC_LIVE'?'/':'/campanas',invitation:false});
}));
router.post('/merchant/accept',auth,wrap(async(req,res)=>{
 const c=await service.acceptCampaign(req.user.id,req.body.campaignId,req.body.termsVersion);
 res.json({id:c._id,accepted:true});
}));
router.patch('/merchant/:id',auth,wrap(async(req,res)=>{
 const c=await service.changeEntry(req.user.id,req.params.id,req.body.action,req.body.discount);res.json(dto(c));
}));
router.put('/theme',auth,wrap(async(req,res)=>{
 if(!themes.includes(req.body.theme))return res.status(400).json({message:'Tema inválido.'});
 const b=await Business.findOneAndUpdate({owner:req.user.id},{$set:{appearanceTheme:req.body.theme}},{new:true});
 if(!b)return res.status(404).json({message:'Creá tu negocio primero.'});
 res.json({theme:b.appearanceTheme});
}));
router.get('/admin',auth,wrap(async(req,res)=>{
 await superAdmin(req);const real=await service.refresh();const test=await service.refresh('test');
 const history=await Campaign.find({test:{$ne:true},archivedAt:{$exists:false}}).sort({createdAt:-1}).limit(50);
 const archived=await Campaign.find({test:{$ne:true},archivedAt:{$exists:true}}).sort({archivedAt:-1}).limit(20);
 const noticeStats=await require("../utils/promoNotice").recruitmentStats(active(real));
 res.set("Cache-Control","no-store");
 res.json({real:dto(active(real)),test:dto(active(test),test?.entries),noticeStats,history:history.map(c=>({...dto(c),controls:c.controls})),archived:archived.map(c=>dto(c))});
}));
router.post('/admin',auth,wrap(async(req,res)=>{
 await superAdmin(req);const c=await service.start(req.user.id,{...req.body,test:req.body.test===true});if(!c.test)dispatchSoon();res.status(201).json(dto(c));
}));
router.patch('/admin/:id',auth,wrap(async(req,res)=>{
 await superAdmin(req);if(!/^[a-f0-9]{24}$/i.test(req.params.id))return res.status(400).json({message:'Campaña inválida.'});
 const c=await service.editCampaign(req.user.id,req.params.id,req.body);res.json(dto(c,c.test?c.entries:[]));if(!c.test)dispatchSoon();
}));
router.delete('/admin/:id',auth,wrap(async(req,res)=>{
 await superAdmin(req);if(!/^[a-f0-9]{24}$/i.test(req.params.id))return res.status(400).json({message:'Campaña inválida.'});
 const c=await service.archiveCampaign(req.user.id,req.params.id);res.json(dto(c));
}));
router.post('/admin/restore/:id',auth,wrap(async(req,res)=>{
 await superAdmin(req);if(!/^[a-f0-9]{24}$/i.test(req.params.id))return res.status(400).json({message:'Campaña inválida.'});
 const c=await service.archiveCampaign(req.user.id,req.params.id,true);res.json(dto(c));
}));
router.post('/admin/control/:id',auth,wrap(async(req,res)=>{
 await superAdmin(req);const c=await service.control(req.user.id,req.params.id,req.body.action);res.json(dto(c));if(req.body.action==='resume')dispatchSoon();
}));
router.post('/admin/test/:action',auth,wrap(async(req,res)=>{
 await superAdmin(req);const c=await service.testAction(req.user.id,req.params.action);res.json(dto(c,c.entries));
}));
router.get('/tick',wrap(async(req,res)=>{
 if(!process.env.CRON_SECRET||req.headers.authorization!=='Bearer '+process.env.CRON_SECRET)return res.sendStatus(401);
 // Piggyback on the authenticated scheduled job; failures never block promotions.
 require('../utils/courierPricing').kickPricing();
 await service.refresh();await service.refresh('test');await require('../utils/promoNotice').dispatch();res.json({ok:true});
}));
module.exports=router;

