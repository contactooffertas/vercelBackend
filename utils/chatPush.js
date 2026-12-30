// Private messages have independent delivery settings from advertising.
// VAPID configuration is shared with routes/pushRoute (initialized at startup).
const webpush = require('web-push');
const PushSub = require('../models/pushsuscriptionmodel');
const FcmDevice = require('../models/fcmDeviceModel');
const {collection:chatWebDevices}=require('./chatBrowserRegistration');
const {issue:issueDeliveryProof}=require('./chatDeliveryProof');
const {issue:issueWebProof}=require('./webDeliveryProof');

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
async function sendPushNotification(recipientUserId,base) {
    const ids=[...new Set((Array.isArray(recipientUserId)?recipientUserId:[recipientUserId]).map(String).filter(Boolean))];
    if (!ids.length) return 0;
    const query={user:{$in:ids}};
    const badgeCount=Number(base.badgeCount)||0;
    const isMessage=base.type!=='reaction';
    const options={TTL:86400,urgency:'high'};
    // Preserve the existing shared VAPID pair unless a complete server pair is configured.
    const publicKey=process.env.VAPID_PUBLIC_KEY||process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
    const privateKey=process.env.VAPID_PRIVATE_KEY;
    if(publicKey&&privateKey) options.vapidDetails={subject:process.env.VAPID_SUBJECT||'https://www.rosariomarket.com.ar',publicKey,privateKey};
    const dedicated=await chatWebDevices().find(query).toArray();
    const legacy=await PushSub.find(query).lean();
    // Preserve registrations from older website versions, but never send twice
    // to an endpoint that now belongs to the dedicated chat registration.
    const legacyEndpoints=legacy.map(d=>d.subscription?.endpoint).filter(Boolean);
    const migrated=legacyEndpoints.length?await chatWebDevices().find({_id:{$in:legacyEndpoints}},{projection:{_id:1}}).toArray():[];
    const owned=new Set(migrated.map(x=>x._id));
    const subs=[...dedicated.map(doc=>({doc,dedicated:true})),...legacy.filter(doc=>!owned.has(doc.subscription?.endpoint)).map(doc=>({doc,dedicated:false}))];
    const payload={...base,badgeCount,icon:'https://www.rosariomarket.com.ar/assets/offerton-192.png',badge:'https://www.rosariomarket.com.ar/assets/offerton-192.png',renotify:false,vibrate:[180,80,180]};
    const results=await Promise.allSettled(subs.map(async ({doc,dedicated})=>{
      try {
        const endpoint=doc.subscription?.endpoint;
        const packet={...payload,recipient:String(doc.user),...(isMessage?{webDelivery:issueWebProof(endpoint,doc.user,base.messageId)}:{subscriptionEndpoint:endpoint})};
        await webpush.sendNotification(doc.subscription,JSON.stringify(packet),options);return true;
      }
      catch(err){if([404,410].includes(err.statusCode)){
        if(dedicated)await chatWebDevices().deleteOne({_id:doc._id,user:doc.user,...(doc.updatedAt?{updatedAt:doc.updatedAt}:{})});
        else await PushSub.deleteOne({_id:doc._id,user:doc.user,"subscription.endpoint":doc.subscription.endpoint});
      }return false;}
    }));
    return results.filter(r=>r.status==='fulfilled'&&r.value).length;
}

async function notifyChatUsers(userIds,data) {
  const ids=[...new Set(userIds.map(String).filter(Boolean))];
  const query={user:{$in:ids}};
  const title=clip(data.title||'Rosario Market',90);
  const body=clip(data.body||'Tenés un mensaje nuevo',280);
  const badgeCount=Math.max(1,Number(data.badgeCount)||1);
  const type=data.type==='reaction'?'reaction':data.type==='group_message'?'group_message':'chat_message';
  const tag=String(type==='reaction'?data.tag:data.messageId||data.tag);
  const base={title,body,url:String(data.url),conversationId:String(data.conversationId),messageId:String(type==='reaction'?'':data.messageId),type,tag,badgeCount:String(badgeCount),icon:'',image:''};
  const android=async()=>{
    const devices=await FcmDevice.find({...query,active:true}).lean();
    if(!devices.length)return 0;
    const messaging=messagingClient();
    const results=await Promise.allSettled(devices.map(async device=>{
      const packetData={...base,recipient:String(device.user),...(type==='reaction'?{}:issueDeliveryProof(device._id,device.user,data.messageId))};
      // One non-collapsible, high-priority data message lets the native service
      // render the actual chat and acknowledge delivery without opening WebView.
      // The full day TTL permits delivery after connectivity is restored.
      // Inline reply and native delivery are separate capabilities. Current
      // Android builds deliberately register inlineReply=false but include a
      // device recovery grant and pushReceipt=true. A notification+data packet
      // bypasses their FirebaseMessagingService while backgrounded, so they
      // cannot acknowledge receipt until the activity opens. Deliver chat data
      // directly to that service instead, including when the process is absent.
      const nativeDelivery=device.inlineReply===true ||
        (device.pushReceipt===true && !!device.recoveryExpiresAt);
      const packet={token:device.token,data:packetData,android:{priority:'high',ttl:86400000}};
      // Keep legacy registrations and reactions on the system presentation path.
      // Never send both variants for a message (duplicate alerts).
      if(!nativeDelivery || type==='reaction'){
        packet.notification={title,body};
        packet.android.notification={channelId:'rm_notifications_v398',icon:'ic_rm_notification',sound:'default',visibility:'private',notificationCount:badgeCount,tag,defaultVibrateTimings:true};
      }
      try{
        await messaging.send(packet);
        // Only the recipient's delivery acknowledgement can set the second tick.
        return true;
      }catch(err){
        console.error('[chat push android]',err.code||err.message);
        if(['messaging/registration-token-not-registered','messaging/invalid-registration-token'].includes(err.code))await FcmDevice.deleteOne({_id:device._id});
        return false;
      }
    }));
    return results.filter(r=>r.status==='fulfilled'&&r.value).length;
  };
  const [w,a]=await Promise.allSettled([sendPushNotification(ids,base),android()]);
  if(w.status==='rejected')console.error('[chat web push]',w.reason?.message);
  if(a.status==='rejected')console.error('[chat android push]',a.reason?.message);
  const webDelivered=w.status==='fulfilled'?w.value:0,fcmDelivered=a.status==='fulfilled'?a.value:0;
  return {webDelivered,fcmDelivered,totalDelivered:webDelivered+fcmDelivered};
}
module.exports={notifyChatUsers,sendPushNotification};

