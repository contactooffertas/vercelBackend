const test=require("node:test");
const assert=require("node:assert/strict");
const Module=require("node:module");
test("lodging notices target only the correct owner/admin, have stable revision IDs and send email once",async()=>{
 const docs=new Map(),emails=[],pushes=[],queries=[];
 const owner={_id:"provider-id",email:"provider@example.test"},admin={_id:"admin-id",email:"admin@example.test"};
 const notices={
  findOneAndUpdate(filter,update){if(!docs.has(filter._id))docs.set(filter._id,{_id:filter._id,...structuredClone(update.$setOnInsert)});return {lean:async()=>docs.get(filter._id)}},
  async updateOne(filter,update){const d=docs.get(String(filter._id));if(!d)return {modifiedCount:0};if(filter["meta.pushAttempted"]===false&&d.meta.pushAttempted)return {modifiedCount:0};
   if(filter.$or&&!(["pending","failed"].includes(d.meta.emailState)))return {modifiedCount:0};
   for(const [key,value] of Object.entries(update.$set))d.meta[key.slice(5)]=value;return {modifiedCount:1};}
 };
 const old=Module._load;
 Module._load=function(request,...args){
  if(request==="../models/notificationModel")return notices;
  if(request==="../models/userModel")return {findOne(filter){queries.push(filter);return {select(){return this},lean:async()=>filter._id===owner._id?owner:filter.email?admin:null}}};
  if(request==="../routes/pushRoute")return {notifyUsers:async(ids,data)=>pushes.push({ids,data})};
  if(request==="./sendMail")return async (...args)=>{emails.push(args);return {accepted:[args[0]]};};
  return old.call(this,request,...args);
 };
 try{
  const service=require("../utils/lodgingNotices");
  const listing={_id:"listing-id",reviewVersion:"revision-id",owner:owner._id,name:"<Hotel>",active:true};
  const submitted=await service.ensureNotice(listing,"submitted"),approved=await service.ensureNotice(listing,"approved");
  assert.notEqual(submitted._id,approved._id);
  assert.notEqual(service.eventId({...listing,reviewVersion:"next"},"approved"),approved._id);
  assert.equal(submitted.userId,admin._id);
  assert.equal(approved.userId,owner._id);
  assert.equal(submitted.meta.url,"/hospedaje/admin#lodging-listing-id");
  const received=await service.ensureNotice(listing,"received");
  assert.equal(received.userId,owner._id);
  assert.equal(received.meta.url,"/hospedaje/gestion#lodging-listing-id");
  assert.equal(received.meta.emailState,"not-required");
  assert.equal((await service.ensureNotice(listing,"received"))._id,received._id);
  assert.equal((await service.ensureNotice(listing,"approved"))._id,approved._id);
  await Promise.all([service.dispatch(approved),service.dispatch(approved),service.dispatch(submitted),service.dispatch(received),service.dispatch(received)]);
  assert.equal(emails.length,1);
  assert.equal(emails[0][0],owner.email);
  assert.ok(emails[0][3].includes("&lt;Hotel&gt;"));
  assert.equal(approved.meta.emailState,"sent");
  assert.equal(pushes.length,3);
  assert.match(service.content(listing,"approved",false).message,/pausada/);
  assert.ok(pushes.every(p=>p.data.transactional===true));
  const actor={_id:"applicant-id",name:"Celeste"};
  const application={_id:"application-id",owner:owner._id,acceptedAt:new Date("2026-12-31T14:00:00Z")};
  const [a,b]=await Promise.all([service.interaction(listing,actor,"application",{application}),service.interaction(listing,actor,"application",{application})]);
  assert.equal(a._id,b._id);
  assert.equal(a.userId,owner._id);
  assert.equal(a.meta.url,"/hospedaje/solicitudes#solicitud-application-id");
  assert.match(a.message,/Celeste solicitó una vacante/);
  const renewed=await service.interaction(listing,actor,"application",{application:{...application,acceptedAt:new Date("2027-01-01T15:00:00Z")}});
  assert.notEqual(renewed._id,a._id);
  assert.equal(await service.interaction(listing,owner,"contact",{channel:"chat"}),null);
  assert.equal(await service.interaction(listing,actor,"application",{application:{...application,owner:"unrelated"}}),null);
  const c=await service.interaction(listing,actor,"contact",{channel:"chat",now:new Date("2027-01-01T14:00:00Z")});
  const d=await service.interaction(listing,actor,"contact",{channel:"chat",now:new Date("2027-01-01T15:00:00Z")});
  assert.equal(c._id,d._id);
  assert.equal(c.userId,owner._id);
  assert.equal(c.meta.url,"/hospedaje/solicitudes#consulta-"+c._id);
  assert.match(c.message,/quiere contactarte por chat/);
  const w=await service.interaction(listing,actor,"contact",{channel:"whatsapp",now:new Date("2027-01-01T15:00:00Z")});
  assert.notEqual(w._id,c._id);
  assert.equal(w.meta.channel,"whatsapp");
  assert.equal(pushes.length,7);
  assert.equal(emails.length,1);
  assert.ok(pushes.slice(3).every(p=>p.ids.length===1&&p.ids[0]===owner._id));
 }finally{Module._load=old;}
});
