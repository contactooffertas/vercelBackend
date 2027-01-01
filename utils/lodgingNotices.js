// Transactional lodging notices: stable identity per listing revision and event.
const {createHash}=require("node:crypto");
const Notice=require("../models/notificationModel");
const User=require("../models/userModel");
const {accountFilter}=require("./adminCommerce");
const eventId=(listing,kind)=>createHash("sha256").update([String(listing._id),listing.reviewVersion,kind].join(":")).digest("hex").slice(0,24);
const site="https://www.rosariomarket.com.ar";
function content(listing,kind,published=true){
 const name=String(listing.name||"Tu alojamiento").slice(0,120);
 const url="/hospedaje/gestion#lodging-"+String(listing._id);
 if(kind==="submitted")return {title:"Nueva inscripción de hospedaje",message:name+" está pendiente de revisión.",url:"/hospedaje/admin#lodging-"+String(listing._id)};
 if(kind==="received")return {title:"¡Recibimos tu inscripción!",message:name+" fue enviado para revisión documental. Todavía no se publica; te avisaremos cuando administración resuelva la solicitud.",url};
 if(kind==="rejected"||kind==="revoked")return {title:kind==="revoked"?"Revisión de hospedaje retirada":"Tu hospedaje requiere correcciones",message:name+" aún no está publicado. Consultá el motivo y los próximos pasos en Mis hospedajes.",url};
 if(kind==="blocked")return {title:"Hospedaje bloqueado",message:name+" no está disponible. Consultá el estado en Mis hospedajes.",url};
 return {title:published?"¡Buenas noticias! Tu hospedaje fue habilitado":"¡Buenas noticias! Tu hospedaje fue aprobado",message:name+(published?" fue aprobado y está habilitado para publicarse en Rosario Market.":" fue aprobado; la ficha sigue pausada. Podés activarla desde Mis hospedajes."),url};
}
async function ensureNotice(listing,kind){
 const recipient=kind==="submitted"?await User.findOne({...accountFilter,blocked:{$ne:true}}).select("_id").lean():await User.findOne({_id:listing.owner,verified:true,blocked:{$ne:true}}).select("_id").lean();
 if(!recipient)return null;
 const id=eventId(listing,kind),{title,message,url}=content(listing,kind,listing.active!==false);
 const meta={lodgingEvent:kind,lodgingId:String(listing._id),revision:listing.reviewVersion,url,emailState:kind==="approved"?"pending":"not-required",pushAttempted:false};
 try{
  return await Notice.findOneAndUpdate({_id:id},{$setOnInsert:{userId:recipient._id,type:"general",title,message,read:false,meta}},{upsert:true,new:true,setDefaultsOnInsert:true}).lean();
 }catch(e){if(e.code!==11000)throw e;return Notice.findById(id).lean();}
}
const escape=s=>String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
async function dispatch(notice){
 if(!notice)return;
 const id=notice._id;
 const push=async()=>{
  const claimed=await Notice.updateOne({_id:id,"meta.pushAttempted":false},{$set:{"meta.pushAttempted":true}});
  if(!claimed.modifiedCount)return;
  try{await require("../routes/pushRoute").notifyUsers([String(notice.userId)],{title:notice.title,body:notice.message,url:notice.meta.url,tag:"lodging-"+id,type:"general",transactional:true});}catch(e){console.error("[lodging push]",e.message);}
 };
 const mail=async()=>{
  if(notice.meta.lodgingEvent!=="approved")return;
  const now=new Date(),stale=new Date(+now-10*60*1000);
  const claimed=await Notice.updateOne({_id:id,$or:[{"meta.emailState":{$in:["pending","failed"]}},{"meta.emailState":"sending","meta.emailAttemptAt":{$lt:stale}}]},{$set:{"meta.emailState":"sending","meta.emailAttemptAt":now}});
  if(!claimed.modifiedCount)return;
  try{
   const user=await User.findOne({_id:notice.userId,verified:true,blocked:{$ne:true}}).select("email").lean();
   if(!user?.email)throw Error("No hay correo verificado.");
   const url=site+notice.meta.url;
   const info=await require("./sendMail")(user.email,"Rosario Market · "+notice.title,notice.message+"\n"+url,"<p>"+escape(notice.message)+"</p><p><a href=\""+url+"\">Ver mis hospedajes</a></p>");
   if(Array.isArray(info?.accepted)&&!info.accepted.length)throw Error("Correo no aceptado.");
   await Notice.updateOne({_id:id},{$set:{"meta.emailState":"sent","meta.emailSentAt":new Date()}});
  }catch(e){
   console.error("[lodging email]",e.message);
   await Notice.updateOne({_id:id},{$set:{"meta.emailState":"failed"}});
  }
 };
 await Promise.allSettled([push(),mail()]);
}
async function schedule(notice){
 if(!notice)return null;
 const pending=dispatch(notice).catch(e=>console.error("[lodging notice]",e.message));
 try{require("@vercel/functions").waitUntil(pending);}catch{await pending;}
 return notice;
}
async function enqueue(listing,kind){return schedule(await ensureNotice(listing,kind));}
// One durable notice per valid application submission, or per contact channel/day.
const interactionId=parts=>createHash("sha256").update(JSON.stringify(parts.map(String))).digest("hex").slice(0,24);
async function interaction(listing,actor,kind,details={}){
 if(String(listing.owner)===String(actor._id))return null;
 const owner=await User.findOne({_id:listing.owner,verified:true,blocked:{$ne:true}}).select("_id").lean();
 if(!owner)return null;
 const application=details.application;
 if(kind==="application"&&(!application||String(application.owner)!==String(owner._id)))return null;
 const day=new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Argentina/Cordoba",year:"numeric",month:"2-digit",day:"2-digit"}).format(details.now||new Date());
 const id=interactionId(kind==="application"?[kind,owner._id,application._id,new Date(application.acceptedAt).toISOString()]:[kind,owner._id,listing._id,actor._id,details.channel,day]);
 const name=String(actor.name||"Un usuario").slice(0,120), lodgingName=String(listing.name||"Tu alojamiento").slice(0,120);
 const title=kind==="application"?"¡Nueva solicitud de vacante!":"Nueva consulta de hospedaje";
 const message=kind==="application"?name+" solicitó una vacante en "+lodgingName+".":name+" quiere contactarte por "+(details.channel==="whatsapp"?"WhatsApp":"chat")+" acerca de "+lodgingName+".";
 const meta={lodgingEvent:kind,lodgingId:String(listing._id),lodgingName,actorId:String(actor._id),actorName:name,url:"/hospedaje/solicitudes#"+(kind==="application"?"solicitud-"+application._id:"consulta-"+id),emailState:"not-required",pushAttempted:false};
 if(kind==="contact")meta.channel=details.channel;
 let notice;
 try{notice=await Notice.findOneAndUpdate({_id:id},{$setOnInsert:{userId:owner._id,type:"general",title,message,read:false,meta}},{upsert:true,new:true,setDefaultsOnInsert:true}).lean();}
 catch(e){if(e.code!==11000)throw e;notice=await Notice.findById(id).lean();}
 return schedule(notice);
}
module.exports={eventId,content,enqueue,dispatch,ensureNotice,interaction};
