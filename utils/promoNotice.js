// Durable per-stage cursor. Lease prevents concurrent workers sending the same batch.
const Campaign=require('../models/promoCampaignModel');
const Business=require('../models/businessModel');
const User=require('../models/userModel');
const Notification=require('../models/notificationModel');
const {notifyUsers}=require('../routes/pushRoute');
const crypto=require('node:crypto');
async function dispatch(){
 await Notification.init();
 const now=new Date();
 const leaseId=crypto.randomUUID();
 const c=await Campaign.findOneAndUpdate({test:false,slot:'real',pausedAt:{$exists:false},notices:{$elemMatch:{done:false,$or:[{leaseUntil:{$exists:false}},{leaseUntil:{$lte:now}}]}}},
 {$set:{'notices.$.leaseUntil':new Date(+now+120000),'notices.$.leaseId':leaseId}},{new:true});
 if(!c)return;
 const n=c.notices.find(x=>x.leaseId===leaseId);
 const name=c.type==='CYBER'?'Cyber Monday':'Black Friday';
 const recruiting=n.stage==='RECRUITING';
 const title=recruiting?'Prepará tu tienda para '+name:'¡En 24 hs llega '+name+' a Rosario Market!';
 const message=recruiting?'Aceptá la invitación en Campañas comerciales para adherir tus productos.':'Entrá a Campañas comerciales para participar con tu negocio.';
 // Skip delayed announcements that are no longer accurate.
 if(c.status!==n.stage&&!(recruiting&&c.status==='COUNTDOWN_24H')){await finish(true);return;}
 const filter={...(n.cursor?{_id:{$gt:n.cursor}}:{}),owner:{$ne:null},blocked:{$ne:true},suspended:{$ne:true}};
 const docs=await Business.find(filter).select('owner').sort({_id:1}).limit(40).lean();
 const ids=[...new Set(docs.map(x=>String(x.owner)).filter(x=>x!=='undefined'&&x!=='null'))];
 for(const userId of ids){
   if(!await Campaign.exists({_id:c._id,slot:'real',pausedAt:{$exists:false}}))return finish(false);
   // Persist internal notice once before the external fan-out.
   const r=await Notification.updateOne({userId,'meta.promoKey':String(c._id)+':'+n.stage},{$setOnInsert:{userId,type:'general',title,message,read:false,meta:{promoKey:String(c._id)+':'+n.stage,url:'/campanas',campaignId:String(c._id)}}},{upsert:true});
   if(r.upsertedCount && await User.exists({_id:userId,notificationsEnabled:true}))await notifyUsers([userId],{title,body:message,url:'/campanas',tag:'promo-'+c._id+'-'+n.stage});
 }
 await finish(docs.length<40,docs.at(-1)?._id);
 async function finish(done,cursor){
  await Campaign.updateOne({_id:c._id,'notices.leaseId':leaseId},{$set:{'notices.$.done':done,'notices.$.leaseUntil':new Date(0),...(cursor?{'notices.$.cursor':cursor}:{})},$unset:{'notices.$.leaseId':1}});
 }
}
module.exports={dispatch};
