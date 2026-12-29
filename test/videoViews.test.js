const test=require('node:test');
const assert=require('node:assert/strict');
const {viewerKey,recordView}=require('../utils/videoViews');
const clip={_id:'1'.repeat(24),owner:'2'.repeat(24),shop:'s'};
test('excluye al creador e identifica por cuenta o visita, por video',()=>{
  const uid='3'.repeat(24), guest='4'.repeat(32);
  assert.equal(viewerKey(clip,clip.owner,guest),null);
  assert.equal(viewerKey(clip,null,'invalido'),null);
  assert.equal(viewerKey(clip,uid,guest),viewerKey(clip,uid,null));
  assert.notEqual(viewerKey(clip,uid,guest),viewerKey(clip,null,guest));
  assert.notEqual(viewerKey(clip,null,guest),viewerKey({...clip,_id:'b'},null,guest));
});
test('deduplica solicitudes simultáneas, permite volver después de 30 minutos y respeta la pausa',async()=>{
  let expires=0,views=0,live=true;
  const locks={async updateOne(q,u){
    if(expires>+q.expires.$lte)throw Object.assign(Error(),{code:11000});
    expires=+u.$set.expires;
  },async deleteOne(){expires=0}};
  const Clip={async updateOne(q,u,opts){
    assert.equal(q.status,'live');assert.equal(q.shop,clip.shop);assert.equal(opts.timestamps,false);
    if(live)views+=u.$inc.views;
    return {modifiedCount:live?1:0};
  }};
  const play=t=>recordView(Clip,locks,clip,'key',new Date(t));
  await Promise.all([play(1),play(1),play(2)]);
  assert.equal(views,1);
  assert.equal(await play(1800001),true);
  live=false;assert.equal(await play(3600001),false);assert.equal(views,2);
  live=true;assert.equal(await play(3600002),true);
});
