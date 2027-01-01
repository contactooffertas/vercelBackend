'use strict';
const crypto=require('node:crypto');
const FEE=10000, TERMS='cadeteria-2026-12-v1', DAY=86400000, PRESENCE=3*60000, RADIUS=5, OFFER_MS=15*60000;
const defaults={base:2200,perKm:650,perMinute:40,small:0,medium:500};
const legacy={base:1500,perKm:500,small:0,medium:500,large:1000};
function pricingConfig(c){const old=c&&c.perMinute==null&&Object.keys(legacy).every(k=>c[k]===legacy[k]);return {...defaults,...(!old&&c?Object.fromEntries(Object.keys(defaults).filter(k=>Number.isFinite(c[k])).map(k=>[k,c[k]])):{}),enabled:c?.enabled===true,autoPricing:c?.autoPricing!==false};}
const parcelLimits={small:{kg:2,cm:[30,25,20]},medium:{kg:5,cm:[40,30,30]}};
function validateSize(size){if(!Object.hasOwn(parcelLimits,size))throw fail(400,'Solo paquetes pequeños o medianos de hasta 5 kg.');return parcelLimits[size];}
function validateParcel(size,confirmed){validateSize(size);if(confirmed!==true)throw fail(400,'Confirmá que el paquete cumple los límites de peso, dimensiones y seguridad.');}
const fail=(status,message)=>Object.assign(Error(message),{status});
function text(v,min,max){if(typeof v!=='string'||v.trim().length<min||v.trim().length>max)throw fail(400,'Completá los datos solicitados.');return v.trim();}
function point(v){if(!Array.isArray(v)||v.length!==2||v.some(x=>typeof x!=='number'||!Number.isFinite(x))||v[0]<-61.1||v[0]>-60.25||v[1]<-33.45||v[1]>-32.5)throw fail(400,'Seleccioná una ubicación en Rosario o su zona cercana.');return v;}
function km(a,b){point(a);point(b);const r=Math.PI/180,dy=(b[1]-a[1])*r,dx=(b[0]-a[0])*r,x=Math.sin(dy/2)**2+Math.cos(a[1]*r)*Math.cos(b[1]*r)*Math.sin(dx/2)**2;return 6371*2*Math.asin(Math.sqrt(Math.min(1,x)));}
function priceForRoute(distance,duration,size,rates=defaults,supply=0,demand=0,marketFactor=1){
 validateSize(size);
 if(!Number.isFinite(distance)||distance<0||distance>50||!Number.isFinite(duration)||duration<1)throw fail(400,'El recorrido supera el área de servicio.');
 // The demand factor is bounded; no increase when there is no measured supply.
 const multiplier=supply>0?Math.min(1.25,1+Math.max(0,demand/supply-1)*0.10):1;
 const base=rates.base,distanceCost=distance*rates.perKm,timeCost=duration*rates.perMinute,packageCost=rates[size];
 const subtotal=base+distanceCost+timeCost+packageCost;
 const market=Number.isFinite(marketFactor)?Math.max(.8,Math.min(1.2,marketFactor)):1;
 const adjusted=subtotal*market;
 const marketReference=Math.min(500000,Math.max(100,Math.round(subtotal*multiplier/10)*10));
 return {distanceKm:Math.round(distance*100)/100,durationMinutes:duration,amount:Math.min(500000,Math.max(100,Math.round(adjusted*multiplier/10)*10)),marketReference,currency:'ARS',size,multiplier:Math.round(multiplier*100)/100,breakdown:{base:Math.round(base),distance:Math.round(distanceCost),time:Math.round(timeCost),package:Math.round(packageCost),market:Math.round(adjusted-subtotal),demand:Math.round(adjusted*(multiplier-1))}};
}
function estimate(a,b,size,rates=defaults,supply=0,demand=0,marketFactor=1){
 // Road-distance approximation; never claim that this is a measured street route.
 const straight=km(a,b),distance=straight*1.2,duration=Math.max(3,Math.ceil(distance*5));
 return {...priceForRoute(distance,duration,size,rates,supply,demand,marketFactor),method:'estimated-route',straightLineKm:Math.round(straight*100)/100};
}
function amount(v){if(typeof v!=='number'||!Number.isSafeInteger(v)||v<100||v>500000)throw fail(400,'Ingresá un monto válido en pesos.');return v;}
// The initial offer is the server quote, fixed for the entire dispatch.
const OFFER_WINDOW=30000,MAX_OFFERS=8,QUOTE_MS=5*60000;
// The 30-second clock only controls expansion; candidates may accept until the job closes.
function activeOffer(now=new Date()){return jobOpen(now);}
const SAME_ZONE_METERS=50;
function rankCandidates(rows){
 const sorted=[...rows].sort((a,b)=>a.meters-b.meters||String(a._id).localeCompare(String(b._id))),out=[];
 // GPS imprecision: within 50 m of the nearest pickup-distance, prefer reputation.
 for(let i=0;i<sorted.length;){
  let end=i+1;while(end<sorted.length&&sorted[end].meters-sorted[i].meters<=SAME_ZONE_METERS)end++;
  out.push(...sorted.slice(i,end).sort((a,b)=>(b.rating||0)-(a.rating||0)||(b.reviewCount||0)-(a.reviewCount||0)||(b.completedTrips||0)-(a.completedTrips||0)||a.meters-b.meters||(+new Date(a.lastPreferredAt||0))-(+new Date(b.lastPreferredAt||0))||String(a._id).localeCompare(String(b._id))));
  i=end;
 }
 return out;
}
// Coarse localities only: never send a raw street or house number to a lock screen.
const LOCALITIES=['Rosario','Funes','Roldán','Pérez','Soldini','Villa Gobernador Gálvez','Granadero Baigorria','Capitán Bermúdez','Fray Luis Beltrán','San Lorenzo','Ricardone','Ibarlucea','Alvear','General Lagos','Arroyo Seco','Pueblo Esther','Piñero','Zavalla'];
function areaFromAddress(address){
 const normalize=s=>s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().trim();
 const parts=String(address||'').split(',').slice(1).map(part=>normalize(part).replace(/^s?\d{4}[a-z]{0,3}\s+/,''));
 return LOCALITIES.find(name=>parts.includes(normalize(name)))||'Zona de Rosario';
}
function offerDeadline(now=new Date(),expiresAt){return new Date(Math.min(+now+OFFER_WINDOW,+new Date(expiresAt)));}
function signQuote(uid,route,estimate,now=Date.now()){
 const payload=Buffer.from(JSON.stringify({uid:String(uid),route:fingerprint("quote-route-v1",route),estimate,expires:now+QUOTE_MS})).toString('base64url');
 return payload+'.'+fingerprint('quote-v1',payload);
}
function readQuote(token,uid,route,now=Date.now()){
 if(typeof token!=='string'||token.length>8000)throw fail(409,'Volvé a calcular el precio del envío.');
 const [payload,sig,...extra]=token.split('.');
 if(!payload||!sig||extra.length||!/^([a-f0-9]{64})$/.test(sig)||!crypto.timingSafeEqual(Buffer.from(sig,'hex'),Buffer.from(fingerprint('quote-v1',payload),'hex')))throw fail(409,'Volvé a calcular el precio del envío.');
 let data;try{data=JSON.parse(Buffer.from(payload,'base64url').toString());}catch{throw fail(409,'Volvé a calcular el precio del envío.');}
 if(data.uid!==String(uid)||data.route!==fingerprint("quote-route-v1",route)||!Number.isFinite(data.expires)||data.expires<=now||data.expires>now+QUOTE_MS)throw fail(409,'El precio venció o cambió el recorrido. Volvé a calcular.');
 amount(data.estimate.amount);return data.estimate;
}
function normalizeDni(v){const s=String(v??'').replace(/[.\s]/g,'');if(!/^\d{7,8}$/.test(s))throw fail(400,'Ingresá un DNI válido.');return s.replace(/^0+/,'');}
function normalizePlate(v){const s=String(v??'').toUpperCase().replace(/[\s-]/g,'');if(!/^(?:[A-Z]{3}\d{3}|[A-Z]{2}\d{3}[A-Z]{2}|[A-Z]\d{3}[A-Z]{3}|\d{3}[A-Z]{3})$/.test(s))throw fail(400,'Ingresá una patente válida.');return s;}
function secret(){const s=process.env.COURIER_IDENTITY_SECRET||process.env.LODGING_EVIDENCE_SECRET||process.env.JWT_SECRET;if(!s||s.length<20)throw fail(503,'Verificación temporalmente no disponible.');return Buffer.from(crypto.hkdfSync('sha256',s,'rm-courier','identity-v1',32));}
function fingerprint(kind,v){return crypto.createHmac('sha256',secret()).update(kind+':'+v).digest('hex');}
function seal(value,scope){const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',secret(),iv);c.setAAD(Buffer.from(scope));return {data:Buffer.concat([c.update(value),c.final()]),iv,tag:c.getAuthTag()};}
// Lean Mongoose documents can contain BSON Binary rather than Node Buffers.
function binary(value){
 if(Buffer.isBuffer(value))return value;
 if(value instanceof Uint8Array)return Buffer.from(value);
 if(value?._bsontype==='Binary'&&typeof value.value==='function'){const bytes=value.value(true);if(Buffer.isBuffer(bytes)||bytes instanceof Uint8Array)return Buffer.from(bytes);}
 throw Error('Formato de evidencia inválido.');
}
function unseal(value,scope){const c=crypto.createDecipheriv('aes-256-gcm',secret(),binary(value.iv));c.setAAD(Buffer.from(scope));c.setAuthTag(binary(value.tag));return Buffer.concat([c.update(binary(value.data)),c.final()]);}
const LEVELS=[{name:'Inicial',min:0},{name:'Plata',min:100},{name:'Oro',min:300},{name:'Rubí',min:500},{name:'Zafiro',min:800},{name:'Diamante',min:1000}];
function reputation(trips=0){const completed=Math.max(0,Number.isSafeInteger(trips)?trips:0),index=LEVELS.findLastIndex(l=>l.min<=completed),level=LEVELS[index],next=LEVELS[index+1];return {completedTrips:completed,level:level.name,nextLevel:next?.name||null,nextAt:next?.min||null,progress:next?Math.floor(100*(completed-level.min)/(next.min-level.min)):100};}
const seriousPending={'report.status':'pending','report.severity':{$ne:'standard'}};

const proofKinds=vehicle=>['portrait','identity-front','identity-back','vehicle',...(vehicle==='motorcycle'?['license','registration','insurance']:[])];
function eligible(now=new Date()){return {status:'approved',approvedUntil:{$gt:now},paidUntil:{$gt:now},available:true,lastSeen:{$gt:new Date(+now-PRESENCE)},termsVersion:TERMS,shareIdentity:true};}
function paymentStatus(p,now=new Date()){const until=p?.paidUntil;return !until?'unpaid':+new Date(until)>+now?'current':'overdue';}
function availabilityState(p,enabled,now=new Date()){
 const payment=paymentStatus(p,now),identity=p.status==='approved',documents=!!p.approvedUntil&&+new Date(p.approvedUntil)>+now,consent=p.shareIdentity===true&&p.termsVersion===TERMS;
 const canActivate=enabled===true&&identity&&documents&&payment==='current'&&consent;
 const locationFresh=!!p.lastSeen&&+new Date(p.lastSeen)>+now-PRESENCE;
 return {enabled:enabled===true,identity,documents,consent,payment,canActivate,active:canActivate&&p.available===true&&locationFresh,registeredAvailable:p.available===true,paidUntil:p.paidUntil||null,approvedUntil:p.approvedUntil||null,status:p.status};
}
function rateUpdate(d){const update={};if(typeof d.autoPricing==='boolean')update.autoPricing=d.autoPricing;for(const key of Object.keys(defaults)){if(!Number.isSafeInteger(d[key])||d[key]<0||d[key]>50000)throw fail(400,'Tarifa inválida.');update[key]=d[key];}return update;}
const jobOpen=(now=new Date())=>({state:'open',expiresAt:{$gt:now}});
function canSeeAddress(job,uid){return String(job.requester)===String(uid)||(['assigned','picked_up','delivered'].includes(job.state)&&String(job.courierOwner)===String(uid));}
function cleanPostal(v){return text(v,5,200);}
function monthEnd(date,now=new Date()){const d=new Date(Math.max(+new Date(date||0),+now));return new Date(+d+30*DAY);}
module.exports={rankCandidates,areaFromAddress,SAME_ZONE_METERS,OFFER_WINDOW,MAX_OFFERS,QUOTE_MS,activeOffer,offerDeadline,signQuote,readQuote,paymentStatus,availabilityState,rateUpdate,reputation,LEVELS,seriousPending,FEE,TERMS,DAY,PRESENCE,RADIUS,OFFER_MS,defaults,pricingConfig,validateSize,validateParcel,parcelLimits,priceForRoute,fail,text,point,km,estimate,amount,normalizeDni,normalizePlate,fingerprint,seal,unseal,proofKinds,eligible,jobOpen,canSeeAddress,cleanPostal,monthEnd};
