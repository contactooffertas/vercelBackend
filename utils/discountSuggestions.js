const mongoose=require('mongoose');
const Product=require('../models/productoModel');
const Shop=require('../models/businessModel');
const Event=require('../models/TrackingEvent');
const Cart=require('../models/cartModel');
const Order=require('../models/orderModel');
const DAY=86400000;
const inbox=()=>mongoose.connection.db.collection('seller_discount_suggestions');
const eligible=now=>({
  stock:{$gt:0},price:{$gte:1},blocked:{$ne:true},underReview:{$ne:true},
  discount:{$in:[null,0]},updatedAt:{$lte:new Date(+now-14*DAY)},
  $or:[{'flashOffer.active':{$ne:true}},{'flashOffer.endAt':{$lte:now}}],
  $expr:{$eq:[{$ifNull:['$originalPrice','$price']},'$price']}
});
async function quiet(id,now){
  const since=new Date(+now-14*DAY);
  const hits=await Promise.all([
    Event.exists({createdAt:{$gte:since},'properties.product_id':String(id),event_name:{$in:['product_view','product_click','product_share','whatsapp_click','lead_conversion','dwell_time']}}),
    Cart.exists({'items.product':id,updatedAt:{$gte:since}}),
    Order.exists({'items.product':id,$or:[{date:{$gte:since}},{createdAt:{$gte:since}}]})
  ]);
  return !hits.some(Boolean);
}
const active={blocked:{$ne:true},suspended:{$ne:true}};
const money=n=>n.toLocaleString('es-AR',{style:'currency',currency:'ARS'});
exports.run=async()=>{
  const now=new Date(),col=inbox();
  const hour=now.getUTCHours();
  if(hour<13||hour>=23)return {created:0,sent:0};
  const pool=await Product.aggregate([{$match:eligible(now)},{$sample:{size:20}},{$project:{name:1,businessId:1,price:1,updatedAt:1}}]);
  let sent=0,created=0;
  for(const p of pool){
    if(created>=4)break;
    if(!p.businessId)continue;
    const shop=await Shop.findOne({_id:p.businessId,...active}).select('owner').lean();
    if(!shop?.owner)continue;
    const owner=String(shop.owner);
    const prior=await col.findOne({_id:owner});
    if(prior && (+prior.created>+now-7*DAY || (String(prior.product)===String(p._id)&&+prior.created>+now-30*DAY)))continue;
    if(!await quiet(p._id,now))continue;
    const suggestion={key:new mongoose.Types.ObjectId().toString(),product:p._id,shop:shop._id,name:p.name,price:p.price,version:p.updatedAt,created:now,expires:new Date(+now+7*DAY),state:'pending'};
    try{
      const result=await col.updateOne({_id:owner,key:prior?.key??null},{$set:suggestion},{upsert:!prior});
      if(!result.modifiedCount&&!result.upsertedCount)continue;
    }catch(e){if(e.code===11000)continue;throw e}
    created++;
    try{
      const receipt=await require('../routes/pushRoute').notifyUsers([owner],{
        title:'Una idea para tu catálogo',body:p.name.slice(0,65)+' · ¿Querés probar un 5 % de descuento por 24 horas?',
        url:'/mis-productos',type:'general',tag:'discount-'+suggestion.key
      });
      if(receipt.totalDelivered)sent++;
    }catch(e){console.error('discount push',e.code||e.name)}
  }
  return {created,sent};
};
async function find(owner,now,key){
  const row=await inbox().findOne({_id:owner,state:'pending',expires:{$gt:now},...(key?{key}:{})});
  if(!row||!await Shop.exists({_id:row.shop,owner,...active}))return null;
  return row;
}
function criteria(row,now){
  return {...eligible(now),_id:row.product,businessId:row.shop,price:row.price,updatedAt:{$eq:row.version,$lte:new Date(+now-14*DAY)}};
}
exports.get=async(req,res)=>{
  try{
    const now=new Date(),row=await find(req.user.id,now);
    if(!row||!await Product.exists(criteria(row,now)))return res.json(null);
    res.json({key:row.key,name:row.name,price:money(row.price),final:money(row.price*0.95)});
  }catch{res.sendStatus(503)}
};
exports.decide=async(req,res)=>{
  try{
    const {key,decision}=req.body||{};
    if(typeof key!=='string'||!(/^[a-f0-9]{24}$/).test(key)||!['accept','reject'].includes(decision))return res.sendStatus(400);
    const owner=req.user.id,now=new Date(),row=await find(owner,now,key);
    if(!row)return res.sendStatus(409);
    const accept=decision==='accept';
    const claim=await inbox().updateOne({_id:owner,key,state:'pending'},{$set:{state:accept?'processing':'rejected'}});
    if(!claim.modifiedCount)return res.sendStatus(409);
    if(!accept)return res.json({applied:false});
    const changed=await quiet(row.product,now)&&await Shop.exists({_id:row.shop,owner,...active})&&
      await Product.updateOne(criteria(row,now),{$set:{flashOffer:{active:true,discount:5,startAt:now,endAt:new Date(+now+DAY),durationHours:24}}});
    const applied=!!changed?.modifiedCount;
    await inbox().updateOne({_id:owner,key},{$set:{state:applied?'accepted':'expired'}});
    return res.status(applied?200:409).json({applied});
  }catch{res.sendStatus(503)}
};
