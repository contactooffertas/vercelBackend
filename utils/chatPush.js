// Private messages have independent delivery settings from advertising.
// VAPID configuration is shared with routes/pushRoute (initialized at startup).
const webpush = require('web-push');
const PushSub = require('../models/pushsuscriptionmodel');
const FcmDevice = require('../models/fcmDeviceModel');
const {randomBytes} = require('node:crypto');
const {collection:chatWebDevices}=require('./chatBrowserRegistration');

function messagingClient() {
  const {cert,getApps,initializeApp} = require('firebase-admin/app');
  const {getMessaging} = require('firebase-admin/messaging');
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!raw) throw new Error('Firebase no configurado');
  const credentials = JSON.parse(raw);
  if (typeof credentials.private_key === "string") credentials.private_key = credentials.private_key.replace(/\\n/g, '\n');
  return getMessaging(getApps()[0] || initializeApp({credential:cert(credentials),projectId:credentials.project_id || 'rosariomarket-fdd7d'}));
}
const clip=(text,n)=>Array.from(String(text||'')).slice(0,n).join('');
async function notifyChatUsers(userIds,data) {
  const ids=[...new Set(userIds.map(String).filter(Boolean))];
  const query={user:{$in:ids}};
  const title=clip(data.title||'Rosario Market',90);
  const body=clip(data.body||'Tenés un mensaje nuevo',280);
  const badgeCount=Math.max(1,Number(data.badgeCount)||1);
  const tag=String(data.messageId||data.tag);
  const type=data.type==='group_message'?'group_message':'chat_message';
  const base={title,body,url:String(data.url),conversationId:String(data.conversationId),messageId:String(data.messageId),type,tag,badgeCount:String(badgeCount),icon:'',image:''};
  const web=async()=>{
    const dedicated=await chatWebDevices().find(query).toArray();
    const legacy=await PushSub.find(query).lean();
    // Preserve registrations from older website versions, but never send twice
    // to an endpoint that now belongs to the dedicated chat registration.
    const legacyEndpoints=legacy.map(d=>d.subscription?.endpoint).filter(Boolean);
    const migrated=legacyEndpoints.length?await chatWebDevices().find({_id:{$in:legacyEndpoints}},{projection:{_id:1}}).toArray():[];
    const owned=new Set(migrated.map(x=>x._id));
    const subs=[...dedicated.map(doc=>({doc,dedicated:true})),...legacy.filter(doc=>!owned.has(doc.subscription?.endpoint)).map(doc=>({doc,dedicated:false}))];
    const payload=JSON.stringify({...base,badgeCount,icon:'https://www.rosariomarket.com.ar/assets/offerton-192.png',badge:'https://www.rosariomarket.com.ar/assets/offerton-192.png',renotify:true,vibrate:[180,80,180]});
    const results=await Promise.allSettled(subs.map(async ({doc,dedicated})=>{
      try { await webpush.sendNotification(doc.subscription,payload,{TTL:86400,urgency:"high"});return true; }
      catch(err){if([404,410].includes(err.statusCode)){
        if(dedicated)await chatWebDevices().deleteOne({_id:doc._id,user:doc.user});
        else await PushSub.deleteOne({_id:doc._id,user:doc.user,"subscription.endpoint":doc.subscription.endpoint});
      }return false;}
    }));
    return results.filter(r=>r.status==='fulfilled'&&r.value).length;
  };
  const android=async()=>{
    const devices=await FcmDevice.find({...query,active:true}).lean();
    if(!devices.length)return 0;
    const messaging=messagingClient();
    const results=await Promise.allSettled(devices.map(async device=>{
      const interactive=device.inlineReply===true && device.pushReceipt===true;
      const receipt=interactive&&device.pushReceipt?randomBytes(16).toString('hex'):'';
      const packetData={...base,recipient:String(device.user),...(receipt?{receipt}:{})};
      const notification={title:'Rosario Market',body:'Tenés un mensaje nuevo. Tocá para abrir la conversación.'};
      const notificationStyle={channelId:'rm_notifications_v398',icon:'ic_rm_notification',sound:'default',visibility:'private',notificationCount:badgeCount,tag:receipt||tag,defaultVibrateTimings:true};
      const sendFallback=()=>messaging.send({token:device.token,notification,data:{...packetData,body:'Tenés un mensaje nuevo.',backup:'1'},android:{priority:'high',ttl:86400000,notification:notificationStyle}});
      try{
        // Compatible with installed versions: data wakes native service and enables
        // inline reply. With no receipt, Google Play Services posts the fallback.
        if(!interactive) {await sendFallback();return true;}
        try {
          await messaging.send({token:device.token,data:packetData,android:{priority:'high',ttl:receipt?10000:86400000}});
        } catch(err) {
          if(['messaging/registration-token-not-registered','messaging/invalid-registration-token'].includes(err.code))throw err;
          await sendFallback();return true;
        }
        if(receipt){
          await new Promise(resolve=>setTimeout(resolve,5500));
          const missing=await FcmDevice.exists({_id:device._id,token:device.token,user:device.user,active:true,pushReceipt:true,receipts:{$ne:receipt}});
          if(missing)await sendFallback();
        }
        // Acceptance by FCM is not delivery. Only the recipient can confirm.
        return true;
      }catch(err){
        console.error('[chat push android]',err.code||err.message);
        if(['messaging/registration-token-not-registered','messaging/invalid-registration-token'].includes(err.code))await FcmDevice.deleteOne({_id:device._id});
        return false;
      }
    }));
    return results.filter(r=>r.status==='fulfilled'&&r.value).length;
  };
  const [w,a]=await Promise.allSettled([web(),android()]);
  if(w.status==='rejected')console.error('[chat web push]',w.reason?.message);
  if(a.status==='rejected')console.error('[chat android push]',a.reason?.message);
  const webDelivered=w.status==='fulfilled'?w.value:0,fcmDelivered=a.status==='fulfilled'?a.value:0;
  return {webDelivered,fcmDelivered,totalDelivered:webDelivered+fcmDelivered};
}
module.exports={notifyChatUsers};
