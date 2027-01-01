const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DAY,offer,nextState,editable}=require('../utils/promoRules');
const now=1000000000;
const c={status:'RECRUITING',min_products_trigger:10,ends_at:new Date(now+3*DAY)};
test('countdown starts once at ten and only if end allows 24h',()=>{
 assert.equal(nextState(c,now,9),'RECRUITING');
 assert.equal(nextState(c,now,10),'COUNTDOWN_24H');
 assert.equal(nextState({...c,ends_at:new Date(now+DAY)},now,10),'RECRUITING');
});
test('live and expiry use server time',()=>{
 const count={...c,status:'COUNTDOWN_24H',live_starts_at:new Date(now+DAY)};
 assert.equal(nextState(count,now+DAY-1,9),'COUNTDOWN_24H');
 assert.equal(nextState(count,now+DAY,9),'LIVE');
 assert.equal(nextState({...count,status:'LIVE'},now+3*DAY,9),'ENDED');
 assert.equal(editable('LIVE'),false);
});
test('discount uses current actual price, not claimed original',()=>{
 assert.deepEqual(offer({price:1000,discount:20,originalPrice:9000,stock:5},10,now),{reference:800,discount:10,promoPrice:720});
 assert.throws(()=>offer({price:100,stock:1},9),/10%/);
 for(const p of [{paused:true},{blocked:true},{stock:0},{flashOffer:{active:true,endAt:new Date(now+DAY)}}])assert.throws(()=>offer({price:100,stock:1,...p},10,now));
});

test('a price increase observed in prior 30 days cannot inflate the promotional reference',()=>{
 assert.equal(offer({price:1000,stock:5,priceHistory:[{amount:500,at:new Date(now-1000)}]},10,now).reference,500);
});

const {hasAccepted,participantCount,resumeDates}=require('../utils/promoRules');
test('only an accepted business and its owner can join; legacy entries remain valid',()=>{
 const c={participants:[{business:'b',owner:'u'}],entries:[{business:'b',owner:'u'},{business:'legacy',owner:'other'}]};
 assert.equal(hasAccepted(c,'u','b'),true);
 assert.equal(hasAccepted(c,'different','b'),false);
 assert.equal(hasAccepted(c,'u','other-business'),false);
 assert.equal(hasAccepted(c,'other','legacy'),true);
 assert.equal(participantCount(c),2);
});
test('pause suspends offers but cannot extend the scheduled start or closing time',()=>{
 const campaign={...c,status:'COUNTDOWN_24H',pausedAt:new Date(now),live_starts_at:new Date(now+DAY),countdown_started_at:new Date(now)};
 assert.equal(nextState(campaign,now+2*DAY,10),'COUNTDOWN_24H');
 assert.equal(nextState(campaign,now+3*DAY,10),'ENDED');
 resumeDates(campaign,now+2*DAY);
 assert.equal(+campaign.live_starts_at,now+DAY);
 assert.equal(+campaign.ends_at,now+3*DAY);
 assert.equal(campaign.pausedAt,undefined);
 assert.equal(nextState(campaign,now+2*DAY,10),'LIVE');
});
test('final expiry wins over all other transitions, even while paused, and ENDED is terminal',()=>{
 for(const status of ['RECRUITING','COUNTDOWN_24H','LIVE']){
   for(const pausedAt of [undefined,new Date(now)]){
     const campaign={...c,status,pausedAt,live_starts_at:new Date(now+DAY)};
     assert.equal(nextState(campaign,now+3*DAY,99),'ENDED');
     assert.equal(nextState({...campaign,status:'ENDED'},now+10*DAY,99),'ENDED');
   }
 }
});
test('public read finalizes expired paused campaigns without relying on cron',async()=>{
 const {readPublicCampaign}=require('../utils/promoRead');
 const expired={...c,status:'LIVE',pausedAt:new Date(now),entries:[],notices:[]};
 let refreshes=0;
 const result=await readPublicCampaign(async()=>expired,async()=>{refreshes++;return {...expired,status:'ENDED'}},()=>now+3*DAY);
 assert.equal(refreshes,1);assert.equal(result.status,'ENDED');
});

test('campaign creation returns precise errors for invalid dates and thresholds',()=>{
 const {validateStart}=require('../utils/promoRules');
 assert.equal(validateStart({type:'CYBER',ends_at:new Date(now+3*DAY),min_products_trigger:10},now),now+3*DAY);
 for(const ends_at of ['',new Date(now+DAY),new Date(now-1)])assert.throws(()=>validateStart({type:'CYBER',ends_at},now),/24 horas/);
 assert.throws(()=>validateStart({type:'CYBER',ends_at:new Date(now+3*DAY),min_products_trigger:0},now),/1 a 100/);
 assert.throws(()=>validateStart({type:'OTHER',ends_at:new Date(now+3*DAY)},now),/Cyber Monday/);
});

test('public notices are private-test safe, accurate, and stage-specific',()=>{
 const {publicStage,noticeAllowed}=require('../utils/promoRules');
 const recruiting={...c,test:false};
 assert.equal(publicStage(recruiting),'PUBLIC_UPCOMING');
 assert.equal(noticeAllowed(recruiting,'PUBLIC_UPCOMING',now),true);
 assert.equal(noticeAllowed(recruiting,'PUBLIC_LIVE',now),false);
 const countdown={...recruiting,status:'COUNTDOWN_24H',live_starts_at:new Date(now+DAY)};
 assert.equal(publicStage(countdown),'PUBLIC_UPCOMING');
 assert.equal(noticeAllowed(countdown,'PUBLIC_UPCOMING',now+DAY),false);
 const live={...countdown,status:'LIVE'};
 assert.equal(publicStage(live),'PUBLIC_LIVE');
 assert.equal(noticeAllowed(live,'PUBLIC_LIVE',now+DAY),true);
 assert.equal(noticeAllowed(live,'PUBLIC_UPCOMING',now+DAY),false);
 for(const campaign of [{...live,test:true},{...live,pausedAt:new Date(now)},{...live,status:'ENDED'}]){
   assert.equal(publicStage(campaign),null);
   assert.equal(noticeAllowed(campaign,'PUBLIC_LIVE',now+DAY),false);
 }
 assert.equal(noticeAllowed(live,'PUBLIC_LIVE',now+3*DAY),false);
});
test('merchant chooses voluntary real discount and cannot use less than 10%',()=>{
 const product={price:1000,stock:2};
 for(const d of [undefined,0,9,9.99,91]) assert.throws(()=>offer(product,d,now),/10%/);
 assert.equal(offer(product,10,now).promoPrice,900);
 assert.equal(offer(product,25,now).promoPrice,750);
});

