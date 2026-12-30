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
test('pause freezes countdown and expiry, resume extends dates by time paused',()=>{
 const campaign={...c,status:'COUNTDOWN_24H',pausedAt:new Date(now),live_starts_at:new Date(now+DAY),countdown_started_at:new Date(now)};
 assert.equal(nextState(campaign,now+4*DAY,10),'COUNTDOWN_24H');
 resumeDates(campaign,now+2*DAY);
 assert.equal(+campaign.live_starts_at,now+3*DAY);
 assert.equal(+campaign.ends_at,now+5*DAY);
 assert.equal(campaign.pausedAt,undefined);
 assert.equal(nextState(campaign,now+3*DAY,10),'LIVE');
});

test('campaign creation returns precise errors for invalid dates and thresholds',()=>{
 const {validateStart}=require('../utils/promoRules');
 assert.equal(validateStart({type:'CYBER',ends_at:new Date(now+3*DAY),min_products_trigger:10},now),now+3*DAY);
 for(const ends_at of ['',new Date(now+DAY),new Date(now-1)])assert.throws(()=>validateStart({type:'CYBER',ends_at},now),/24 horas/);
 assert.throws(()=>validateStart({type:'CYBER',ends_at:new Date(now+3*DAY),min_products_trigger:0},now),/1 a 100/);
 assert.throws(()=>validateStart({type:'OTHER',ends_at:new Date(now+3*DAY)},now),/Cyber Monday/);
});
