const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const proof = require('../utils/chatDeliveryProof');

const user = 'a'.repeat(24), device = 'b'.repeat(24), message = 'c'.repeat(24), conversation = 'd'.repeat(24);
const secret = 'test-only-key';
async function dispatch(registration, type = 'chat_message') {
  const packets = [], module = {exports:{}};
  const mocks = {
    './chatBrowserRegistration': {collection:()=>({find:()=>({toArray:async()=>[]})})},
    './chatDeliveryProof': {issue:(...args)=>proof.issue(...args,secret)},
    './webDeliveryProof': {},
    'web-push': {},
    '../models/pushsuscriptionmodel': {find:()=>({lean:async()=>[]})},
    '../models/fcmDeviceModel': {find:()=>({lean:async()=>[{_id:device,user,token:'test-token',...registration}]})},
    'firebase-admin/app': {cert:()=>({}),getApps:()=>[{}]},
    'firebase-admin/messaging': {getMessaging:()=>({send:async p=>{packets.push(p)}})}
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../utils/chatPush.js'),'utf8'),
    {module,console,process:{env:{FIREBASE_SERVICE_ACCOUNT_JSON:'{}'}},require:id=>{if(id in mocks)return mocks[id];throw Error(id)}});
  const result=await module.exports.notifyChatUsers([user],{type,conversationId:conversation,messageId:message,tag:'reaction-test',title:'Mensaje',body:'Hola',url:'/chatpage?conversationId='+conversation,badgeCount:2});
  assert.equal(result.fcmDelivered,1);
  assert.equal(packets.length,1);
  return packets[0];
}
test('4.0.12 registration with no inline reply receives data-only native chat even in background', async()=>{
  const packet=await dispatch({inlineReply:false,pushReceipt:true,recoveryExpiresAt:new Date(Date.now()+86400000)});
  assert.equal(packet.notification,undefined);
  assert.equal(packet.android.notification,undefined);
  assert.equal(packet.android.priority,'high');
  assert.equal(packet.android.collapseKey,undefined);
  assert.equal(packet.data.messageId,message);
  assert.equal(packet.data.recipient,user);
  assert.equal(proof.verify(packet.data,secret),true);
});
test('same behavior for group chats',async()=>{
  const packet=await dispatch({inlineReply:false,pushReceipt:true,recoveryExpiresAt:new Date()},'group_message');
  assert.equal(packet.notification,undefined);
  assert.equal(packet.data.type,'group_message');
  assert.equal(proof.verify(packet.data,secret),true);
});
test('legacy notification-only registration and reactions preserve single system notification',async()=>{
  const legacy=await dispatch({inlineReply:false,pushReceipt:false});
  assert.equal(legacy.notification.title,'Mensaje');
  assert.equal(legacy.android.notification.tag,message);
  const reaction=await dispatch({inlineReply:false,pushReceipt:true,recoveryExpiresAt:new Date()},'reaction');
  assert.equal(reaction.notification.title,'Mensaje');
  assert.equal(reaction.data.deliveryProof,undefined);
});
