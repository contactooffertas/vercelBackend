'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
process.env.COURIER_IDENTITY_SECRET='test-key-not-used-in-production-1234567890';
const r=require('../utils/courierRules');
const ros=[-60.65,-32.95],near=[-60.65,-32.94];
test('Haversine, size surcharge, rounded nonbinding ARS estimate',()=>{assert.ok(r.km(ros,near)>1&&r.km(ros,near)<1.12);const small=r.estimate(ros,near,'small'),medium=r.estimate(ros,near,'medium');assert.equal(small.currency,'ARS');assert.equal(small.method,'estimated-route');assert.equal(medium.amount-small.amount,500);assert.equal(small.amount%10,0);assert.ok(small.distanceKm>r.km(ros,near));});
test('Calibration, demand cap and legacy config',()=>{assert.equal(r.priceForRoute(.89,5,'small').amount,2980);assert.equal(r.priceForRoute(.89,5,'small',r.defaults,10,0).multiplier,1);assert.equal(r.priceForRoute(.89,5,'small',r.defaults,1,99).multiplier,1.25);assert.equal(r.priceForRoute(.89,5,'small',r.defaults,0,99).multiplier,1);assert.equal(r.pricingConfig({base:1500,perKm:500,small:0,medium:500,large:1000,enabled:true}).base,2200);assert.equal(r.pricingConfig({base:3333}).base,3333);assert.throws(()=>r.validateParcel('large',true));assert.throws(()=>r.validateParcel('small',false));assert.doesNotThrow(()=>r.validateParcel('medium',true));});
test('Reject invalid coordinates, cross-region, invalid package and amount',()=>{for(const x of [[0,0],[-60.65,NaN],[-60.65,'-32.95'],[-60.65],[-70,-32]])assert.throws(()=>r.point(x));assert.throws(()=>r.estimate(ros,near,'wrong'));for(const value of [NaN,0,-1,100.5,500001,'1000'])assert.throws(()=>r.amount(value));assert.equal(r.amount(2100),2100)});
test('Document normalization identifies duplicate DNI and plates',()=>{assert.equal(r.normalizeDni('12.345.678'),'12345678');assert.equal(r.fingerprint('dni',r.normalizeDni('12.345.678')),r.fingerprint('dni','12345678'));assert.notEqual(r.fingerprint('dni','12345678'),r.fingerprint('plate','12345678'));assert.equal(r.normalizePlate('a 123 bcd'),'A123BCD');assert.throws(()=>r.normalizeDni('abc'));assert.throws(()=>r.normalizePlate('xx'))});
test('Scoped encrypted proof/identity cannot decrypt in another record or with a changed tag',()=>{const v=r.seal(Buffer.from('12345678'),'courier1:identity');assert.notEqual(v.data.toString(),'12345678');assert.equal(r.unseal(v,'courier1:identity').toString(),'12345678');assert.throws(()=>r.unseal(v,'courier2:identity'));assert.throws(()=>r.unseal({...v,tag:Buffer.alloc(16)},'courier1:identity'))});
test('Availability requires positive review, fee, consent and recent location',()=>{const now=new Date('2026-12-31T12:00:00Z'),f=r.eligible(now);assert.equal(f.status,'approved');assert.equal(f.shareIdentity,true);assert.equal(f.termsVersion,r.TERMS);assert.equal(+f.paidUntil.$gt,+now);assert.equal(+f.approvedUntil.$gt,+now);assert.equal(+f.lastSeen.$gt,+now-180000);assert.equal(f.available,true)});
test('Monthly fee and renewal preserve paid time',()=>{const now=new Date('2026-12-31T12:00:00Z');assert.equal(r.FEE,10000);assert.equal(+r.monthEnd(null,now),+now+30*r.DAY);assert.equal(+r.monthEnd(new Date(+now+5*r.DAY),now),+now+35*r.DAY)});
test('Precise address not disclosed to unassigned couriers',()=>{const j={requester:'customer',courierOwner:'driver',state:'open'};assert.ok(r.canSeeAddress(j,'customer'));assert.equal(r.canSeeAddress(j,'driver'),false);assert.equal(r.canSeeAddress({...j,state:'assigned'},'other'),false);assert.equal(r.canSeeAddress({...j,state:'assigned'},'driver'),true)});
test('Required evidence by transport',()=>{assert.equal(r.proofKinds('bicycle').length,4);assert.equal(r.proofKinds('motorcycle').length,7);assert.ok(r.proofKinds('motorcycle').includes('insurance'));assert.ok(!r.proofKinds('bicycle').includes('license'))});
test('Assignment contract uses database transactions and unique active locks',()=>{const routes=fs.readFileSync(path.join(__dirname,'../routes/courierRoute.js'),'utf8'),models=fs.readFileSync(path.join(__dirname,'../models/courierModels.js'),'utf8');assert.match(routes,/session\.withTransaction/);assert.match(routes,/\$set:\{state:'assigned',courier:p\._id,courierOwner:p\.owner,activeCourier:p\._id/);assert.match(routes,/Job\.findOneAndUpdate\(\{_id:j\._id,\.\.\.R\.activeOffer\(\)/);assert.match(models,/job\.index\(\{activeOrder:1\},\{unique:true,sparse:true\}\)/);assert.match(models,/job\.index\(\{activeCourier:1\},\{unique:true,sparse:true\}\)/);assert.match(models,/dniHash:\{type:String,required:true,unique:true,select:false\}/);});
test('Reputation levels use exact confirmed trip thresholds',()=>{
 for(const [n,level] of [[0,'Inicial'],[99,'Inicial'],[100,'Plata'],[299,'Plata'],[300,'Oro'],[499,'Oro'],[500,'Rubí'],[799,'Rubí'],[800,'Zafiro'],[999,'Zafiro'],[1000,'Diamante'],[10000,'Diamante']])assert.equal(r.reputation(n).level,level);
 assert.equal(r.reputation(100).nextAt,300);assert.equal(r.reputation(1000).nextAt,null);assert.equal(r.reputation(1000).progress,100);
});
test('Identity stored as BSON Binary decrypts without failing entire admin panel',()=>{
 const data=r.seal(Buffer.from('privado'),'unique');
 const bson=Object.fromEntries(Object.entries(data).map(([key,value])=>[key,{_bsontype:'Binary',value:()=>new Uint8Array(value)}]));
 assert.equal(r.unseal(bson,'unique').toString(),'privado');
 assert.throws(()=>r.unseal(bson,'other'));
});
test('Serious pending reports include legacy reports without explicit severity',()=>assert.deepEqual(r.seriousPending,{'report.status':'pending','report.severity':{$ne:'standard'}}));
test('Lifecycle guards the persistent fingerprint and admin list does not decrypt private documents',()=>{
 const routes=fs.readFileSync(path.join(__dirname,'../routes/courierRoute.js'),'utf8'),lifecycle=fs.readFileSync(path.join(__dirname,'../utils/courierLifecycle.js'),'utf8');
 assert.match(routes,/account\.role==='admin'/);assert.match(routes,/router\.get\('\/admin\/pricing'/);assert.match(routes,/registrationNotice\(p\)/);assert.match(routes,/available:true,availabilityToken:d\.token/);
 assert.match(lifecycle,/reasons\.activeTrip/);assert.match(lifecycle,/!adminId&&reasons\.seriousReport/);assert.match(lifecycle,/status:'removed'/);assert.match(lifecycle,/identity:1,phone:1/);assert.doesNotMatch(lifecycle,/dniHash:1|plateHash:1/);
});

test('Availability distinguishes missing fee, overdue fee, document expiry and global switch',()=>{
 const now=new Date('2026-12-31T12:00:00Z'),future=new Date(+now+1000),past=new Date(+now-1000),p={status:'approved',shareIdentity:true,termsVersion:r.TERMS,paidUntil:future,approvedUntil:future,lastSeen:now,available:true};
 assert.equal(r.paymentStatus({},now),'unpaid');assert.equal(r.paymentStatus({paidUntil:past},now),'overdue');assert.equal(r.paymentStatus(p,now),'current');
 assert.equal(r.availabilityState(p,true,now).active,true);
 assert.equal(r.availabilityState(p,false,now).canActivate,false);
 for(const change of [{paidUntil:past},{approvedUntil:past},{shareIdentity:false},{status:'pending'}])assert.equal(r.availabilityState({...p,...change},true,now).canActivate,false);
 assert.equal(r.availabilityState({...p,lastSeen:new Date(+now-r.PRESENCE)},true,now).active,false);
});
test('Saving rates never changes the independent availability switch',()=>{
 assert.equal(Object.hasOwn(r.rateUpdate({...r.defaults,enabled:false,autoPricing:true}),'enabled'),false);
 assert.throws(()=>r.rateUpdate({enabled:true}));
});

test('The 30-second priority never expires an otherwise live invitation',()=>{
 const now=new Date('2026-12-31T12:00:00Z');assert.equal(r.OFFER_WINDOW,30000);
 assert.equal(+r.offerDeadline(now,new Date(+now+60000)),+now+30000);
 assert.equal(+r.offerDeadline(now,new Date(+now+5000)),+now+5000);
 assert.deepEqual(r.activeOffer(now),{state:'open',expiresAt:{$gt:now}});
});
test('Signed quote locks price, user, route, package and expiry',()=>{
 const now=Date.now(),q={amount:3000,marketReference:2800,distanceKm:1.2},key=JSON.stringify([[-60.65,-32.95],[-60.64,-32.94],'small']);
 const token=r.signQuote('alice',key,q,now);
 assert.deepEqual(r.readQuote(token,'alice',key,now+1000),q);
 assert.throws(()=>r.readQuote(token,'bob',key,now));
 assert.throws(()=>r.readQuote(token,'alice',key+'different',now));
 assert.throws(()=>r.readQuote(token,'alice',key,now+r.QUOTE_MS));
 const [payload,sig]=token.split('.');const decoded=JSON.parse(Buffer.from(payload,'base64url'));decoded.estimate.amount=100;
 assert.throws(()=>r.readQuote(Buffer.from(JSON.stringify(decoded)).toString('base64url')+'.'+sig,'alice',key,now));
});
test('Standalone requests and priority then timed groups cannot double-assign or negotiate',()=>{
 const routes=fs.readFileSync(path.join(__dirname,'../routes/courierRoute.js'),'utf8'),models=fs.readFileSync(path.join(__dirname,'../models/courierModels.js'),'utf8');
 for(const fragment of ['job.index({activeRequester:1},{unique:true,sparse:true})','offerUntil:Date'])assert.ok(models.includes(fragment));
 for(const fragment of ['candidates:initial.map(x=>x._id)','candidates:all','const all=[...previous,...next.map(x=>x._id)]','R.readQuote(d.quoteToken,uid,routeKey(route,size))','d.amount!==estimate.amount','Solo se puede aceptar o rechazar',"state:'delivery_reported'"])assert.ok(routes.includes(fragment),fragment);
 assert.ok(routes.includes("state:'picked_up'"));assert.ok(routes.includes("DeliveryProof.create"));
});

test('Handoff and proof enforce assigned courier, no normal cancellation after pickup',()=>{
 const routes=fs.readFileSync(path.join(__dirname,'../routes/courierRoute.js'),'utf8');
 assert.ok(routes.includes("requester:uid,state:{$in:['open','assigned']}"));
 assert.ok(routes.includes("courierOwner:uid,state:'picked_up'"));
 assert.ok(routes.includes("requester:uid,state:'delivery_reported'"));
 assert.ok(routes.includes("R.seal(photo,String(jid)+':delivery')"));
 assert.ok(routes.includes("DeliveryProof.findOne({job:jid,expiresAt:{$gt:new Date()}})"));
});

test('Dispatch prefers nearby couriers and validates pickup proximity again on acceptance',()=>{
 const routes=fs.readFileSync(path.join(__dirname,'../routes/courierRoute.js'),'utf8');
 assert.ok(routes.includes('nearby(coords,uid,excludeOwners,excludeIds,2,true)'));
 assert.ok(routes.includes('R.km(p.position.coordinates,j.pickupPoint.coordinates)>(j.offerRadius||R.RADIUS)'));
});

test('Only a live invited, verified courier receives private pickup details before assignment',()=>{
 const routes=fs.readFileSync(path.join(__dirname,'../routes/courierRoute.js'),'utf8');
 assert.ok(routes.includes("(j.candidates||[]).some(x=>same(x,p._id))"));
 assert.ok(routes.includes("value.pickupDistanceKm=distance"));
 assert.ok(routes.includes("R.canSeeAddress(j,uid)&&j.destination&&j.pickup"));
});

test('Closest pickup wins, and a better rating wins within GPS tolerance',()=>{
 const rows=[{_id:'far',meters:800,rating:5},{_id:'near',meters:100,rating:4.2},{_id:'tie',meters:123,rating:4.9},{_id:'next',meters:151,rating:5}];
 assert.deepEqual(r.rankCandidates(rows).map(p=>p._id),['tie','near','next','far']);
 const tied=[{_id:'a',meters:100,rating:5,reviewCount:2,lastPreferredAt:new Date(1000)},{_id:'b',meters:100,rating:5,reviewCount:2,lastPreferredAt:new Date(0)}];
 assert.equal(r.rankCandidates(tied)[0]._id,'b');
});
test('Addresses yield coarse locality without repeating street information',()=>{
 assert.equal(r.areaFromAddress('Suipacha 1950, S2000 Rosario, Santa Fe, Argentina'),'Rosario');
 assert.equal(r.areaFromAddress('San Martín 740, Villa Gobernador Gálvez, Santa Fe'),'Villa Gobernador Gálvez');
 assert.equal(r.areaFromAddress('Calle secreta 9000'),'Zona de Rosario');
});
test('History removal is per participant and restricted to closed trips',()=>{
 const routes=fs.readFileSync(path.join(__dirname,'../routes/courierRoute.js'),'utf8');
 assert.ok(routes.includes("state:{$in:['cancelled','delivered']},$or:[{requester:uid},{buyer:uid},{seller:uid},{courierOwner:uid}]"));
 assert.ok(routes.includes('$addToSet:{hiddenFor:uid}'));
 assert.ok(routes.includes('hiddenFor:{$ne:uid}'));
 assert.ok(routes.includes('R.validateParcel(size,d.packageConfirmed)'));
});
