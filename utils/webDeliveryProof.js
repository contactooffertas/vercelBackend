// The service worker can acknowledge an actually displayed push, even with
// no open browser tab. A proof is limited to its message, recipient and endpoint.
const {createHmac,timingSafeEqual}=require('node:crypto');
const ID=/^[a-f0-9]{24}$/i;
const TTL=48*60*60*1000;
function valid(p){
  return p && typeof p.endpoint==='string' && p.endpoint.length<=2048 && p.endpoint.startsWith('https://') &&
    [p.recipient,p.messageId].every(x=>typeof x==='string'&&ID.test(x)) &&
    typeof p.expiresAt==='string'&&/^\d{13}$/.test(p.expiresAt);
}
function sign(p,secret){return createHmac('sha256',secret).update(JSON.stringify(['rm-web-delivery-v1',p.endpoint,p.recipient,p.messageId,p.expiresAt])).digest('hex');}
function issue(endpoint,recipient,messageId,secret=process.env.JWT_SECRET,now=Date.now()){
  const p={endpoint,recipient:String(recipient),messageId:String(messageId),expiresAt:String(now+TTL)};
  return secret&&valid(p)?{...p,proof:sign(p,secret)}:null;
}
function verify(p,secret=process.env.JWT_SECRET,now=Date.now()){
  return Boolean(secret&&valid(p)&&typeof p.proof==='string'&&/^[a-f0-9]{64}$/.test(p.proof)&&
    Number(p.expiresAt)>=now&&Number(p.expiresAt)<=now+TTL+60000&&timingSafeEqual(Buffer.from(p.proof,'hex'),Buffer.from(sign(p,secret),'hex')));
}
module.exports={issue,verify};
