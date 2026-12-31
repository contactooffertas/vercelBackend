'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const P=require('../utils/courierPricing'),R=require('../utils/courierRules'),{roadRoute}=require('../utils/courierRouting');
const now=new Date('2026-12-31T15:00:00Z'), date='2026-11-01';
const obs=[{period:'2026-10-01',general:100,transport:100},{period:date,general:104,transport:110}];
const fixture=(n=36,ratio=1.1)=>Array.from({length:n},(_,i)=>({buyer:'customer'+i,courierOwner:'driver'+i%12,order:'order'+i,marketReference:3000,agreedAmount:3000*ratio}));
test('First valid official observation anchors current prices; no retroactive increases',()=>{
 const first=P.nextEconomy({},obs,now);assert.equal(first.period,date);assert.equal(first.economyFactor,1);assert.equal(first.economyStatus,'baseline');assert.equal(P.nextEconomy(first,obs,now).economyStatus,'current');
});
test('New month applies 70/30 weighting once; same month cannot compound',()=>{
 const first=P.nextEconomy({},obs.slice(0,1),now);const result=P.nextEconomy(first,obs,now);
 assert.equal(result.economyFactor,1.058);assert.equal(result.period,date);assert.equal(P.nextEconomy({...first,...result},obs,now).economyFactor,undefined);
});
test('Month gap or anomalous index retains previous rate; max +15% / −5% per publication',()=>{
 const first=P.nextEconomy({},obs.slice(0,1),now);
 assert.equal(P.nextEconomy(first,[{period:'2026-12-01',general:200,transport:200}],now).economyStatus,'missing-period');
 const up=P.nextEconomy(first,[{period:date,general:140,transport:140}],now);assert.equal(up.economyFactor,1.15);assert.equal(up.economyStatus,'limited');
 assert.equal(P.nextEconomy(first,[{period:date,general:70,transport:70}],now).economyFactor,.95);
 assert.equal(P.nextEconomy(first,[{period:date,general:900,transport:900}],now).economyStatus,'invalid-index');
});
test('Reject stale/invalid/missing official data and do not accept future observations',()=>{
 const a={data:[['2026-11-01',100],['2027-01-01',999],['invalid',4],['2026-10-01',null]]};
 const b={data:[['2026-11-01',120]]};assert.deepEqual(P.combinedRows(a,b,now),[{period:date,general:100,transport:120}]);
 assert.throws(()=>P.combinedRows({data:[]},b,now));assert.throws(()=>P.combinedRows({data:[['2026-01-01',100]]},{data:[['2026-01-01',120]]},now));
});
test('Official series adapter uses government URLs and validates intersections',async()=>{
 const seen=[];
 const rows=await P.fetchIndexes(now,async url=>{seen.push(String(url));return {ok:true,json:async()=>({data:[[date,100]]})};});
 assert.equal(seen.length,2);assert.ok(seen.every(s=>s.startsWith('https://apis.datos.gob.ar/series/api/series/')));assert.equal(rows[0].period,date);
 await assert.rejects(()=>P.fetchIndexes(now,async()=>({ok:false})));
});
test('Insufficient or repeated parties cannot change prices; outliers bounded',()=>{
 assert.equal(P.nextMarket({},fixture(15),now).marketStatus,'insufficient');
 const repeat=fixture().map(x=>({...x,buyer:'one',courierOwner:'one'}));assert.equal(P.marketSignal(repeat).target,null);
 assert.equal(P.marketSignal(fixture(36,9)).target,1.2);
});
test('Demand-independent historical benchmark converges rather than compounding',()=>{
 const rows=fixture(36,1.1);const first=P.nextMarket({},rows,now);assert.equal(first.marketFactor,1.05);
 const second=P.nextMarket(first,rows,now);assert.equal(second.marketFactor,1.1);
 assert.equal(P.nextMarket(second,rows,now).marketFactor,1.1);
 assert.equal(P.nextMarket({},fixture(36,.8),now).marketFactor,.95);
});
test('Economy and market factors separate; existing fee and negotiated prices not indexed',()=>{
 const s=P.snapshot({...R.defaults,autoPricing:false},{economyFactor:1.1,marketFactor:1.05});
 assert.equal(s.autoPricing,false);assert.equal(s.indexedRates.base,2420);assert.equal(s.effectiveRates.base,2541);
 const q=R.priceForRoute(.89,5,'small',s.indexedRates,2,4,1.05);
 assert.ok(q.amount>q.marketReference);assert.equal(q.breakdown.market>0,true);assert.equal(R.FEE,10000);
});
test('Optional road provider is disabled without dedicated key; valid route or fallback',async()=>{
 const a=[-60.65,-32.95],b=[-60.65,-32.94];
 assert.equal(await roadRoute(a,b,{key:'',fetcher:()=>{throw Error('must not call')}}),null);
 const result=await roadRoute(a,b,{key:'mock',fetcher:async(url,opts)=>{assert.equal(url,'https://routes.googleapis.com/directions/v2:computeRoutes');assert.equal(opts.headers['X-Goog-FieldMask'],'routes.distanceMeters,routes.duration');return {ok:true,json:async()=>({routes:[{distanceMeters:1600,duration:'240s'}]})};}});
 assert.deepEqual(result,{distanceKm:1.6,durationMinutes:4,method:'google-road'});
 assert.equal(await roadRoute(a,b,{key:'mock',fetcher:async()=>({ok:false})}),null);
 assert.equal(await roadRoute(a,b,{key:'mock',fetcher:async()=>({ok:true,json:async()=>({routes:[{distanceMeters:1,duration:'240s'}]})})}),null);
});
