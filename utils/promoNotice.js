// Durable per-stage cursor and one campaign-wide lease. Only real events fan out.
const Campaign=require('../models/promoCampaignModel');
const Business=require('../models/businessModel');
const User=require('../models/userModel');
const Notification=require('../models/notificationModel');
const {notifyUsers}=require('../routes/pushRoute');
const {noticeAllowed}=require('./promoRules');
const crypto=require('node:crypto');
const eligible={owner:{$ne:null},blocked:{$ne:true},suspended:{$ne:true}};
const batchSize=40;
async function dispatch(){
 await Notification.init();
 const deadline=Date.now()+20000;
 for(let i=0;i<8&&Date.now()<deadline;i++){
   if(!await dispatchBatch())break;
 }
}
async function dispatchBatch(){
 const now=new Date(),leaseId=crypto.randomUUID();
 const available={test:false,slot:'real',pausedAt:{$exists:false},notices:{$not:{$elemMatch:{done:false,leaseUntil:{$gt:now}}}}};
 const candidate=await Campaign.findOne(available).select('notices').lean();
 const pending=candidate?.notices.find(n=>!n.done&&(!n.leaseUntil||+n.leaseUntil<=+now));
 if(!pending)return false;
 const c=await Campaign.findOneAndUpdate({...available,_id:candidate._id,$and:[{notices:{$elemMatch:{_id:pending._id,done:false,$or:[{leaseUntil:{$exists:false}},{leaseUntil:{$lte:now}}]}}}]},
 {$set:{'notices.$[stage].leaseUntil':new Date(+now+120000),'notices.$[stage].leaseId':leaseId}},
 {new:true,arrayFilters:[{'stage._id':pending._id}]});
 if(!c)return false;
 const n=c.notices.find(x=>x.leaseId===leaseId);
 if(!n)throw new Error('No se pudo obtener la etapa de avisos.');
 const name=c.type==='CYBER'?'Cyber Monday':'Black Friday';
 if(!noticeAllowed(c,n.stage)){await finish(true);return true;}
 const publicNotice=n.stage.startsWith('PUBLIC_');
 const filter=n.cursor?{_id:{$gt:n.cursor}}:{};
 const docs=publicNotice?await User.find(filter).select('_id').sort({_id:1}).limit(batchSize).lean():
 await Business.find({...filter,...eligible}).select('owner').sort({_id:1}).limit(batchSize).lean();
 const ids=[...new Set(docs.map(x=>String(publicNotice?x._id:x.owner)).filter(x=>x!=='undefined'&&x!=='null'))];
 // If the merchant already received the recruitment announcement, its invitation also
 // counts as the public upcoming notice. New merchants are still reached by this pass.
 const merchants=n.stage==='PUBLIC_UPCOMING'?new Set((await Business.distinct('owner',{...eligible,owner:{$in:ids}})).map(String)):new Set();
 for(let i=0;i<ids.length;i+=5){
   if(!await Campaign.exists({_id:c._id,slot:'real',status:c.status,pausedAt:{$exists:false},ends_at:{$gt:new Date()}})){await finish(false);return false;}
   await Promise.all(ids.slice(i,i+5).map(async userId=>{
     const stage=n.stage==='PUBLIC_UPCOMING'&&merchants.has(userId)?'RECRUITING':n.stage;
     const recruiting=stage==='RECRUITING',live=stage==='PUBLIC_LIVE',upcoming=stage==='PUBLIC_UPCOMING';
     const title=recruiting?'Prepará tu tienda para '+name:live?'¡Comenzó '+name+' en Rosario Market!':upcoming?'¡Se viene '+name+' a Rosario Market!':'¡Se acerca '+name+' a Rosario Market!';
     const message=recruiting?'Participá voluntariamente: elegí los productos y descuentos de tu comercio.':live?'Descubrí las ofertas de los comercios participantes.':upcoming?'Los comercios están preparando sus ofertas. Te avisaremos cuando comience.':'Entrá a Campañas comerciales para sumar tus productos antes del inicio.';
     const url=live?'/':'/campanas';
     const key={userId,'meta.promoKey':String(c._id)+':'+stage};
     const notice=await Notification.findOneAndUpdate(key,{$setOnInsert:{userId,type:'general',title,message,read:false,meta:{promoKey:String(c._id)+':'+stage,url,campaignId:String(c._id),pushState:'pending'}}},{upsert:true,returnDocument:'after'});
     if(notice?.meta?.pushState==='pending'){
       let state='skipped';
       if(await User.exists({_id:userId,notificationsEnabled:true})){
         const result=await notifyUsers([userId],{title,body:message,url,tag:'promo-'+c._id+'-'+stage});
         state=result.totalDelivered>0?'accepted':'no_channel';
       }
       await Notification.updateOne(key,{$set:{'meta.pushState':state,'meta.pushProcessedAt':new Date()}});
     }
   }));
 }
 await finish(docs.length<batchSize,docs.at(-1)?._id);
 return true;
 async function finish(done,cursor){
  await Campaign.updateOne({_id:c._id,'notices.leaseId':leaseId},{$set:{'notices.$.done':done,'notices.$.leaseUntil':new Date(0),...(cursor?{'notices.$.cursor':cursor}:{})},$unset:{'notices.$.leaseId':1}});
 }
}
async function recruitmentStats(c){
 if(!c||c.test)return null;
 const key={'meta.promoKey':String(c._id)+':RECRUITING'};
 const [owners,internal,pushAccepted]=await Promise.all([
   Business.distinct('owner',eligible),
   Notification.countDocuments(key),
   Notification.countDocuments({...key,'meta.pushState':'accepted'})
 ]);
 const publicStats=await Promise.all(['PUBLIC_UPCOMING','PUBLIC_LIVE'].map(async stage=>{
  const keys={'meta.promoKey':{$in:(stage==='PUBLIC_UPCOMING'?['RECRUITING',stage]:[stage]).map(s=>String(c._id)+':'+s)}};
  const [internal,pushAccepted]=await Promise.all([Notification.countDocuments(keys),Notification.countDocuments({...keys,'meta.pushState':'accepted'})]);
  return {stage,internal,pushAccepted,completed:!!c.notices.find(n=>n.stage===stage)?.done};
 }));
 return {eligible:owners.length,internal,pushAccepted,completed:!!c.notices.find(n=>n.stage==='RECRUITING')?.done,publicStats};
}
module.exports={dispatch,recruitmentStats};
