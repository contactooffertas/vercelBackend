const express=require('express');
const mongoose=require('mongoose');
const router=express.Router();
const auth=require('../middleware/authMiddleware');
const User=require('../models/userModel');
const Product=require('../models/productoModel');
const Order=require('../models/orderModel');
const Event=require('../models/TrackingEvent');
const DAY=86400000;
const db=()=>mongoose.connection.db.collection('product_interest');
const idOK=id=>typeof id==='string' && /^[a-f0-9]{24}$/.test(id);
const valid={blocked:{$ne:true},underReview:{$ne:true},stock:{$gt:0}};
async function product(id,user){
  const p=await Product.findOne({_id:id,...valid}).select('name price image businessId user')
    .populate('businessId','name blocked owner').lean();
  if(!p?.businessId || p.businessId.blocked || (user && [p.user,p.businessId.owner].some(x=>String(x)===user)))return null;
  return p;
}
async function ranking(){
  const rows=await Event.aggregate([
    {$match:{createdAt:{$gte:new Date(Date.now()-7*DAY)},event_name:'product_view','properties.consent':'stats-v1','properties.product_id':{$type:'string'}}},
    {$group:{_id:{product:'$properties.product_id',browser:'$anonymous_id'}}},
    {$group:{_id:'$_id.product',views:{$sum:1}}},
    {$sort:{views:-1,_id:1}},{$limit:40}
  ]);
  const items=await Product.find({...valid,_id:{$in:rows.map(r=>r._id).filter(idOK)}})
    .select('name price image businessId').populate('businessId','name blocked').lean();
  const result=[];
  for(const row of rows){
    const p=items.find(x=>String(x._id)===row._id);
    if(p?.businessId && !p.businessId.blocked)result.push({_id:p._id,name:p.name,price:p.price,image:p.image,business:{_id:p.businessId._id,name:p.businessId.name},views:row.views});
  }
  return result.slice(0,5);
}
router.ranking=async(req,res)=>{
  try{res.set('Cache-Control','private,no-store').json(await ranking())}
  catch{res.sendStatus(503)}
};
router.use((req,res,next)=>{res.set('Cache-Control','private,no-store');next()});
router.post('/run',async(req,res)=>{
  if(!await require('../utils/interestJob')(req.headers.authorization))return res.sendStatus(403);
  const now=new Date();
  const filter={enabled:true,due:{$lte:now,$gte:new Date(+now-DAY)},$or:[{last:{$exists:false}},{last:{$lte:new Date(+now-7*DAY)}}]};
  let accepted=0,skipped=0;
  try{
    await db().updateMany({'recent.at':{$lt:new Date(+now-30*DAY)}},{$pull:{recent:{at:{$lt:new Date(+now-30*DAY)}}}});
    await db().updateMany({due:{$lt:new Date(+now-DAY)}},{$unset:{due:1,pending:1}});
    await db().updateMany({started:{$lt:new Date(+now-3600000)}},{$unset:{started:1,view:1}});
    for(const row of await db().find(filter).sort({due:1}).limit(8).toArray()){
      const id=row.pending,user=row._id;
      const match={...filter,_id:user,pending:id,due:row.due,sent:{$ne:id}};
      const p=await product(id,user);
      if(!p || !await User.exists({_id:user}) || await Order.exists({user,'items.product':id})){
        await db().updateOne(match,{$unset:{due:1,pending:1}}); skipped++;continue;
      }
      const claim=await db().updateOne(match,{$unset:{due:1,pending:1},$addToSet:{sent:id},$set:{last:now}});
      if(!claim.modifiedCount)continue;
      if(!await db().findOne({_id:user,enabled:true,last:now}) || await Order.exists({user,'items.product':id}))continue;
      const result=await require('./pushRoute').notifyUsers([user],{
        title:'¿Todavía te interesa?',body:p.name.slice(0,80)+' · '+p.businessId.name+'. Volvé a verlo en Rosario Market.',
        url:'/negocio/'+p.businessId._id+'?p='+id,tag:'rm-interest-'+id,type:'general'
      });
      if(result.totalDelivered>0)accepted++;else skipped++;
    }
    const suggestions=await require('../utils/discountSuggestions').run().catch(e=>{console.error('discount suggestions',e.name);return null});
    res.json({accepted,skipped,suggestions});
  }catch{res.sendStatus(503)}
});
router.use(auth);
router.use(async(req,res,next)=>{
  try{
    if(!idOK(req.user.id)||!await User.exists({_id:req.user.id}))return res.sendStatus(401);
    next();
  }catch{res.sendStatus(503)}
});
router.get('/discount',require('../utils/discountSuggestions').get);
router.post('/discount',require('../utils/discountSuggestions').decide);
router.get('/mine',async(req,res)=>{
  try{
    const user=req.user.id;
    const row=await db().findOne({_id:user,personal:true});
    if(!row)return res.json({personal:false,items:[]});
    const recent=(row.recent||[]).filter(x=>+x.at>Date.now()-30*DAY);
    const ids=[...new Set(recent.map(x=>x.id))];
    const orders=await Order.distinct('items.product',{user,'items.product':{$in:ids}});
    const omit=new Set(orders.map(String));
    const items=await Product.find({...valid,_id:{$in:ids.filter(id=>!omit.has(id))}})
      .select('name price image businessId user').populate('businessId','name owner blocked').lean();
    const list=items.filter(p=>p.businessId&&!p.businessId.blocked&&String(p.businessId.owner)!==user&&String(p.user)!==user)
      .map(p=>{const hits=recent.filter(x=>x.id===String(p._id));
        return {_id:p._id,name:p.name,price:p.price,image:p.image,business:{_id:p.businessId._id,name:p.businessId.name},visits:hits.length,at:hits[0].at};
      }).sort((a,b)=>b.visits-a.visits||b.at-a.at).slice(0,5);
    res.json({personal:true,items:list});
  }catch{res.sendStatus(503)}
});
router.put('/mine',async(req,res)=>{
  const personal=req.body?.personal;
  if(typeof personal!=='boolean')return res.sendStatus(400);
  try{
    await db().updateOne({_id:req.user.id},personal?{$set:{personal:true}}:{$set:{personal:false},$unset:{recent:1}},{upsert:true});
    res.json({personal});
  }catch{res.sendStatus(503)}
});
router.post('/view',async(req,res)=>{
  const id=req.body?.product;
  if(!idOK(id))return res.sendStatus(400);
  try{
    await db().updateOne({_id:req.user.id,personal:true,recent:{$not:{$elemMatch:{id,at:{$gt:new Date(Date.now()-300000)}}}}},
      {$push:{recent:{$each:[{id,at:new Date()}],$position:0,$slice:50}}});
    res.sendStatus(204);
  }catch{res.sendStatus(503)}
});
router.get('/',async(req,res)=>{
  try{
    const row=await db().findOne({_id:req.user.id},{projection:{enabled:1,personal:1,bundle:1}});
    res.json({enabled:!!row?.enabled,personal:!!row?.personal,bundle:row?.bundle??null});
  }
  catch{res.sendStatus(503)}
});
router.put('/',async(req,res)=>{
  const enabled=req.body?.enabled;
  if(typeof enabled!=='boolean')return res.sendStatus(400);
  try{
    const change={$set:{enabled,changed:new Date()}};
    if(req.body.bundle==='products-v1'){
      change.$set.bundle=enabled;
      change.$set.personal=enabled;
    }
    if(!enabled)change.$unset={pending:1,due:1,view:1,started:1};
    if(req.body.bundle==='products-v1'&&!enabled)change.$unset.recent=1;
    await db().updateOne({_id:req.user.id},change,{upsert:true});
    if(req.body.bundle==='products-v1'){
      await User.updateOne({_id:req.user.id},{$set:{notificationsEnabled:enabled,pushEnabled:enabled}});
    }
    res.json({enabled});
  }catch{res.sendStatus(503)}
});
router.post('/:phase',async(req,res)=>{
  const id=req.body?.product, user=req.user.id, phase=req.params.phase;
  if(!idOK(id)||!['start','finish'].includes(phase))return res.sendStatus(400);
  const filter={_id:user,enabled:true,sent:{$ne:id},$or:[{last:{$exists:false}},{last:{$lte:new Date(Date.now()-7*DAY)}}]};
  try{
    if(phase==='start'){
      const result=await db().updateOne(filter,{$set:{view:id,started:new Date()}});
      return res.sendStatus(result.matchedCount?204:409);
    }
    if(!await product(id,user)||await Order.exists({user,'items.product':id}))return res.sendStatus(204);
    await db().updateOne({...filter,view:id,started:{$lte:new Date(Date.now()-30000),$gte:new Date(Date.now()-3600000)}},
      {$set:{pending:id,due:new Date(Date.now()+DAY)},$unset:{view:1,started:1}});
    res.sendStatus(204);
  }catch{res.sendStatus(503)}
});
module.exports=router;
