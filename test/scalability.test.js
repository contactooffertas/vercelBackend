'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {sharedRead,publicMetadataHeaders}=require('../utils/sharedPublicRead');
const {needsRefresh,readPublicCampaign,requiresPromoCheck}=require('../utils/promoRead');
const {BATCH_SIZE,batchUnread,unreadPipeline}=require('../utils/chatUnreadBatch');
const {DAY}=require('../utils/promoRules');
test('1,000 concurrent public reads share one loader, refresh after TTL',async()=>{
  let now=0,reads=0;
  const cache=sharedRead(async()=>++reads,{ttlMs:15,clock:()=>now});
  const result=await Promise.all(Array.from({length:1000},()=>cache.get()));
  assert.ok(result.every(v=>v===1));
  now=14;assert.equal(await cache.get(),1);
  now=15;assert.equal(await cache.get(),2);
  assert.equal(reads,2);
});
test('errors are not cached, invalidation cannot publish a stale response',async()=>{
  let reads=0,finish;
  const cache=sharedRead(()=>{reads++;if(reads===1)return Promise.reject(Error('db'));
    if(reads===2)return new Promise(resolve=>{finish=resolve;});return 'fresh';});
  await assert.rejects(cache.get(),/db/);
  const old=cache.get();await Promise.resolve();
  cache.invalidate();assert.equal(await cache.get(),'fresh');
  finish('stale');assert.equal(await old,'stale');
  assert.equal(await cache.get(),'fresh');
});
test('CDN cache limited to anonymous metadata without query variants',()=>{
  let header;const res={set:(k,v)=>{assert.equal(k,'Cache-Control');header=v;}};
  publicMetadataHeaders({headers:{},query:{}},res);assert.match(header,/s-maxage=30/);
  for(const req of [{headers:{authorization:'Bearer mock'}},{headers:{cookie:'session=mock'}},{headers:{},query:{userId:'mock'}}]){
    publicMetadataHeaders(req,res);assert.equal(header,'private, no-store');
  }
});
const now=Date.parse('2026-12-31T00:00:00Z');
const campaign={status:'COUNTDOWN_24H',test:false,entries:[{}],min_products_trigger:10,notices:[{stage:'PUBLIC_UPCOMING'}],live_starts_at:new Date(now+DAY),ends_at:new Date(now+3*DAY)};
test('campaigns avoid transactions only while state and notice remain current',async()=>{
  let refreshes=0;
  const refresh=async()=>{refreshes++;return 'transaction';};
  assert.equal(await readPublicCampaign(async()=>null,refresh,()=>now),null);
  assert.equal(await readPublicCampaign(async()=>campaign,refresh,()=>now),campaign);
  assert.equal(await readPublicCampaign(async()=>({...campaign,pausedAt:new Date(now)}),refresh,()=>now+4*DAY).then(c=>c.status),'COUNTDOWN_24H');
  assert.equal(refreshes,0);
  for(const [c,at] of [[campaign,now+DAY],[{...campaign,status:'LIVE',notices:[{stage:'PUBLIC_LIVE'}]},now+3*DAY],[{...campaign,notices:[]},now],[{...campaign,status:'RECRUITING',entries:Array(10).fill({})},now]]){
    assert.equal(await readPublicCampaign(async()=>c,refresh,()=>at),'transaction');
  }
  assert.equal(refreshes,4);
  assert.equal(needsRefresh({...campaign,status:'LIVE',notices:[{stage:'PUBLIC_LIVE'}]},now+DAY),false);
});
test('only explicit metadata GET/HEAD skips the campaign price guard',()=>{
  for(const path of ['/api/search/categories','/api/business/contact-admin','/api/business/verified-identities','/api/products/public-stats','/api/products/featured-businesses']){
    assert.equal(requiresPromoCheck('GET',path+'/?x=1'),false);
    assert.equal(requiresPromoCheck('HEAD',path),false);
    assert.equal(requiresPromoCheck('POST',path),true);
  }
  for(const path of ['/api/products','/api/products/random','/api/products/featured','/api/products/my-products','/api/cart','/api/orders','/api/search','/api/business/abc','/api/search/categories/extra']){
    assert.equal(requiresPromoCheck('GET',path),true);
  }
});
test('unread query keeps per-conversation cutoff, deletion, sender, expiry and read filters',()=>{
 const at=new Date(now-1000),clock=new Date(now);
 const conv=[{_id:'a',cutoff:at},{_id:'b'}];
 const query=unreadPipeline(conv,'me',c=>c.cutoff,clock);
 assert.deepEqual(query,[{$match:{$and:[{$or:[{conversation:'a',createdAt:{$gt:at}},{conversation:'b'}]},{$or:[{expiresAt:null},{expiresAt:{$gt:clock}}]}],readBy:{$nin:['me']},sender:{$ne:'me'},deletedBy:{$nin:['me']}}},{$group:{_id:'$conversation',count:{$sum:1}}}]);
});
test('private inbox queries grow by batch, not by conversation, preserving zero counts',async()=>{
 for(const n of [0,100,500,1000]){
   const conv=Array.from({length:n},(_,i)=>({_id:String(i)}));
   let calls=0,active=0,maxActive=0;
   const model={aggregate:async(pipeline)=>{
     calls++;active++;maxActive=Math.max(maxActive,active);
     const scopes=pipeline[0].$match.$and[0].$or;
     assert.ok(scopes.length<=BATCH_SIZE);
     assert.equal(pipeline[0].$match.sender.$ne,'me');
     await Promise.resolve();active--;
     return scopes.filter(s=>Number(s.conversation)%2===0).map(s=>({_id:s.conversation,count:3}));
   }};
   const counts=await batchUnread(model,conv,'me',()=>null);
   assert.equal(calls,Math.ceil(n/BATCH_SIZE));assert.ok(maxActive<=1);
   for(const c of conv)assert.equal(counts.get(c._id)??0,Number(c._id)%2===0?3:0);
 }
});

test('public catalog bounds rotating requests and escapes name search while preserving affiliate limit',()=>{
 const {catalogLimit,MAX_ROTATING_LIMIT,literalProductSearch,PUBLIC_PRODUCT_SELECT}=require('../utils/catalogBudget');
 assert.equal(catalogLimit('1000',100),1000);
 assert.equal(catalogLimit('100000000',100),1000);
 assert.equal(catalogLimit('100000000',40,MAX_ROTATING_LIMIT),100);
 assert.equal(catalogLimit('-15',20,MAX_ROTATING_LIMIT),20);
 assert.equal(catalogLimit('NaN',40),40);
 const text='(a+)+[.*]';
 assert.equal(new RegExp(literalProductSearch(text)).test(text),true);
 assert.equal(new RegExp(literalProductSearch(text)).test('aaaaaaaaaa'),false);
 assert.equal(literalProductSearch('a'.repeat(500)).length,120);
 assert.match(PUBLIC_PRODUCT_SELECT,/-priceHistory/);
});

test('category seed uses a single distinct read, only inserts missing defaults, retries errors',async()=>{
 const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
 const source=fs.readFileSync(path.join(__dirname,'../utils/searchService.js'),'utf8');
 let reads=0,writes=[];
 const module={exports:{}};
 const model={
  distinct:async(field,filter)=>{
    assert.equal(field,'slug');reads++;
    if(reads===1)throw Error('db offline');
    return filter.slug.$in.filter(s=>s!=='mascotas');
  },
  updateOne:async(filter,update,options)=>{writes.push({filter,update,options});}
 };
 const stubRequire=id=>id==='../models/categoryModel'?model:
    id==='./sharedPublicRead'?require('../utils/sharedPublicRead'):{};
 vm.runInNewContext(source,{module,require:stubRequire});
 await assert.rejects(module.exports.ensureCategories(),/db offline/);
 await Promise.all(Array.from({length:1000},()=>module.exports.ensureCategories()));
 assert.equal(reads,2);assert.equal(writes.length,1);
 assert.equal(writes[0].filter.slug,'mascotas');assert.equal(writes[0].options.upsert,true);
 assert.ok(writes[0].update.$setOnInsert);assert.equal(writes[0].update.$set,undefined);
});
