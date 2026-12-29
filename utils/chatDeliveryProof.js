// Scoped, short-lived proof embedded only in the FCM payload for one registered
// device. It cannot authenticate, read a chat, send a message, or mark it read.
const {createHmac,timingSafeEqual}=require('node:crypto');
const ID=/^[a-f0-9]{24}$/i;
const MAX_AGE=48*60*60*1000;
function canonical({deviceId,recipient,messageId,deliveryExpiresAt}){
  return JSON.stringify(['rm-chat-delivery-v1',deviceId,recipient,messageId,deliveryExpiresAt]);
}
const fieldsValid=p=>p&&[p.deviceId,p.recipient,p.messageId].every(x=>typeof x==='string'&&ID.test(x))&&typeof p.deliveryExpiresAt==='string'&&/^\d{13}$/.test(p.deliveryExpiresAt);
function sign(p,secret) {return createHmac('sha256',secret).update(canonical(p)).digest('hex');}
function issue(device,recipient,messageId,secret=process.env.JWT_SECRET,now=Date.now()){
  const p={deviceId:String(device||''),recipient:String(recipient||''),messageId:String(messageId||''),deliveryExpiresAt:String(now+MAX_AGE)};
  if(!secret||!fieldsValid(p))return {};
  return {...p,deliveryProof:sign(p,secret)};
}
function verify(p,secret=process.env.JWT_SECRET,now=Date.now()){
  if(!secret||!fieldsValid(p)||typeof p.deliveryProof!=='string'||!/^[a-f0-9]{64}$/.test(p.deliveryProof))return false;
  const expiry=Number(p.deliveryExpiresAt);
  if(expiry<now||expiry>now+MAX_AGE+60000)return false;
  return timingSafeEqual(Buffer.from(p.deliveryProof,'hex'),Buffer.from(sign(p,secret),'hex'));
}
module.exports={issue,verify};
