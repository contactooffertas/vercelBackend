'use strict';
const DAY=86400000;
const TERMS_VERSION='2026-12-30';
const ACTIVE=['RECRUITING','COUNTDOWN_24H','LIVE'];
const editable=status=>['RECRUITING','COUNTDOWN_24H'].includes(status);
const error=(status,message)=>Object.assign(new Error(message),{status});
function referencePrice(p) {
  const amount=Number(p.price)*(1-Number(p.discount||0)/100);
  return Math.round(amount*100)/100;
}
function offer(p,discount,now=Date.now()) {
  if(p.paused||p.blocked||p.underReview||p.stock<=0||
     (p.flashOffer?.active && new Date(p.flashOffer.endAt).getTime()>now))
    throw error(409,'El producto debe estar publicado, disponible y sin oferta flash.');
  const history=(p.priceHistory||[]).filter(x=>+new Date(x.at)>=now-30*DAY&&Number.isFinite(x.amount)&&x.amount>0).map(x=>x.amount);
  const reference=Math.min(referencePrice(p),...history);
  if(!Number.isFinite(reference)||reference<=0||!Number.isInteger(discount)||discount<10||discount>90)
    throw error(400,'Ingresá un descuento entero entre 10% y 90% sobre el precio vigente.');
  return {reference,discount,promoPrice:Math.floor(reference*100*(100-discount)/100+1e-8)/100};
}
const hasAccepted=(c,owner,business)=>[...(c.participants||[]),...(c.entries||[])].some(e=>String(e.owner)===String(owner)&&String(e.business)===String(business));
function participantCount(c){return new Set([...(c.participants||[]),...(c.entries||[])].map(e=>String(e.business))).size;}
// Pausing suspends offers, not the published clock. Never extend a campaign automatically.
function resumeDates(c){c.pausedAt=undefined;}
function hasExpired(c,now=Date.now()){return ACTIVE.includes(c.status)&&now>=+new Date(c.ends_at);}
function validateStart({type,ends_at,min_products_trigger=10},now=Date.now()){
  if(!['CYBER','BLACK'].includes(type))throw error(400,'Elegí Cyber Monday o Black Friday.');
  if(!Number.isInteger(min_products_trigger)||min_products_trigger<1||min_products_trigger>100)throw error(400,'Ingresá un mínimo de 1 a 100 productos.');
  const end=+new Date(ends_at);
  if(!Number.isFinite(end)||end<=now+DAY)throw error(400,'La fecha de finalización debe ser posterior a las próximas 24 horas. Elegí al menos 2 días para permitir la convocatoria y el evento.');
  return end;
}
function nextState(c,now,count) {
  if(hasExpired(c,now))return 'ENDED';
  if(c.pausedAt)return c.status;
  const end=+new Date(c.ends_at);
  if(c.status==='RECRUITING'&&count>=c.min_products_trigger&&now+DAY<end) return 'COUNTDOWN_24H';
  if(c.status==='COUNTDOWN_24H'&&now>=+new Date(c.live_starts_at)) return 'LIVE';
  return c.status;
}
function publicStage(c){
  if(!c||c.test||c.pausedAt||c.status==='ENDED')return null;
  if(editable(c.status))return 'PUBLIC_UPCOMING';
  return c.status==='LIVE'?'PUBLIC_LIVE':null;
}
function noticeAllowed(c,stage,now=Date.now()){
  if(!c||c.test||c.pausedAt||+new Date(c.ends_at)<=now)return false;
  if(stage==='RECRUITING'||stage==='PUBLIC_UPCOMING')return editable(c.status)&&(!c.live_starts_at||+new Date(c.live_starts_at)>now);
  if(stage==='COUNTDOWN_24H')return c.status==='COUNTDOWN_24H'&&+new Date(c.live_starts_at)>now;
  return stage==='PUBLIC_LIVE'&&c.status==='LIVE';
}
module.exports={TERMS_VERSION,publicStage,noticeAllowed,DAY,ACTIVE,editable,error,referencePrice,offer,nextState,hasAccepted,participantCount,resumeDates,validateStart,hasExpired};

