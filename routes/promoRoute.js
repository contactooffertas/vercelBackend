const express=require('express');
const router=express.Router();
const auth=require('../middleware/authMiddleware');
const connect=require('../config/db');
const Campaign=require('../models/promoCampaignModel');
const Product=require('../models/productoModel');
const Business=require('../models/businessModel');
const {isAdminCommerceId}=require('../utils/adminCommerce');
const service=require('../utils/promoCampaign');
const themes=['clasico','oceano','grafito','cobre','marfil'];
const wrap=fn=>async(req,res)=>{try{await connect();await fn(req,res);}catch(e){res.status(e.status|| (e.code===11000?409:500)).json({message:e.status?e.message:e.code===11000?'Ya hay una campaña activa.':'No se pudo completar la operación.'});}};
async function superAdmin(req){if(!await isAdminCommerceId(req.user.id))throw Object.assign(new Error('Solo administración oficial.'),{status:403});}
const dto=(c,entries=[])=>c?{id:c._id,type:c.type,status:c.status,test:c.test,min_products_trigger:c.min_products_trigger,count:c.entries.length,live_starts_at:c.live_starts_at,ends_at:c.ends_at,entries,serverNow:Date.now()}:null;
router.get('/public',wrap(async(req,res)=>{
  res.set('Cache-Control','no-store');
  const c=await service.refresh();
  if(!c||!['COUNTDOWN_24H','LIVE'].includes(c.status))return res.json(null);
  let entries=[];
  if(c.status==='LIVE'){
    const products=await Product.find({_id:{$in:c.entries.map(e=>e.product)},promoLive:c.type,blocked:{$ne:true},paused:{$ne:true}}).select('stock name image businessId').lean();
    const b=await Business.find({_id:{$in:products.map(p=>p.businessId)},blocked:{$ne:true},suspended:{$ne:true}}).select('_id').lean();
    const allowed=new Set(b.map(x=>String(x._id)));
    entries=c.entries.flatMap(e=>{const p=products.find(p=>String(p._id)===String(e.product));return p&&allowed.has(String(p.businessId))?[{product:e.product,business:e.business,name:p.name,image:p.image,reference:e.reference,discount:e.discount,promoPrice:e.promoPrice,soldOut:p.stock<=0}]:[];});
  }
  res.json(dto(c,entries));
}));
router.get('/merchant',auth,wrap(async(req,res)=>{
 const c=await service.refresh(); const b=await Business.findOne({owner:req.user.id}).select('_id appearanceTheme');
 const products=b?await Product.find({businessId:b._id}).select('name price discount stock paused blocked promoReservation').lean():[];
 res.json({campaign:dto(c,c?.entries.filter(e=>String(e.owner)===String(req.user.id))||[]),products,hasBusiness:!!b,theme:b?.appearanceTheme||'clasico'});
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
 res.json({real:dto(real,real?.entries),test:dto(test,test?.entries)});
}));
router.post('/admin',auth,wrap(async(req,res)=>{
 await superAdmin(req);const c=await service.start(req.user.id,{...req.body,test:req.body.test===true});res.status(201).json(dto(c));
}));
router.post('/admin/test/:action',auth,wrap(async(req,res)=>{
 await superAdmin(req);const c=await service.testAction(req.user.id,req.params.action);res.json(dto(c,c.entries));
}));
router.get('/tick',wrap(async(req,res)=>{
 if(!process.env.CRON_SECRET||req.headers.authorization!=='Bearer '+process.env.CRON_SECRET)return res.sendStatus(401);
 await service.refresh();await service.refresh('test');await require('../utils/promoNotice').dispatch();res.json({ok:true});
}));
module.exports=router;
