const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../utils/chatPush.js'),'utf8');
function harness(){
  const packets=[],deleted=[],native=[];
  const good={_id:'endpoint-a',user:'owner',subscription:{endpoint:'endpoint-a'}};
  const expired={_id:'endpoint-b',user:'owner',subscription:{endpoint:'endpoint-b'}};
  const temp={_id:'endpoint-c',user:'owner',subscription:{endpoint:'endpoint-c'}};
  const dedicated=[good,expired,temp];
  const module={exports:{}};
  const stubs={
    './chatBrowserRegistration':{collection:()=>({find:q=>({toArray:async()=>q._id?dedicated:dedicated.filter(x=>q.user.$in.includes(x.user))}),deleteOne:async q=>deleted.push(q)})},
    'web-push':{sendNotification:async(sub,payload,opts)=>{packets.push({sub,payload:JSON.parse(payload),opts});if(sub.endpoint==='endpoint-b')throw Object.assign(new Error(),{statusCode:410});if(sub.endpoint==='endpoint-c')throw Object.assign(new Error(),{statusCode:503})}},
    '../models/pushsuscriptionmodel':{find:()=>({lean:async()=>[good]}),deleteOne:async q=>deleted.push(q)},
    '../models/fcmDeviceModel':{find:()=>({lean:async()=>[{token:'test-device',user:'owner',inlineReply:false}]})},
    'firebase-admin/app':{getApps:()=>[{}],cert:()=>({}),initializeApp:()=>({})},
    'firebase-admin/messaging':{getMessaging:()=>({send:async data=>native.push(data)})},
    './webDeliveryProof':{issue:(endpoint,recipient,messageId)=>({endpoint,recipient,messageId})},
    './chatDeliveryProof':{issue:()=>({deliveryProof:'test-proof'})}
  };
  vm.runInNewContext(source,{module,console,process:{env:{FIREBASE_SERVICE_ACCOUNT_JSON:'{}'}},require:id=>stubs[id]||require(id)});
  return {api:module.exports,packets,deleted,native};
}
test('one push per endpoint, only 410 is removed, reaction has no message receipt',async()=>{
  const {api,packets,deleted,native}=harness();
  const result=await api.notifyChatUsers(['owner'],{title:'Reacción',body:'Ana reaccionó 👍',url:'/chatpage?conversationId=chat',conversationId:'chat',type:'reaction',tag:'reaction-msg-ana'});
  assert.equal(result.webDelivered,1);
  assert.equal(result.fcmDelivered,1);
  assert.equal(packets.length,3);
  assert.equal(deleted.length,1);
  assert.equal(deleted[0]._id,'endpoint-b');
  const packet=packets[0];
  assert.equal(packet.opts.urgency,'high');
  assert.equal(packet.payload.type,'reaction');
  assert.equal(packet.payload.subscriptionEndpoint,'endpoint-a');
  assert.equal(packet.payload.webDelivery,undefined);
  assert.equal(native[0].data.deliveryProof,undefined);
  assert.equal(native[0].data.type,'reaction');
});
test('private message uses a delivery proof scoped to recipient and endpoint',async()=>{
  const {api,packets,native}=harness();
  await api.notifyChatUsers(['owner'],{type:'chat_message',messageId:'msg',conversationId:'chat',url:'/chatpage?conversationId=chat'});
  assert.equal(packets[0].payload.webDelivery.messageId,'msg');
  assert.equal(packets[0].payload.webDelivery.endpoint,'endpoint-a');
  assert.equal(native[0].data.deliveryProof,'test-proof');
});
test('reaction endpoint notifies only original author, repeat does not emit another alert',async()=>{
  const controllerSource=fs.readFileSync(path.join(__dirname,'../authController/chatController.js'),'utf8');
  const exports={};
  const msg={_id:'msg',conversation:'chat',sender:'author',reactions:[],save:async()=>{}};
  const notified=[];
  const stubs={
    '../models/chatModel':{Message:{findById:async()=>msg},Conversation:{findOne:async()=>({_id:'chat',participants:['author','actor','bystander']})}},
    '../config/cloudinary':{},'../utils/contentPolicy':{},'../utils/adminCommerce':{},
    '../models/userModel':{findById:()=>({select:()=>({lean:async()=>({name:'Ana'})})})},
    '../utils/chatPush':{notifyChatUsers:async(ids,data)=>notified.push({ids,data})}
  };
  vm.runInNewContext(controllerSource,{exports,Date,console,require:id=>stubs[id]||require(id)});
  const req={user:{id:'actor'},params:{id:'msg'},body:{emoji:'👍'}};
  const res={status(n){this.code=n;return this},json(body){this.body=body;return this}};
  await exports.reactToMessage(req,res);await exports.reactToMessage(req,res);
  assert.equal(notified.length,1);
  assert.equal(notified[0].ids.length,1);
  assert.equal(notified[0].ids[0],'author');
  assert.equal(notified[0].data.type,'reaction');
});
