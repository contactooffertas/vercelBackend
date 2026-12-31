'use strict';
const crypto=require('node:crypto');
const FEE=10000, TERMS='cadeteria-2026-12-v1', DAY=86400000, PRESENCE=3*60000, RADIUS=5, OFFER_MS=15*60000;
const defaults={base:1500,perKm:500,small:0,medium:500,large:1000};
const fail=(status,message)=>Object.assign(Error(message),{status});
function text(v,min,max){if(typeof v!=='string'||v.trim().length<min||v.trim().length>max)throw fail(400,'Completá los datos solicitados.');return v.trim();}
function point(v){if(!Array.isArray(v)||v.length!==2||v.some(x=>typeof x!=='number'||!Number.isFinite(x))||v[0]<-61.1||v[0]>-60.25||v[1]<-33.45||v[1]>-32.5)throw fail(400,'Seleccioná una ubicación en Rosario o su zona cercana.');return v;}
function km(a,b){point(a);point(b);const r=Math.PI/180,dy=(b[1]-a[1])*r,dx=(b[0]-a[0])*r,x=Math.sin(dy/2)**2+Math.cos(a[1]*r)*Math.cos(b[1]*r)*Math.sin(dx/2)**2;return 6371*2*Math.asin(Math.sqrt(Math.min(1,x)));}
function estimate(a,b,size,rates=defaults){if(!['small','medium','large'].includes(size))throw fail(400,'Elegí el tamaño del paquete.');const distance=km(a,b);if(distance>50)throw fail(400,'El recorrido supera el área de servicio.');return {distanceKm:Math.round(distance*10)/10,amount:Math.max(100,Math.ceil((rates.base+distance*rates.perKm+rates[size])/100)*100),currency:'ARS',method:'straight-line',size};}
function amount(v){if(typeof v!=='number'||!Number.isSafeInteger(v)||v<100||v>500000)throw fail(400,'Ingresá un monto válido en pesos.');return v;}
function normalizeDni(v){const s=String(v??'').replace(/[.\s]/g,'');if(!/^\d{7,8}$/.test(s))throw fail(400,'Ingresá un DNI válido.');return s.replace(/^0+/,'');}
function normalizePlate(v){const s=String(v??'').toUpperCase().replace(/[\s-]/g,'');if(!/^(?:[A-Z]{3}\d{3}|[A-Z]{2}\d{3}[A-Z]{2}|[A-Z]\d{3}[A-Z]{3}|\d{3}[A-Z]{3})$/.test(s))throw fail(400,'Ingresá una patente válida.');return s;}
function secret(){const s=process.env.COURIER_IDENTITY_SECRET||process.env.LODGING_EVIDENCE_SECRET||process.env.JWT_SECRET;if(!s||s.length<20)throw fail(503,'Verificación temporalmente no disponible.');return Buffer.from(crypto.hkdfSync('sha256',s,'rm-courier','identity-v1',32));}
function fingerprint(kind,v){return crypto.createHmac('sha256',secret()).update(kind+':'+v).digest('hex');}
function seal(value,scope){const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',secret(),iv);c.setAAD(Buffer.from(scope));return {data:Buffer.concat([c.update(value),c.final()]),iv,tag:c.getAuthTag()};}
function unseal(value,scope){const c=crypto.createDecipheriv('aes-256-gcm',secret(),value.iv);c.setAAD(Buffer.from(scope));c.setAuthTag(value.tag);return Buffer.concat([c.update(value.data),c.final()]);}
const proofKinds=vehicle=>['portrait','identity-front','identity-back','vehicle',...(vehicle==='motorcycle'?['license','registration','insurance']:[])];
function eligible(now=new Date()){return {status:'approved',approvedUntil:{$gt:now},paidUntil:{$gt:now},available:true,lastSeen:{$gt:new Date(+now-PRESENCE)},termsVersion:TERMS,shareIdentity:true};}
const jobOpen=(now=new Date())=>({state:'open',expiresAt:{$gt:now}});
function canSeeAddress(job,uid){return String(job.requester)===String(uid)||(['assigned','picked_up','delivered'].includes(job.state)&&String(job.courierOwner)===String(uid));}
function cleanPostal(v){return text(v,5,200);}
function monthEnd(date,now=new Date()){const d=new Date(Math.max(+new Date(date||0),+now));return new Date(+d+30*DAY);}
module.exports={FEE,TERMS,DAY,PRESENCE,RADIUS,OFFER_MS,defaults,fail,text,point,km,estimate,amount,normalizeDni,normalizePlate,fingerprint,seal,unseal,proofKinds,eligible,jobOpen,canSeeAddress,cleanPostal,monthEnd};
