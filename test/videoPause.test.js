const test=require('node:test');
const assert=require('node:assert/strict');
const {ownsClip,changeVideoPause}=require('../utils/videoPause');
function setup(){
  const shop={_id:'shop',owner:'creator'};
  const clip={_id:'vid',shop:'shop',owner:'creator',status:'live',asset:'original',likes:['one'],saved:['two']};
  const Clip={updateOne:async(query,change)=>{
    if(query._id!==clip._id || query.shop!==clip.shop || query.owner!==clip.owner || !query.status.$in.includes(clip.status))return {matchedCount:0};
    Object.assign(clip,change.$set);
    return {matchedCount:1};
  }};
  return {shop,clip,change:(paused,uid='creator',paid=true)=>changeVideoPause(Clip,clip,shop,uid,paused,paid)};
}
test('pausar y reactivar es idempotente y conserva el archivo y las interacciones',async()=>{
  const {clip,change}=setup();
  const original=JSON.stringify(clip);
  for(const paused of [true,true,false,false]){
    assert.deepEqual(await change(paused),{status:200,paused});
    assert.equal(clip.status,paused?'paused':'live');
  }
  assert.equal(JSON.stringify(clip),original);
});
test('solo el creador que conserva la tienda controla y previsualiza el video',async()=>{
  const {clip,shop,change}=setup();
  assert.ok(ownsClip(clip,shop,'creator'));
  assert.equal(ownsClip(clip,shop,undefined),false);
  assert.equal((await change(true,'other')).status,404);
  shop.owner='other';
  assert.equal((await change(true)).status,404);
  assert.equal((await change(false,'other')).status,404);
  assert.equal(clip.status,'live');
});
test('la pausa no permite saltar una revisión, restaurar eliminados ni publicar sin Plus',async()=>{
  const {clip,change}=setup();
  assert.equal((await change('false')).status,400);
  assert.equal((await change(true,'creator',false)).status,200);
  assert.equal((await change(false,'creator',false)).status,403);
  for(const status of ['review','deleted']){
    clip.status=status;
    for(const state of [true,false])assert.equal((await change(state)).status,409);
    assert.equal(clip.status,status);
  }
});
