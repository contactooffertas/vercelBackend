'use strict';
// Rosario Market's own, non-binding reference price. No competitor pricing.
const crypto=require('node:crypto');
const R=require('./courierRules');
const DAY=86400000, WEEK=7*DAY;
const SERIES={general:'148.3_INIVELNAL_DICI_M_26',transport:'146.3_ITRANSPANA_DICI_M_23'};
const SOURCE='INDEC · IPC nacional / Transporte región pampeana (Datos Argentina)';
const clamp=(v,min,max)=>Math.max(min,Math.min(max,v));
const round=(v)=>Math.round(v*1e6)/1e6;
const factor=(v,fallback=1)=>Number.isFinite(v)&&v>0?v:fallback;
const dateNumber=v=>{const d=new Date(v);return Number.isFinite(+d)?+d:0;};
const monthAfter=p=>{const d=new Date(p+'T00:00:00Z');d.setUTCMonth(d.getUTCMonth()+1);return d.toISOString().slice(0,10);};
function monthlyRows(payload,now=new Date()){
 if(!Array.isArray(payload?.data))throw Error('Invalid official series');
 const rows=new Map(), thisMonth=now.toISOString().slice(0,7)+'-01';
 for(const row of payload.data){
  if(!Array.isArray(row)||row.length!==2||typeof row[0]!=='string'||!/^\d{4}-(0[1-9]|1[0-2])-01$/.test(row[0])||row[0]>=thisMonth||typeof row[1]!=='number'||!Number.isFinite(row[1])||row[1]<=0)continue;
  if(rows.has(row[0])&&rows.get(row[0])!==row[1])throw Error('Conflicting official series');
  rows.set(row[0],row[1]);
 }
 if(!rows.size)throw Error('No valid official observations');
 return rows;
}
function combinedRows(general,transport,now=new Date()){
 const a=monthlyRows(general,now),b=monthlyRows(transport,now);
 const rows=[...a.entries()].filter(([period])=>b.has(period)).map(([period,general])=>({period,general,transport:b.get(period)})).sort((x,y)=>x.period.localeCompare(y.period));
 if(!rows.length||+now-dateNumber(rows.at(-1).period)>100*DAY)throw Error('Official observations are stale');
 return rows;
}
async function fetchIndexes(now=new Date(),fetcher=fetch){
 const start=new Date(now);start.setUTCMonth(start.getUTCMonth()-24);start.setUTCDate(1);
 const get=async id=>{
  const url=new URL('https://apis.datos.gob.ar/series/api/series/');
  url.searchParams.set('ids',id);url.searchParams.set('start_date',start.toISOString().slice(0,10));url.searchParams.set('limit','36');
  const response=await fetcher(url,{signal:AbortSignal.timeout(5000),headers:{Accept:'application/json'}});
  if(!response.ok)throw Error('Official series unavailable');
  return response.json();
 };
 const [a,b]=await Promise.all([get(SERIES.general),get(SERIES.transport)]);
 return combinedRows(a,b,now);
}
// Establish the current index as a baseline; never apply pre-installation inflation.
// Apply at most one new publication per daily run. Repeated observations are idempotent.
function nextEconomy(state,rows,now=new Date()){
 const latest=rows.at(-1);if(!latest)throw Error('Empty official series');
 const old=factor(state.economyFactor);
 if(!state.period)return {economyFactor:old,period:latest.period,generalIndex:latest.general,transportIndex:latest.transport,economyStatus:'baseline',event:{at:now,kind:'baseline',period:latest.period,before:old,after:old}};
 if(latest.period<=state.period)return {economyStatus:'current'};
 const next=rows.find(x=>x.period===monthAfter(state.period));
 if(!next||!Number.isFinite(state.generalIndex)||state.generalIndex<=0||!Number.isFinite(state.transportIndex)||state.transportIndex<=0)return {economyStatus:'missing-period'};
 const change=.7*(next.general/state.generalIndex)+.3*(next.transport/state.transportIndex);
 if(!Number.isFinite(change)||change<.5||change>2)return {economyStatus:'invalid-index'};
 // Bound each monthly movement; no automatic catch-up of the discarded excess.
 const applied=clamp(change,.95,1.15),after=round(old*applied);
 return {economyFactor:after,period:next.period,generalIndex:next.general,transportIndex:next.transport,economyStatus:applied===change?'current':'limited',event:{at:now,kind:'economy',period:next.period,before:old,after,observed:round(change-1),applied:round(applied-1)}};
}
function marketSignal(rows){
 const ratios=[],pairs=new Set(),orders=new Set(),buyers=new Map(),couriers=new Map();
 for(const row of rows){
  const buyer=String(row.buyer||''),courier=String(row.courierOwner||''),order=String(row.order||'');
  if(!buyer||!courier||!order||buyer===courier||!Number.isFinite(row.marketReference)||row.marketReference<100||!Number.isFinite(row.agreedAmount)||row.agreedAmount<100||row.agreedAmount>500000)continue;
  const pair=buyer+':'+courier;
  if(pairs.has(pair)||orders.has(order)||(buyers.get(buyer)||0)>=2||(couriers.get(courier)||0)>=5)continue;
  pairs.add(pair);orders.add(order);buyers.set(buyer,(buyers.get(buyer)||0)+1);couriers.set(courier,(couriers.get(courier)||0)+1);
  ratios.push(clamp(row.agreedAmount/row.marketReference,.75,1.25));
 }
 ratios.sort((a,b)=>a-b);const n=ratios.length;
 if(n<30||buyers.size<15||couriers.size<6)return {samples:n,buyers:buyers.size,couriers:couriers.size,target:null};
 const median=n%2?ratios[(n-1)/2]:(ratios[n/2-1]+ratios[n/2])/2;
 return {samples:n,buyers:buyers.size,couriers:couriers.size,target:clamp(median,.8,1.2)};
}
function nextMarket(state,rows,now=new Date()){
 const signal=marketSignal(rows),old=clamp(factor(state.marketFactor),.8,1.2);
 const base={marketSamples:signal.samples,marketBuyers:signal.buyers,marketCouriers:signal.couriers,lastMarketCheckAt:now};
 if(signal.target===null)return {...base,marketStatus:'insufficient'};
 // Converge toward the observed target, not compound a ratio of prior adjusted prices.
 const after=round(clamp(signal.target,Math.max(.8,old*.95),Math.min(1.2,old*1.05)));
 return {...base,marketStatus:'current',marketFactor:after,...(after!==old?{event:{at:now,kind:'market',before:old,after,target:round(signal.target),samples:signal.samples}}:{})};
}
function snapshot(config,state={}){
 const economyFactor=factor(state.economyFactor),marketFactor=clamp(factor(state.marketFactor),.8,1.2);
 const indexedRates=Object.fromEntries(Object.keys(R.defaults).map(k=>[k,round(config[k]*economyFactor)]));
 const effectiveRates=Object.fromEntries(Object.keys(indexedRates).map(k=>[k,Math.round(indexedRates[k]*marketFactor)]));
 return {indexedRates,effectiveRates,autoPricing:config.autoPricing!==false,pricing:{economyFactor,marketFactor,period:state.period||null,source:SOURCE,economyStatus:state.economyStatus||'pending',marketStatus:state.marketStatus||'pending',marketSamples:state.marketSamples||0,marketBuyers:state.marketBuyers||0,marketCouriers:state.marketCouriers||0,lastCheckedAt:state.lastCheckedAt||null,lastMarketCheckAt:state.lastMarketCheckAt||null,history:(state.history||[]).slice(-24).reverse(),routeConfigured:!!process.env.COURIER_GOOGLE_ROUTES_KEY}};
}
function mergeStep(update,events,step){const {event,...rest}=step;Object.assign(update,rest);if(event)events.push(event);}
async function refreshPricing({now=new Date(),fetcher=fetch}={}){
 const {Config,PriceState,Job}=require('../models/courierModels');
 const c=await Config.findById('main').select('autoPricing').lean();
 if(c?.autoPricing===false)return {status:'paused'};
 const existing=await PriceState.findById('main').select('nextCheckAt leaseUntil').lean();
 if(existing&&(dateNumber(existing.nextCheckAt)>+now||dateNumber(existing.leaseUntil)>+now))return {status:'not-due'};
 if(!existing)await PriceState.updateOne({_id:'main'},{$setOnInsert:{economyFactor:1,marketFactor:1}},{upsert:true}).catch(e=>{if(e.code!==11000)throw e;});
 const lease=crypto.randomUUID();
 const s=await PriceState.findOneAndUpdate({_id:'main',$and:[{$or:[{nextCheckAt:{$exists:false}},{nextCheckAt:{$lte:now}}]},{$or:[{leaseUntil:{$exists:false}},{leaseUntil:{$lte:now}}]}]},{$set:{lease,leaseUntil:new Date(+now+120000)}},{new:true}).lean();
 if(!s)return {status:'not-due'};
 const update={lastCheckedAt:now,nextCheckAt:new Date(+now+DAY)},events=[];
 try{mergeStep(update,events,nextEconomy(s,await fetchIndexes(now,fetcher),now));}
 catch{update.economyStatus='unavailable';update.nextCheckAt=new Date(+now+6*3600000);}
 if(!s.lastMarketCheckAt||+now-dateNumber(s.lastMarketCheckAt)>=WEEK){
  try{
   const rows=await Job.find({state:'delivered',deliveredAt:{$gte:new Date(+now-30*DAY),$lte:now},quoteVersion:2,marketReference:{$gte:100},agreedAmount:{$gte:100,$lte:500000},'report.createdAt':{$exists:false}}).select('buyer courierOwner order marketReference agreedAmount').sort({deliveredAt:-1}).limit(400).maxTimeMS(4000).lean();
   mergeStep(update,events,nextMarket(s,rows,now));
  }catch{update.marketStatus='unavailable';}
 }
 // Do not commit changes if the admin paused self-regulation while fetching.
 const current=await Config.findById('main').select('autoPricing').lean();
 if(current?.autoPricing===false){await PriceState.updateOne({_id:'main',lease},{$unset:{lease:1,leaseUntil:1}});return {status:'paused'};}
 const result=await PriceState.updateOne({_id:'main',lease},{$set:update,$unset:{lease:1,leaseUntil:1},...(events.length?{$push:{history:{$each:events,$slice:-48}}}:{})});
 return {status:result.matchedCount?'updated':'lease-lost',economy:update.economyStatus,market:update.marketStatus};
}
function kickPricing(){
 const work=refreshPricing().catch(()=>{console.warn('[courier-pricing] refresh unavailable');return null;});
 try{require('@vercel/functions').waitUntil(work);}catch{/* request process remains alive locally */}
 return work;
}
module.exports={SERIES,SOURCE,monthlyRows,combinedRows,fetchIndexes,nextEconomy,marketSignal,nextMarket,snapshot,refreshPricing,kickPricing};
