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
class TestObjectId{constructor(value){this.value=value}toString(){return this.value}static isValid(){return true}}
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
  const c=controller({...simple,mongoose:{Types:{ObjectId:TestObjectId}},'../models/chatModel':{Conversation:{find:()=>q},Message:{aggregate:async()=>[]}}});
  const res=response();await c.getConversations({user:{id:'me'}},res);
  assert.equal(res.body[0].lastSeenAt,null);assert.equal(res.body[0].other.chatLastSeenAt,undefined);
});
test('private chat push reaches registered Android device regardless of product preferences',async()=>{
  const source=fs.readFileSync(path.join(__dirname,'../utils/chatPush.js'),'utf8');
  const packets=[];
  const module={exports:{}};
  const stubs={
    './chatBrowserRegistration':{collection:()=>({find:()=>({toArray:async()=>[]})})},
    'web-push':{sendNotification:async()=>{}},
    '../models/pushsuscriptionmodel':{find:()=>({lean:async()=>[]})},
    '../models/fcmDeviceModel':{find:q=>({lean:async()=>{assert.equal(q.active,true);return [{token:'device-token',user:'recipient',inlineReply:false}]}})},
    'firebase-admin/app':{cert:()=>({}),getApps:()=>[{}],initializeApp:()=>({})},
    'firebase-admin/messaging':{getMessaging:()=>({send:async p=>{packets.push(p)}})}
  };
  vm.runInNewContext(source,{module,console,process:{env:{FIREBASE_SERVICE_ACCOUNT_JSON:'{}'}},require:id=>id in stubs?stubs[id]:id==='./chatDeliveryProof'?require('../utils/chatDeliveryProof'):id==='./webDeliveryProof'?require('../utils/webDeliveryProof'):require(id)});
  const result=await module.exports.notifyChatUsers(['recipient'],{type:'chat_message',conversationId:'conv',messageId:'msg',body:'Hola',url:'/chatpage?conversationId=conv',badgeCount:3});
  assert.equal(result.fcmDelivered,1);
  assert.equal(packets[0].android.priority,'high');
  assert.equal(packets[0].android.notification.notificationCount,3);
  assert.equal(packets[0].data.recipient,'recipient');
  assert.equal(packets[0].data.messageId,'msg');
});
test('browser and Android recipients use their own transport independent of the sender',async()=>{
  const source=fs.readFileSync(path.join(__dirname,'../utils/chatPush.js'),'utf8');
  const webPackets=[],androidPackets=[];
  const module={exports:{}};
  const stubs={
    './chatBrowserRegistration':{collection:()=>({find:()=>({toArray:async()=>[]})})},
    'web-push':{sendNotification:async(sub,payload,options)=>{webPackets.push({sub,data:JSON.parse(payload),options})}},
    '../models/pushsuscriptionmodel':{find:q=>({lean:async()=>q.user.$in.includes('web-user')?[{_id:'web',user:'web-user',subscription:{endpoint:'https://test.invalid/push'}}]:[]})},
    '../models/fcmDeviceModel':{find:q=>({lean:async()=>q.user.$in.includes('app-user')?[{token:'device',user:'app-user',inlineReply:false}]:[]})},
    'firebase-admin/app':{cert:()=>({}),getApps:()=>[{}],initializeApp:()=>({})},
    'firebase-admin/messaging':{getMessaging:()=>({send:async p=>androidPackets.push(p)})}
  };
  vm.runInNewContext(source,{module,console,process:{env:{FIREBASE_SERVICE_ACCOUNT_JSON:'{}'}},require:id=>id in stubs?stubs[id]:id==='./chatDeliveryProof'?require('../utils/chatDeliveryProof'):id==='./webDeliveryProof'?require('../utils/webDeliveryProof'):require(id)});
  const msg={type:'chat_message',conversationId:'conv',messageId:'msg',body:'Hola',url:'/chatpage?conversationId=conv',badgeCount:2};
  const toWeb=await module.exports.notifyChatUsers(['web-user'],msg);
  const toApp=await module.exports.notifyChatUsers(['app-user'],msg);
  assert.equal(toWeb.webDelivered,1);assert.equal(toWeb.fcmDelivered,0);
  assert.equal(toApp.webDelivered,0);assert.equal(toApp.fcmDelivered,1);
  assert.equal(webPackets[0].options.urgency,'high');
  assert.equal(webPackets[0].data.url,msg.url);
  assert.equal(webPackets[0].data.messageId,'msg');
  assert.equal(androidPackets[0].data.url,msg.url);
  // A failure in browser push cannot prevent Android delivery to a user with both registered.
  stubs['web-push'].sendNotification=async()=>{throw Error('network unavailable')};
  const mixed=await module.exports.notifyChatUsers(['web-user','app-user'],msg);
  assert.equal(mixed.webDelivered,0);assert.equal(mixed.fcmDelivered,1);
});
test('chat-only browser registration is restricted to recognized encrypted push endpoints',()=>{
  const {validSubscription}=require('../utils/chatBrowserRegistration');
  const keys={p256dh:'a'.repeat(87),auth:'b'.repeat(22)};
  assert.equal(validSubscription({endpoint:'https://fcm.googleapis.com/fcm/send/example',keys}),true);
  assert.equal(validSubscription({endpoint:'https://web.push.apple.com/example',keys}),true);
  assert.equal(validSubscription({endpoint:'https://updates.push.services.mozilla.com/wpush/v2/example',keys}),true);
  assert.equal(validSubscription({endpoint:'http://127.0.0.1/foo',keys}),false);
  assert.equal(validSubscription({endpoint:'https://fcm.googleapis.com.evil.invalid/example',keys}),false);
  assert.equal(validSubscription({endpoint:'https://fcm.googleapis.com/example',keys:{p256dh:'x',auth:'y'}}),false);
});
test('dedicated chat browser registration prevents duplicate and former account delivery',async()=>{
  const source=fs.readFileSync(path.join(__dirname,'../utils/chatPush.js'),'utf8');
  const endpoint='https://fcm.googleapis.com/fcm/send/example';
  const subscription={endpoint};
  const records=[{_id:endpoint,user:'new-account',subscription}];
  const sends=[];
  const module={exports:{}};
  const stubs={
    './chatBrowserRegistration':{collection:()=>({find:q=>({toArray:async()=>records.filter(x=>q._id?q._id.$in.includes(x._id):q.user.$in.includes(x.user))})})},
    'web-push':{sendNotification:async(sub)=>sends.push(sub.endpoint)},
    '../models/pushsuscriptionmodel':{find:q=>({lean:async()=>q.user.$in.includes('old-account')||q.user.$in.includes('new-account')?[{_id:'legacy',user:'old-account',subscription}]:[]})},
    '../models/fcmDeviceModel':{find:()=>({lean:async()=>[]})},
  };
  vm.runInNewContext(source,{module,console,process:{env:{}},require:id=>id in stubs?stubs[id]:id==='./chatDeliveryProof'?require('../utils/chatDeliveryProof'):id==='./webDeliveryProof'?require('../utils/webDeliveryProof'):require(id)});
  const notification={type:'chat_message',conversationId:'conv',messageId:'msg',body:'Hola',url:'/chatpage?conversationId=conv',badgeCount:1};
  assert.equal((await module.exports.notifyChatUsers(['old-account'],notification)).totalDelivered,0);
  assert.equal((await module.exports.notifyChatUsers(['new-account'],notification)).webDelivered,1);
  assert.equal(sends.length,1);
});

test('clear chat uses one authenticated atomic update, preserves the other account and only clears old unread messages',async()=>{
  const cutoff=new Date('2026-12-29T16:00:00Z');
  const older=new Date('2026-12-29T15:00:00Z');
  let operation,readUpdate;
  class ObjectId{constructor(v){this.value=v}toString(){return this.value}static isValid(v){return !!v}}
  const Conversation={findOneAndUpdate:async(filter,pipeline,options)=>{
    operation={filter,pipeline,options};
    // Simulate Mongo's user-specific filter and database time.
    return {_id:'conv',clearedAtBy:[{user:'other',at:older},{user:'me',at:cutoff}]};
  }};
  const c=controller({...simple,mongoose:{Types:{ObjectId}},'../models/chatModel':{
    Conversation,Message:{updateMany:async(...args)=>{readUpdate=args}}
  }});
  const res=response();
  await c.clearConversation({user:{id:'me'},params:{id:'conv'},body:{user:'other'}},res);
  assert.equal(res.body.ok,true);
  assert.equal(res.body.clearedAt.getTime(),cutoff.getTime());
  assert.equal(operation.filter.participants,'me');
  assert.equal(operation.filter._id,'conv');
  assert.equal(operation.options.updatePipeline,true); // Mongoose 9 requires this
  assert.equal(operation.options.returnDocument,'after');
  assert.equal(operation.options.timestamps,false);
  const [preserveOthers,mine]=operation.pipeline[0].$set.clearedAtBy.$concatArrays;
  assert.equal(preserveOthers.$filter.cond.$ne[1],'me');
  assert.equal(String(mine[0].user),'me');
  assert.equal(mine[0].at,'$$NOW');
  assert.equal(readUpdate[0].createdAt.$lte.getTime(),cutoff.getTime());
  assert.equal(readUpdate[1].$addToSet.readBy,'me');
});
test('clearing a conversation not belonging to this account does not modify messages',async()=>{
  class ObjectId{static isValid(){return true}constructor(v){this.v=v}}
  const c=controller({...simple,mongoose:{Types:{ObjectId}},'../models/chatModel':{Conversation:{findOneAndUpdate:async()=>null},Message:{updateMany:async()=>{throw Error('must not update')}}}});
  const res=response();await c.clearConversation({user:{id:'me'},params:{id:'other-conv'}},res);
  assert.equal(res.statusCode,404);
});
test('history and unread previews respect the newest per-user cutoff, not the other participant cutoff',async()=>{
  const a=new Date('2026-12-29T15:00:00Z'),b=new Date('2026-12-29T16:00:00Z');
  const conv={_id:'conv',participants:[{_id:'me'},{_id:'other'}],clearedAtBy:[{user:'me',at:a},{user:'other',at:a},{user:'me',at:b}],lastMessage:{text:'old',createdAt:a}};
  let filter,unreadFilter;
  const messages={populate(){return this},sort(){return this},skip(){return this},limit(){return Promise.resolve([])}};
  const conversations={populate(){return this},sort(){return Promise.resolve([conv])}};
  const c=controller({...simple,mongoose:{Types:{ObjectId:TestObjectId}},'../models/chatModel':{Conversation:{findOne:async()=>conv,find:()=>conversations},Message:{find:q=>{filter=q;return messages},aggregate:async pipeline=>{unreadFilter=pipeline[0].$match;return [{_id:'conv',count:2}]}}}});
  let res=response();
  await c.getMessages({user:{id:'me'},params:{id:'conv'},query:{}},res);
  assert.equal(filter.createdAt.$gt.getTime(),b.getTime());
  assert.equal(res.body.clearedAt.getTime(),b.getTime());
  res=response();
  await c.getMessages({user:{id:'other'},params:{id:'conv'},query:{}},res);
  assert.equal(filter.createdAt.$gt.getTime(),a.getTime());
  res=response();
  await c.getConversations({user:{id:'me'}},res);
  assert.equal(unreadFilter.$and[0].$or[0].createdAt.$gt.getTime(),b.getTime());
  assert.equal(String(unreadFilter.readBy.$nin[0]),'me');
  assert.equal(res.body[0].unreadCount,2);
  assert.equal(res.body[0].lastMessage,null);
});

test('registered native chat receives exactly one high priority payload even if no immediate acknowledgment',async()=>{
  const source=fs.readFileSync(path.join(__dirname,'../utils/chatPush.js'),'utf8');
  const packets=[], module={exports:{}};
  const stubs={
    './chatBrowserRegistration':{collection:()=>({find:()=>({toArray:async()=>[]})})},
    'web-push':{},
    '../models/pushsuscriptionmodel':{find:()=>({lean:async()=>[]})},
    '../models/fcmDeviceModel':{find:()=>({lean:async()=>[{token:'phone',user:'recipient',inlineReply:true,pushReceipt:true}]})},
    'firebase-admin/app':{cert:()=>({}),getApps:()=>[{}]},
    'firebase-admin/messaging':{getMessaging:()=>({send:async p=>packets.push(p)})}
  };
  vm.runInNewContext(source,{module,console,process:{env:{FIREBASE_SERVICE_ACCOUNT_JSON:'{}'}},require:id=>id in stubs?stubs[id]:id==='./chatDeliveryProof'?require('../utils/chatDeliveryProof'):id==='./webDeliveryProof'?require('../utils/webDeliveryProof'):require(id)});
  await module.exports.notifyChatUsers(['recipient'],{title:'Mensaje de Juan',body:'Hola',conversationId:'conv',messageId:'msg',url:'/chatpage?conversationId=conv'});
  assert.equal(packets.length,1);
  assert.equal(packets[0].notification,undefined);
  assert.equal(packets[0].data.title,'Mensaje de Juan');
  assert.equal(packets[0].data.body,'Hola');
  assert.equal(packets[0].data.messageId,'msg');
  assert.equal(packets[0].data.recipient,'recipient');
  assert.equal(packets[0].android.priority,'high');
  assert.equal(packets[0].android.ttl,86400000);
  assert.equal(packets[0].android.collapseKey,undefined);
});
test('native recovery returns only messages scoped to the authenticated recipient and cutoff',async()=>{
  const cutoff=new Date(Date.now()-60000);
  let convFilter,msgFilter,countFilter;
  const conv={_id:'conv',kind:'direct',clearedAtBy:[{user:'me',at:cutoff}]};
  const c=controller({...simple,'../models/chatModel':{
    Conversation:{find:q=>{convFilter=q;return {select(){return this},lean:async()=>[conv]}}},
    Message:{find:q=>{msgFilter=q;return {populate(){return this},sort(){return this},limit(){return this},lean:async()=>[{_id:'message',conversation:'conv',sender:{name:'Juan'},text:'Hola'}]}} ,
      countDocuments:async q=>{countFilter=q;return 3}}
  }});
  const res=response();res.set=()=>res;
  await c.getPendingDelivery({user:{id:'me'},body:{recipient:'other'}},res);
  assert.equal(convFilter.participants,'me');
  assert.equal(msgFilter.sender.$ne,'me');
  assert.equal(msgFilter.deliveredBy.$nin[0],'me');
  assert.equal(msgFilter.readBy.$nin[0],'me');
  assert.equal(msgFilter.$and[0].$or[0].createdAt.$gt.getTime(),cutoff.getTime());
  assert.equal(countFilter.deliveredBy,undefined);
  assert.equal(res.body.messages[0].title,'Mensaje de Juan');
  assert.equal(res.body.messages[0].recipient,'me');
  assert.equal(res.body.messages[0].badgeCount,3);
});

test('native FCM receipt is cryptographically scoped to a specific device, recipient and message',()=>{
  const {issue,verify}=require('../utils/chatDeliveryProof');
  const secret='unit-test-key';
  const now=Date.now(), device='a'.repeat(24),recipient='b'.repeat(24),message='c'.repeat(24);
  const p=issue(device,recipient,message,secret,now);
  assert.equal(verify(p,secret,now),true);
  for(const field of ['deviceId','recipient','messageId'])assert.equal(verify({...p,[field]:'d'.repeat(24)},secret,now),false);
  assert.equal(verify({...p,deliveryExpiresAt:String(now+1000)},secret,now),false);
  assert.equal(verify(p,'other-secret',now),false);
  assert.equal(verify(p,secret,now+48*60*60*1000+1),false);
  assert.deepEqual(issue('bad',recipient,message,secret,now),{});
});

test('signed native receipt is idempotent, confirms actual delivery without marking read or needing a web JWT',async()=>{
  const device='a'.repeat(24), me='b'.repeat(24), id='c'.repeat(24), sender='d'.repeat(24);
  const proof=require('../utils/chatDeliveryProof');
  const signed=proof.issue(device,me,id,'test-secret');
  let updates=0, emits=0, active=true;
  const c=controller({...simple,'../utils/chatDeliveryProof':{verify:p=>proof.verify(p,'test-secret')},
    '../models/fcmDeviceModel':{exists:async q=>active&&q._id===device&&q.user===me&&q.active===true},
    '../models/chatModel':{Conversation:{findOne:async q=>q.participants===me?{participants:[sender,me]}:null},
      Message:{findById:async x=>x===id?{_id:id,sender,conversation:'conv'}:null,updateOne:async(q,patch)=>{
        assert.equal(q.deliveredBy.$ne,me);assert.equal(patch.$addToSet.deliveredBy,me);assert.equal(patch.$addToSet.readBy,undefined);
        return {modifiedCount:updates++===0?1:0};
      }}}
  });
  const req={body:signed,app:{get:()=>({to:()=>({emit:(type,p)=>{assert.equal(type,'message_delivered');assert.equal(p.userId,me);emits++}})})}};
  for(let i=0;i<2;i++){const res=response();await c.confirmPushDelivery(req,res);assert.equal(res.statusCode,200);}
  assert.equal(emits,2); // one delivery event to each participant, no repeated emission
  active=false;
  const revoked=response();await c.confirmPushDelivery(req,revoked);assert.equal(revoked.statusCode,403);
  const forged=response();await c.confirmPushDelivery({...req,body:{...signed,recipient:sender}},forged);assert.equal(forged.statusCode,403);
  assert.equal(updates,2);
});

test('device recovery access cannot be guessed and is scoped to account, active device and expiry',()=>{
  const {deviceFilter,keyHash,validKey}=require('../utils/nativeDeviceAccess');
  const key='a'.repeat(64), user='b'.repeat(24), now=Date.now();
  assert.equal(validKey(key),true);
  assert.equal(deviceFilter('short',user,now),null);
  assert.equal(deviceFilter(key,'wrong',now),null);
  const f=deviceFilter(key,user,now);
  assert.equal(f.user,user);assert.equal(f.active,true);assert.equal(f.recoveryKeyHash,keyHash(key));
  assert.notEqual(f.recoveryKeyHash,key);
  assert.equal(f.recoveryExpiresAt.$gt.getTime(),now);
});

test('web delivery receipt binds the subscription, account and message and cannot be replayed after expiry',()=>{
  const {issue,verify}=require('../utils/webDeliveryProof');
  const now=Date.now(), endpoint='https://fcm.googleapis.com/fcm/send/test',recipient='b'.repeat(24),message='c'.repeat(24),secret='unit-test-key';
  const p=issue(endpoint,recipient,message,secret,now);
  assert.equal(verify(p,secret,now),true);
  assert.equal(verify({...p,endpoint:endpoint+'2'},secret,now),false);
  assert.equal(verify({...p,recipient:'d'.repeat(24)},secret,now),false);
  assert.equal(verify({...p,messageId:'e'.repeat(24)},secret,now),false);
  assert.equal(verify(p,secret,now+48*60*60*1000+1),false);
});

test('read acknowledgement only marks exactly rendered messages, not concurrently arrived messages',async()=>{
  const me='b'.repeat(24),first='c'.repeat(24),second='d'.repeat(24);
  let filter,update,event;
  const c=controller({...simple,'../models/chatModel':{Conversation:{findOne:async()=>({participants:[me]})},Message:{updateMany:async(q,p)=>{filter=q;update=p}}}});
  const res=response();
  await c.markAsRead({user:{id:me},params:{id:'conv'},body:{messageIds:[first]},app:{get:()=>({to:()=>({emit:(name,data)=>{event={name,data}}})})}},res);
  assert.equal(res.statusCode,200);
  assert.equal(filter._id.$in[0],first);assert.equal(filter._id.$in.includes(second),false);
  assert.equal(filter.sender.$ne,me);assert.equal(update.$addToSet.readBy,me);
  assert.equal(event.data.messageIds[0],first);
  const invalid=response();await c.markAsRead({user:{id:me},params:{id:'conv'},body:{messageIds:[{}]},app:{get:()=>null}},invalid);
  assert.equal(invalid.statusCode,400);
});


test('Vercel confirms saved chat message while push remains pending',async()=>{
  const source=fs.readFileSync(path.join(__dirname,'../authController/chatController.js'),'utf8');
  const exports={};
  let finishPush, background;
  const push=new Promise(resolve=>{finishPush=resolve});
  const msg={_id:'saved',text:'hola',createdAt:new Date(),sender:{name:'Ana'}};
  const stubs={...simple,
    '../models/chatModel':{Conversation:{findOne:async()=>({participants:['me','other']}),findByIdAndUpdate:async()=>{},distinct:async()=>['conv']},Message:{create:async()=>msg,findById:()=>({populate:async()=>msg}),countDocuments:async()=>1}},
    '../utils/chatPush':{notifyChatUsers:()=>push},
    '@vercel/functions':{waitUntil:promise=>{background=promise}}
  };
  vm.runInNewContext(source,{exports,Date,console,process:{env:{VERCEL:'1'}},require:id=>id in stubs?stubs[id]:require(id)});
  const res=response();
  const sending=exports.sendMessage({user:{id:'me'},body:{conversationId:'conv',text:'hola'},app:{get:()=>null}},res);
  await Promise.race([sending,new Promise((_,reject)=>setTimeout(()=>reject(Error('response waited for push')),500))]);
  assert.equal(res.statusCode,201);
  assert.equal(res.body._id,'saved');
  assert.ok(background);
  finishPush({totalDelivered:1});await background;
});
test('bell unread summary scopes both reads to participant and omits read conversations and identities',async()=>{
 const now=new Date(),rows=[{_id:'a',clearedAtBy:[]},{_id:'b',clearedAtBy:[]}];let calls=0,projection,header;
 const Conversation={find(filter){
  assert.equal(filter.participants,'me');assert.equal(filter.deletedBy.$nin[0],'me');calls++;
  if(calls===1)return {select(){return this},lean:async()=>rows};
  assert.equal(filter._id.$in.join(','),'a');
  return {select(v){projection=v;return this},populate(){return this},sort(){return this},lean:async()=>[{_id:'a',participants:[{_id:'me',name:'Yo'},{_id:'other',name:'Otro'}],lastMessage:{_id:'m',text:'hola',createdAt:now},updatedAt:now}]};
 }};
 const c=controller({...simple,mongoose:{Types:{ObjectId:TestObjectId}},'../models/chatModel':{Conversation,Message:{aggregate:async()=>[{_id:'a',count:3}]}}});
 const res=response();res.set=(key,value)=>{header=value;return res};
 await c.getConversations({user:{id:'me'},query:{unread:'1'}},res);
 assert.equal(calls,2);assert.equal(header,'private, no-store');assert.equal(res.body.length,1);
 assert.equal(res.body[0].unreadCount,3);assert.equal(res.body[0].other.name,'Otro');assert.ok(!projection.includes('chatLastSeenAt'));
});
