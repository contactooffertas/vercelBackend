const test=require('node:test');
const assert=require('node:assert/strict');
const {validateVisuals,editCampaignFields}=require('../utils/promoAdminRules');
const now=Date.parse('2027-01-01T00:00:00Z'),day=86400000;
const base={type:'CYBER',status:'RECRUITING',ends_at:new Date(now+3*day),min_products_trigger:10};
test('different initial mascots for each campaign, shared clock',()=>{
 assert.deepEqual(validateVisuals(undefined,'BLACK'),{normal:'capi-black',urgent:'capi-reloj',window:'both'});
 assert.equal(validateVisuals(undefined,'CYBER').normal,'capi-cyber');
});
test('only known different assets and hour windows allowed',()=>{
 const good={normal:'capi-celebra',urgent:'capi-reloj',window:'end'};
 assert.deepEqual(validateVisuals(good,'CYBER'),good);
 for(const bad of [{...good,normal:'https://example.com/x'},{...good,urgent:good.normal},{...good,window:'minute'},null])assert.throws(()=>validateVisuals(bad,'BLACK'));
});
test('valid changes to end, minimum, and visuals during recruiting',()=>{
 const patch=editCampaignFields(base,{ends_at:new Date(now+4*day),min_products_trigger:2,visuals:{normal:'capi-celebra',urgent:'capi-black',window:'start'}},now);
 assert.equal(+patch.ends_at,now+4*day);assert.equal(patch.min_products_trigger,2);assert.equal(patch.visuals.window,'start');
});
test('type, completed history, paused dates and minimum after recruitment immutable',()=>{
 assert.throws(()=>editCampaignFields(base,{type:'BLACK'},now));
 assert.throws(()=>editCampaignFields({...base,status:'ENDED'},{min_products_trigger:1},now));
 assert.throws(()=>editCampaignFields({...base,pausedAt:new Date(now)},{ends_at:new Date(now+4*day)},now));
 assert.throws(()=>editCampaignFields({...base,status:'LIVE'},{min_products_trigger:1},now));
 assert.throws(()=>editCampaignFields(base,{ends_at:new Date(now+day)},now));
 assert.throws(()=>editCampaignFields({...base,status:'COUNTDOWN_24H',live_starts_at:new Date(now+day)},{ends_at:new Date(now+day)},now));
});

test('closing time cannot be edited after expiry, including while paused',()=>{
 for(const pausedAt of [undefined,new Date(now)])assert.throws(()=>editCampaignFields({...base,status:'LIVE',pausedAt,ends_at:new Date(now)}, {ends_at:new Date(now+day)},now),/finalizada/);
});
