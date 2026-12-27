const test=require('node:test');
const assert=require('node:assert/strict');
const source=require('node:fs').readFileSync(__dirname+'/../utils/discountSuggestions.js','utf8');
function setup(){
  const ctrl={},state={changes:[],push:[],hit:false};
  const col={
    async findOne(q){return state.row&&state.row._id===q._id&&(!q.state||q.state===state.row.state)&&(!q.key||q.key===state.row.key)?state.row:null},
    async updateOne(q,u){
      if(q.state&&state.row.state!==q.state)return {modifiedCount:0};
      state.row={_id:q._id,...state.row,...u.$set};return {modifiedCount:1}
    }
  };
  const mocks={
    mongoose:{connection:{db:{collection:()=>col}},Types:{ObjectId:class{toString(){return 'a'.repeat(24)}}}},
    '../models/businessModel':{findOne:()=>({select:()=>({lean:()=>({_id:'shop',owner:'seller'})})}),exists:q=>q.owner==='seller'},
    '../models/productoModel':{aggregate:()=>[{_id:'p',businessId:'shop',price:100,name:'Mate'}],exists:()=>true,updateOne:(q,u)=>{state.changes.push(u.$set.flashOffer);return {modifiedCount:1}}},
    '../models/TrackingEvent':{exists:()=>state.hit},'../models/cartModel':{exists:()=>false},'../models/orderModel':{exists:()=>false},
    '../routes/pushRoute':{notifyUsers:ids=>{state.push.push(...ids);return {totalDelivered:1}}}
  };
  new Function('exports','require','Date',source)(ctrl,k=>mocks[k],class extends Date{constructor(...args){super(...(args.length?args:['2026-12-27T15:00:00Z']))}});
  state.run=ctrl.run;
  state.choose=async(decision,id='seller')=>{
    let code=200;
    await ctrl.decide({user:{id},body:{decision,key:state.row.key}},{status(n){code=n;return this},sendStatus(n){code=n},json(){}});
    return code
  };
  return state;
}
test('only owner, no automatic change or duplicate push',async()=>{
 const s=setup();await s.run();await s.run();assert.deepEqual(s.push,['seller']);
 assert.equal(await s.choose('accept','other'),409);assert.equal(await s.choose('reject'),200);
 assert.equal(await s.choose('accept'),409);assert.equal(s.changes.length,0);
});
test('one explicit acceptance, 24 hours',async()=>{
 const s=setup();await s.run();assert.deepEqual((await Promise.all([s.choose('accept'),s.choose('accept')])).sort(),[200,409]);
 assert.equal(s.changes.length,1);const f=s.changes[0];assert.equal(f.discount,5);assert.equal(f.endAt-f.startAt,86400000);
});
test('interest prevents suggestion and invalidates pending offer',async()=>{
 const s=setup();s.hit=true;await s.run();assert.equal(s.push.length,0);
 s.hit=false;await s.run();s.hit=true;assert.equal(await s.choose('accept'),409);assert.equal(s.changes.length,0);
});