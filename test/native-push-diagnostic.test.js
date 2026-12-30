const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(require('node:path').join(__dirname,'../utils/chatPush.js'),'utf8');
function setup(){
  const packets=[],queries=[],updates=[];
  let locked=false;
  const user='a'.repeat(24);
  const module={exports:{}};
  const mocks={
    'web-push':{},'../models/pushsuscriptionmodel':{},'./chatBrowserRegistration':{},'./chatDeliveryProof':{},'./webDeliveryProof':{},
    '../models/fcmDeviceModel':{
      find(q){queries.push(q);return {sort(){return this},limit(){return this},lean:async()=>[{_id:'device',token:'private-token'}]};},
      async updateOne(q,u){updates.push({q,u});if(locked)return {modifiedCount:0};locked=true;return {modifiedCount:1};}
    },
    'firebase-admin/app':{cert:()=>({}),getApps:()=>[{}]},
    'firebase-admin/messaging':{getMessaging:()=>({send:async p=>packets.push(p)})}
  };
  vm.runInNewContext(source,{module,console,process:{env:{FIREBASE_SERVICE_ACCOUNT_JSON:'{}'}},require:id=>mocks[id]});
  return {service:module.exports,user,packets,queries,updates};
}
test('native test sends only to own active Android device, hides token from result and throttles repeated sends',async()=>{
  const {service,user,packets,queries,updates}=setup();
  const result=await service.testNativePush(user,'native');
  assert.equal(queries[0].user,user);assert.equal(queries[0].active,true);assert.equal(queries[0].platform,'android');
  assert.equal(updates[0].q.user,user);
  assert.equal(result.accepted,1);
  assert.equal(packets[0].data.recipient,user);
  assert.equal(packets[0].data.type,'diagnostic');
  assert.equal(packets[0].notification,undefined);
  assert.equal(packets[0].android.priority,'high');
  assert.equal(JSON.stringify(result).includes('private-token'),false);
  const repeat=await service.testNativePush(user,'system');
  assert.equal(repeat.results[0].state,'rate-limited');assert.equal(packets.length,1);
});
test('system diagnostic uses normal native notification channel and never creates chat message',async()=>{
  const {service,user,packets}=setup();
  assert.equal((await service.testNativePush(user,'system')).accepted,1);
  assert.equal(packets[0].android.notification.channelId,'rm_notifications_v398');
  assert.equal(packets[0].data.messageId,undefined);
  assert.equal((await service.testNativePush(user,'invalid')).invalid,true);
});
