'use strict';
const DAY=86400000;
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
function nextState(c,now,count) {
  const end=+new Date(c.ends_at);
  if(ACTIVE.includes(c.status)&&now>=end) return 'ENDED';
  if(c.status==='RECRUITING'&&count>=c.min_products_trigger&&now+DAY<end) return 'COUNTDOWN_24H';
  if(c.status==='COUNTDOWN_24H'&&now>=+new Date(c.live_starts_at)) return 'LIVE';
  return c.status;
}
module.exports={DAY,ACTIVE,editable,error,referencePrice,offer,nextState};
