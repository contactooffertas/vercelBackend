// Chat-only Web Push subscriptions are stored separately from commercial alerts.
// _id is the endpoint, unique even if a browser changes signed-in account.
const collection=()=>require('mongoose').connection.db.collection('chat_web_subscriptions');
const allowedHost = host => host === 'fcm.googleapis.com' || host === 'updates.push.services.mozilla.com' ||
  host === 'web.push.apple.com' || host.endsWith('.push.apple.com') || host.endsWith('.notify.windows.com') ||
  host === 'push.services.mozilla.com';
function validSubscription(value){
  if(typeof value?.endpoint!=='string' || value.endpoint.length>2048)return false;
  let url;
  try {url=new URL(value.endpoint);}catch{return false;}
  if(url.protocol!=='https:' || url.username || url.password || url.port || url.hash || !allowedHost(url.hostname))return false;
  const key=value.keys?.p256dh,auth=value.keys?.auth;
  return typeof key==='string' && /^[A-Za-z0-9_-]{80,100}$/.test(key) &&
    typeof auth==='string' && /^[A-Za-z0-9_-]{20,30}$/.test(auth);
}
async function register(req,res){
  const user=String(req.user?._id||req.user?.id||'');
  const subscription=req.body?.subscription;
  if(!user)return res.sendStatus(401);
  if(!validSubscription(subscription))return res.status(400).json({error:'Suscripción de navegador inválida'});
  try {
    const value={endpoint:subscription.endpoint,expirationTime:null,keys:{p256dh:subscription.keys.p256dh,auth:subscription.keys.auth}};
    await collection().updateOne({_id:value.endpoint},{$set:{user,subscription:value,updatedAt:new Date()}},{upsert:true});
    // A shared browser must not continue receiving the former account's offers.
    await require('../models/pushsuscriptionmodel').deleteMany({'subscription.endpoint':value.endpoint,user:{$ne:user}});
    return res.json({ok:true});
  }catch(err){console.error('[chat browser registration]',err.code||err.name);return res.sendStatus(503);}
}
async function unregister(req,res){
  const user=String(req.user?._id||req.user?.id||'');
  const endpoint=req.body?.endpoint;
  if(!user)return res.sendStatus(401);
  if(typeof endpoint!=='string'||endpoint.length>2048)return res.sendStatus(400);
  try {await collection().deleteOne({_id:endpoint,user});return res.sendStatus(204);}
  catch(err){return res.sendStatus(503);}
}
module.exports={collection,validSubscription,register,unregister};
