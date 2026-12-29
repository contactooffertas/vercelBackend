const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
function controller(stubs) {
  const source = fs.readFileSync(path.join(__dirname,'../authController/chatController.js'),'utf8');
  const exports = {};
  vm.runInNewContext(source,{exports,Date,console,require:id=>id in stubs ? stubs[id] : require(id)});
  return exports;
}
function response(){return {statusCode:200,status(n){this.statusCode=n;return this},json(v){this.body=v;return this},sendStatus(n){this.statusCode=n;return this}}}
const simple = {'../config/cloudinary':{},'../utils/contentPolicy':{},'../utils/adminCommerce':{getOfficialBusiness:async()=>null}};
test('latest page is newest messages in chronological order',async()=>{
  const all=Array.from({length:75},(_,i)=>({_id:i,createdAt:i}));
  const query={populate(){return this},sort(order){assert.equal(order.createdAt,-1);return this},skip(n){this.offset=n;return this},limit(n){return Promise.resolve(all.slice().reverse().slice(this.offset,this.offset+n))}};
  const c=controller({...simple,mongoose:{Types:{ObjectId:{isValid:()=>true}}},'../models/chatModel':{Conversation:{findOne:async()=>({})},Message:{find:()=>query}}});
  const res=response();
  await c.getMessages({user:{id:'me'},params:{id:'conv'},query:{}},res);
  assert.equal(res.body.messages[0]._id,25);assert.equal(res.body.messages.at(-1)._id,74);
});
test('presence updates only the authenticated user on the server clock', async()=>{
  let update;
  const c=controller({...simple,'../models/chatModel':{},'../models/userModel':{updateOne:async(...args)=>{update=args}}});
  const res=response();
  await c.updatePresence({user:{id:'me'},body:{userId:'other'}},res);
  assert.equal(res.statusCode,204);assert.equal(update[0]._id,'me');assert.ok(update[1].$max.chatLastSeenAt instanceof Date);
});
test('retry with same nonce returns already persisted message and does not send again',async()=>{
  let created=0;
  const existing={_id:'saved',text:'hola'};
  const c=controller({...simple,'../models/chatModel':{Conversation:{findOne:async()=>({participants:['me','other']})},Message:{findOne:()=>({populate:async()=>existing}),create:async()=>{created++}}}});
  const res=response();
  await c.sendMessage({user:{id:'me'},body:{conversationId:'conv',text:'hola',clientNonce:'6c087e13-e2bb-45d2-ad27-bb01618993e3'}},res);
  assert.equal(res.body._id,'saved');assert.equal(created,0);
});
test('chat presence hidden for blocked users and not embedded in participants',async()=>{
  const me={_id:'me',name:'A',chatLastSeenAt:new Date()},other={_id:'other',name:'B',chatLastSeenAt:new Date()};
  const conv={_id:'conv',participants:[me,other],blockedUsers:['me']};
  const q={populate(){return this},sort(){return Promise.resolve([conv])}};
  const c=controller({...simple,'../models/chatModel':{Conversation:{find:()=>q},Message:{countDocuments:async()=>0}}});
  const res=response();await c.getConversations({user:{id:'me'}},res);
  assert.equal(res.body[0].lastSeenAt,null);assert.equal(res.body[0].other.chatLastSeenAt,undefined);
});
test('private chat push reaches registered Android device regardless of product preferences',async()=>{
  const source=fs.readFileSync(path.join(__dirname,'../utils/chatPush.js'),'utf8');
  const packets=[];
  const module={exports:{}};
  const stubs={
    'web-push':{sendNotification:async()=>{}},
    '../models/pushsuscriptionmodel':{find:()=>({lean:async()=>[]})},
    '../models/fcmDeviceModel':{find:q=>({lean:async()=>{assert.equal(q.active,true);return [{token:'device-token',user:'recipient',inlineReply:false}]}})},
    'firebase-admin/app':{cert:()=>({}),getApps:()=>[{}],initializeApp:()=>({})},
    'firebase-admin/messaging':{getMessaging:()=>({send:async p=>{packets.push(p)}})}
  };
  vm.runInNewContext(source,{module,console,process:{env:{FIREBASE_SERVICE_ACCOUNT_JSON:'{}'}},require:id=>id in stubs?stubs[id]:require(id)});
  const result=await module.exports.notifyChatUsers(['recipient'],{type:'chat_message',conversationId:'conv',messageId:'msg',body:'Hola',url:'/chatpage?conversationId=conv',badgeCount:3});
  assert.equal(result.fcmDelivered,1);
  assert.equal(packets[0].android.priority,'high');
  assert.equal(packets[0].android.notification.notificationCount,3);
  assert.equal(packets[0].data.recipient,'recipient');
  assert.equal(packets[0].data.messageId,'msg');
});
