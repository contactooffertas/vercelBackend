'use strict';
const router=require('express').Router(),mongoose=require('mongoose'),crypto=require('node:crypto');
const auth=require('../middleware/authMiddleware'),User=require('../models/userModel'),Business=require('../models/businessModel'),Cart=require('../models/cartModel'),Order=require('../models/orderModel');
const {Courier,Evidence,Job,Config,PriceState,Payment,Incident,DeliveryProof}=require('../models/courierModels'),N=require('../models/notificationModel'),R=require('../utils/courierRules'),V=require('../utils/lodgingVerification');
const lifecycle=require('../utils/courierLifecycle'),T=require('../utils/courierTracking');
const P=require('../utils/courierPricing'),{roadRoute}=require('../utils/courierRouting'),M=require('../utils/courierMapRouting');
const {isAdminCommerceId,accountFilter}=require('../utils/adminCommerce'),{take}=require('../trafficGuard');
const upload=require('multer')({storage:require('multer').memoryStorage(),limits:{fileSize:V.maxBytes,files:1,fields:0,parts:2}}).single('proof');
const id=v=>{if(typeof v!=='string'||!mongoose.isValidObjectId(v))throw R.fail(400,'Identificador inválido.');return new mongoose.Types.ObjectId(v);};
const same=(a,b)=>String(a)===String(b);
const actor=async req=>{const uid=id(req.user.id);const account=await User.findOne({_id:uid,verified:true,blocked:{$ne:true}}).select('role').lean();if(!account)throw R.fail(403,'Verificá tu correo y tu cuenta.');if(account.role==='admin'&&!/^\/(admin|notices)(?:\/|$)/.test(req.path))throw R.fail(403,'La cuenta de administración solo puede controlar Cadetería.');return uid;};
const admin=async uid=>{if(!await isAdminCommerceId(uid))throw R.fail(403,'Solo Super Admin.');};
const wrap=fn=>[auth,async(req,res)=>{res.set('Cache-Control','private, no-store');try{const uid=await actor(req);if(!take('courier:'+uid+':'+req.method,req.method==='GET'?90:35,req.method==='GET'?60:20))throw R.fail(429,'Esperá un momento.');await fn(req,res,uid);}catch(e){if(!e.status&&e.code!==11000)console.error('[courier]',req.method,req.path,e.name,e.code||'');res.status(e.status||(e.code===11000?409:500)).json({message:e.status?e.message:e.code===11000?'Ya existe un registro o viaje activo.':'No se pudo completar la operación.'});}}];
const config=async({kick=true}={})=>{
 const [raw,state]=await Promise.all([Config.findById('main').lean(),PriceState.findById('main').lean()]);
 const c=R.pricingConfig(raw);
 if(kick&&c.autoPricing&&(!state?.nextCheckAt||+new Date(state.nextCheckAt)<=Date.now())&&(!state?.leaseUntil||+new Date(state.leaseUntil)<=Date.now()))P.kickPricing();
 return {...c,...P.snapshot(c,state||{})};
};
const serviceEnabled=async()=> (await Config.findById('main').select('enabled').lean())?.enabled===true;
const requireService=async()=>{if(!await serviceEnabled())throw R.fail(409,'Cadetería todavía no está habilitada por administración.');};
const enabled=async()=>{const c=await config();if(!c.enabled)throw R.fail(409,'Cadetería todavía no está habilitada por administración.');return c;};
const privateIdentity=p=>JSON.parse(R.unseal(p.identity,String(p._id)).toString('utf8'));
const proofScope=(p,k)=>String(p)+':'+k;
const own=async uid=>{const p=await Courier.findOne({owner:uid}).lean();if(!p)throw R.fail(404,'Completá tu inscripción.');return p;};
const publicProfile=p=>({_id:String(p._id),publicId:p.publicId,displayName:p.displayName,vehicle:p.vehicle,vehicleDescription:p.vehicleDescription,rating:p.rating||0,reviewCount:p.reviewCount||0,bio:p.bio||'',...R.reputation(p.completedTrips||0),participantId:String(p.owner)});
async function notice(users,title,message,key,url='/cadeteria'){
 const recipients=[...new Set(users.filter(Boolean).map(String))];if(!recipients.length)return;
 // Persist one event per recipient; the bell can recover an unread push.
 const newly=[];for(const uid of recipients){const nid=crypto.createHash('sha256').update('courier:'+key+':'+uid).digest('hex').slice(0,24);try{const r=await N.updateOne({_id:nid},{$setOnInsert:{userId:uid,type:'general',title,message,read:false,meta:{courierKey:key,url}}},{upsert:true});if(r.upsertedCount)newly.push(uid);}catch(e){if(e.code!==11000)throw e;}}
 if(newly.length){const task=require('../routes/pushRoute').notifyUsers(newly,{title,body:message,url,tag:'courier-'+key,type:'general',transactional:true}).catch(()=>{});try{require('@vercel/functions').waitUntil(task);}catch{await task;}}
}
const admins=async()=> (await User.find({...accountFilter,blocked:{$ne:true}}).select('_id').lean()).map(x=>x._id);
async function registrationNotice(p){
 const recipients=await admins();if(!recipients.length)return false;
 // Legacy notice keys used updatedAt before the submit update. Recover old pending
 // submissions only when no notice for that submission exists.
 const stamp=p.submittedAt?+new Date(p.submittedAt):null;
 const key='registration-'+p._id+'-'+(stamp||'legacy-'+p.assignmentVersion);
 const existing=stamp?[]:await N.find({userId:{$in:recipients},'meta.courierKey':{$regex:'^registration-'+p._id+'-'},createdAt:{$gte:new Date(+new Date(p.updatedAt)-60000)}}).select('userId').lean();
 await notice(recipients.filter(uid=>!existing.some(n=>same(uid,n.userId))),'Nueva inscripción de cadetería',p.displayName+' · '+p.publicId+' · identidad y vehículo pendientes de revisión.',key,'/cadeteria/admin#courier-'+p._id);
 await notice([p.owner],'¡Inscripción recibida!', 'Tu perfil de cadete está pendiente de revisión. Te avisaremos cuando administración resuelva.','received-'+key,'/cadeteria/inscripcion');
 return true;
}
async function safeRegistrationNotice(p){try{return await registrationNotice(p);}catch(e){console.error('[courier notice]',e.name);return false;}}

const ratingStages=[{$lookup:{from:Job.collection.name,localField:'_id',foreignField:'courier',as:'ratings',pipeline:[{$match:{state:'delivered'}},{$group:{_id:null,completedTrips:{$sum:1},rating:{$avg:{$cond:[{$and:[{$gte:['$review.rating',1]},{$lte:['$review.rating',5]}]},'$review.rating',null]}},reviewCount:{$sum:{$cond:[{$and:[{$gte:['$review.rating',1]},{$lte:['$review.rating',5]}]},1,0]}}}}]}},{$set:{completedTrips:{$ifNull:[{$first:'$ratings.completedTrips'},0]},rating:{$ifNull:[{$first:'$ratings.rating'},0]},reviewCount:{$ifNull:[{$first:'$ratings.reviewCount'},0]}}},{$project:{ratings:0,identity:0,dniHash:0,plateHash:0,phone:0,position:0,paymentReference:0,availabilityToken:0}}];
async function stats(pid){const [row]=await Courier.aggregate([{$match:{_id:pid}},...ratingStages]).option({maxTimeMS:5000});return {rating:row?.rating||0,reviewCount:row?.reviewCount||0,...R.reputation(row?.completedTrips||0)};}
async function nearby(coords,uid,excludeOwners=[],excludeIds=[],radius=R.RADIUS,dispatch=false){
 await Promise.all([Courier.init(),Job.init()]);
 const rows=await Courier.aggregate([{$geoNear:{near:{type:'Point',coordinates:coords},key:'position',distanceField:'meters',maxDistance:radius*1000,spherical:true,query:{...R.eligible(),owner:{$nin:[uid,...excludeOwners]},...(excludeIds.length?{_id:{$nin:excludeIds}}:{})}}},{$lookup:{from:User.collection.name,localField:'owner',foreignField:'_id',as:'account',pipeline:[{$match:{verified:true,blocked:{$ne:true},role:{$ne:'admin'}}},{$project:{_id:1}}]}},{$match:{'account.0':{$exists:true}}},{$lookup:{from:Job.collection.name,localField:'_id',foreignField:'activeCourier',as:'busy',pipeline:[{$limit:1},{$project:{_id:1}}]}},{$match:{'busy.0':{$exists:false}}},{$limit:150},{$facet:{count:[{$count:'n'}],items:dispatch?[...ratingStages]:[{$limit:12},{$sample:{size:8}},...ratingStages]}}]).option({maxTimeMS:5000});
 return {count:rows[0]?.count[0]?.n||0,items:dispatch?R.rankCandidates(rows[0]?.items||[]).slice(0,8):rows[0]?.items||[]};
}
async function dispatchNearby(coords,uid,excludeOwners=[],excludeIds=[]){
 const close=await nearby(coords,uid,excludeOwners,excludeIds,2,true);
 if(close.items.length)return {...close,radius:2};
 return {...await nearby(coords,uid,excludeOwners,excludeIds,R.RADIUS,true),radius:R.RADIUS};
}
async function businessFor(req,uid){
 const orderId=req.body?.orderId;let order=null,business;
 if(orderId){order=await Order.findById(id(orderId)).lean();if(!order||!order.businessId)throw R.fail(404,'Pedido no encontrado.');business=await Business.findOne({_id:order.businessId,blocked:{$ne:true},suspended:{$ne:true},virtualStore:{$ne:true}}).lean();if(!business||!same(order.user,uid)&&!same(business.owner,uid))throw R.fail(403,'Pedido no disponible.');}
 else{const bid=id(req.body?.businessId);const cart=await Cart.findOne({user:uid}).populate({path:'items.product',select:'businessId'}).lean();if(!cart?.items?.some(i=>i.product&&same(i.product.businessId,bid)))throw R.fail(403,'Agregá un producto de este comercio al carrito.');business=await Business.findOne({_id:bid,blocked:{$ne:true},suspended:{$ne:true},virtualStore:{$ne:true}}).lean();}
 if(!business?.address||!business.location?.coordinates)throw R.fail(409,'El comercio no tiene punto de retiro disponible. Coordiná directamente.');R.point(business.location.coordinates);return {business,order};
}
router.get('/config',wrap(async(req,res)=>{const c=await config();res.json({enabled:c.enabled,fee:R.FEE,termsVersion:R.TERMS,rates:c.effectiveRates});}));
router.get('/service',wrap(async(req,res,uid)=>{
 const [enabled,p]=await Promise.all([serviceEnabled(),Courier.findOne({owner:uid}).select('status approvedUntil paidUntil available lastSeen shareIdentity termsVersion').lean()]);
 res.json({enabled,fee:R.FEE,availability:p?R.availabilityState(p,enabled):null});
}));
router.get('/mine',wrap(async(req,res,uid)=>{
 const p=await Courier.findOne({owner:uid}).select('-position -paymentReference').lean();
 if(!p)return res.json({profile:null});
 const [proofs,reputation,blocked]=await Promise.all([Evidence.find({courier:p._id,expiresAt:{$gt:new Date()}}).select('kind').lean(),stats(p._id),lifecycle.blockers(p._id)]);
 if(p.status==='pending')await safeRegistrationNotice(p);
 res.json({profile:{...p,...reputation,...blocked,proofs:proofs.map(x=>x.kind)}});
}));
router.get('/profile/:courier',wrap(async(req,res,uid)=>{
 const pid=id(req.params.courier),[p]=await Courier.aggregate([{$match:{_id:pid,status:'approved',approvedUntil:{$gt:new Date()}}},...ratingStages]).option({maxTimeMS:5000});
 if(!p||!await User.exists({_id:p.owner,verified:true,blocked:{$ne:true},role:{$ne:'admin'}}))throw R.fail(404,'Perfil no disponible.');
 const reviews=await Job.find({courier:pid,state:'delivered','review.createdAt':{$exists:true}}).select('review -_id').sort({'review.createdAt':-1}).limit(20).lean();
 res.json({...publicProfile(p),reviews:reviews.map(x=>x.review)});
}));
router.patch('/profile',wrap(async(req,res,uid)=>{
 const p=await own(uid);if(!['draft','rejected','approved'].includes(p.status))throw R.fail(409,'El perfil no está editable.');
 const bio=typeof req.body?.bio==='string'?req.body.bio.trim().slice(0,240):'',phone=R.text(req.body?.phone,8,25).replace(/[^0-9+]/g,'');
 if(!/^\+?\d{10,15}$/.test(phone))throw R.fail(400,'Ingresá un teléfono válido con código de área.');
 if(/(?:\d[\s.-]*){7,}|[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(bio))throw R.fail(400,'No incluyas DNI, teléfono ni correo en la presentación pública.');
 if(await Job.exists({activeCourier:p._id}))throw R.fail(409,'Finalizá tu viaje antes de cambiar el contacto.');
 const result=await Courier.updateOne({_id:p._id,status:p.status,assignmentVersion:p.assignmentVersion},{$set:{bio,phone},$inc:{assignmentVersion:1}});if(!result.matchedCount)throw R.fail(409,'El perfil cambió. Actualizá nuevamente.');
 res.json({ok:true});
}));
router.delete('/profile',wrap(async(req,res,uid)=>{
 if(req.body?.confirm!==true)throw R.fail(400,'Confirmá la baja de tu perfil de cadetería.');
 const p=await own(uid);await lifecycle.retire(p._id);res.json({ok:true});
}));
router.post('/register',wrap(async(req,res,uid)=>{
 const d=req.body||{};if(d.accepted!==true||d.shareIdentity!==true||d.adult!==true||d.termsVersion!==R.TERMS)throw R.fail(400,'Leé y aceptá las condiciones de cadetería.');
 const vehicle=d.vehicle;if(!['motorcycle','bicycle'].includes(vehicle))throw R.fail(400,'Elegí moto o bicicleta.');
 const dni=R.normalizeDni(d.dni),plate=vehicle==='motorcycle'?R.normalizePlate(d.plate):'',displayName=R.text(d.displayName,3,70),vehicleDescription=R.text(d.vehicleDescription,3,100),phone=R.text(d.phone,8,25).replace(/[^0-9+]/g,'');
 if(!/^\+?\d{10,15}$/.test(phone))throw R.fail(400,'Ingresá un teléfono válido con código de área.');
 await Courier.init();const old=await Courier.findOne({owner:uid}).lean();if(old)throw R.fail(409,'Tu inscripción ya existe. Consultá a administración para cambios documentales.');
 const _id=new mongoose.Types.ObjectId();const p=await Courier.create({_id,owner:uid,publicId:'RM-C-'+crypto.randomBytes(6).toString('hex').toUpperCase(),displayName,vehicle,vehicleDescription,phone,dniHash:R.fingerprint('dni',dni),...(plate?{plateHash:R.fingerprint('plate',plate)}:{}),identity:R.seal(Buffer.from(JSON.stringify({dni,plate})),String(_id)),shareIdentity:true,termsVersion:R.TERMS,consentedAt:new Date()});res.status(201).json({id:p._id});
}));
router.post('/evidence/:kind',wrap(async(req,res,uid)=>{
 const p=await own(uid),kind=req.params.kind;if(!['draft','rejected'].includes(p.status)||!R.proofKinds(p.vehicle).includes(kind))throw R.fail(409,'Documento no editable.');
 await new Promise((resolve,reject)=>upload(req,res,e=>e?reject(R.fail(400,'Adjuntá JPG o PNG de hasta 750 KB.')):resolve()));
 const f=req.file;if(!f||!V.isImage(f.buffer,f.mimetype))throw R.fail(400,'Imagen inválida.');
 const photo=['portrait','vehicle'].includes(kind);const bytes=photo?V.normalizePhoto(f.buffer,f.mimetype):f.buffer;if(!bytes)throw R.fail(400,'Usá una foto JPG nítida.');
 const hash=crypto.createHash('sha256').update(bytes).digest('hex');await Evidence.init();if(await Evidence.exists({courier:p._id,kind:{$ne:kind},hash}))throw R.fail(409,'Adjuntá imágenes distintas.');
 const session=await mongoose.startSession();try{await session.withTransaction(async()=>{
 const locked=await Courier.updateOne({_id:p._id,status:{$in:['draft','rejected']}},{$inc:{assignmentVersion:1}},{session});if(!locked.matchedCount)throw R.fail(409,'La inscripción ya está en revisión.');
 if(await Evidence.exists({courier:p._id,kind:{$ne:kind},hash}).session(session))throw R.fail(409,'Adjuntá imágenes distintas.');
 await Evidence.updateOne({courier:p._id,kind},{$set:{mime:f.mimetype,hash,...R.seal(bytes,proofScope(p._id,kind)),expiresAt:new Date(Date.now()+90*R.DAY)}},{upsert:true,session});
 });}finally{await session.endSession();}
 res.json({ok:true});
}));
router.post('/submit',wrap(async(req,res,uid)=>{
 const p=await own(uid);if(p.status==='pending')return res.json({ok:true,status:'pending',notified:await safeRegistrationNotice(p)});
 const docs=await Evidence.find({courier:p._id,expiresAt:{$gt:new Date()}}).select('kind').lean();if(!R.proofKinds(p.vehicle).every(k=>docs.some(x=>x.kind===k)))throw R.fail(400,'Adjuntá todas las fotos y comprobantes.');
 const submitted=await Courier.findOneAndUpdate({_id:p._id,status:{$in:['draft','rejected']},assignmentVersion:p.assignmentVersion},{$set:{status:'pending',available:false,submittedAt:new Date()},$inc:{assignmentVersion:1},$unset:{position:1,lastSeen:1}},{new:true}).lean();
 if(!submitted)throw R.fail(409,'Inscripción no editable. Actualizá el estado.');
 res.json({ok:true,status:'pending',notified:await safeRegistrationNotice(submitted)});
}));
router.post('/renew',wrap(async(req,res,uid)=>{const p=await own(uid);if(p.status!=='approved')throw R.fail(409,'Solo podés actualizar la documentación de una identidad aprobada.');if(await Job.exists({activeCourier:p._id}))throw R.fail(409,'Finalizá el viaje antes de renovar.');const r=await Courier.updateOne({_id:p._id,status:'approved',assignmentVersion:p.assignmentVersion},{$set:{status:'draft',available:false,approvedUntil:null},$inc:{assignmentVersion:1},$unset:{position:1,lastSeen:1}});if(!r.modifiedCount)throw R.fail(409,'El perfil cambió.');res.json({ok:true});}));
router.get('/photo/:courier',wrap(async(req,res,uid)=>{const p=await Courier.findOne({_id:id(req.params.courier),status:'approved',approvedUntil:{$gt:new Date()}}).lean();if(!p)throw R.fail(404,'Foto no disponible.');const e=await Evidence.findOne({courier:p._id,kind:req.query.kind==='vehicle'?'vehicle':'portrait',expiresAt:{$gt:new Date()}}).lean();if(!e)throw R.fail(404,'Foto no disponible.');res.set('Content-Type','image/jpeg').set('X-Content-Type-Options','nosniff').send(R.unseal(e,proofScope(p._id,e.kind)));}));
router.patch('/availability',wrap(async(req,res,uid)=>{
 const p=await own(uid),d=req.body||{};
 if(d.available!==true){await Courier.updateOne({_id:p._id},{$set:{available:false},$inc:{assignmentVersion:1},$unset:{position:1,lastSeen:1,availabilityToken:1}});return res.json({ok:true});}
 await requireService();const now=new Date(),state=R.availabilityState(p,true,now);
 if(!state.canActivate)throw R.fail(403,!state.identity?'Tu identidad todavía no está habilitada.':!state.documents?'Tu documentación venció. Renovala desde Mi perfil.':state.payment!=='current'?'Tu cuota mensual no está vigente. Consultá con administración.':'Falta aceptar las condiciones vigentes.');
 const coords=R.point(d.coords);
 const base={_id:p._id,status:'approved',approvedUntil:{$gt:now},paidUntil:{$gt:now},shareIdentity:true,termsVersion:R.TERMS,assignmentVersion:p.assignmentVersion};
 if(d.action==='heartbeat'){
  if(typeof d.token!=='string'||!d.token)throw R.fail(409,'Volvé a activar tu disponibilidad.');
  const result=await Courier.updateOne({...base,available:true,availabilityToken:d.token},{$set:{position:{type:'Point',coordinates:coords},lastSeen:now}});
  if(!result.matchedCount)throw R.fail(409,'La tarjeta está pausada o tu habilitación venció.');
  return res.json({ok:true});
 }
 if(d.action!=='start')throw R.fail(400,'Activá la disponibilidad desde el panel actualizado.');
 const token=crypto.randomUUID();
 const result=await Courier.updateOne(base,{$set:{available:true,availabilityToken:token,position:{type:'Point',coordinates:coords},lastSeen:now},$inc:{assignmentVersion:1}});
 if(!result.matchedCount)throw R.fail(403,'Necesitás aprobación, cuota y documentación vigentes.');
 res.json({ok:true,token});
}));
router.post('/nearby',wrap(async(req,res,uid)=>{await enabled();const coords=R.point(req.body?.coords);const result=await nearby(coords,uid);res.json({count:result.count,items:result.items.map(publicProfile)});}));
async function estimateWithDemand(coords,destination,size,c,supply){
 R.validateSize(size);
 // Routes API is optional; use a bounded calculation when unavailable. The
 // observed demand excludes repeat requests from the same requester.
 const [demandRows,road]=await Promise.all([
  supply?Job.aggregate([{$match:{...R.jobOpen(),pickupPoint:{$geoWithin:{$centerSphere:[coords,R.RADIUS/6371]}}}},{$group:{_id:'$requester'}},{$limit:300},{$count:'n'}]).option({maxTimeMS:3000}).catch(()=>[]):[],
  roadRoute(coords,destination)
 ]);
 const demand=demandRows[0]?.n||0,rates=c.indexedRates||c,market=c.pricing?.marketFactor||1;
 const estimate=road?{...R.priceForRoute(road.distanceKm,road.durationMinutes,size,rates,supply,demand,market),method:road.method}:R.estimate(coords,destination,size,rates,supply,demand,market);
 return {...estimate,pricingEconomyFactor:c.pricing?.economyFactor||1,pricingMarketFactor:market,quoteVersion:2};
}
async function deliveryRoute(req,uid){
 const d=req.body||{},destination=R.point(d.destination);
 if(d.orderId||d.businessId){
  const {business,order}=await businessFor(req,uid);return {business,order,pickup:business.address,coords:R.point(business.location.coordinates),destination,excludeOwners:[order?.user,business.owner].filter(Boolean)};
 }
 return {business:null,order:null,pickup:R.cleanPostal(d.pickupAddress),coords:R.point(d.pickup),destination,excludeOwners:[]};
}
const routeKey=(route,size)=>JSON.stringify([String(route.order?._id||''),String(route.business?._id||''),route.coords,route.destination,size,route.pickup]);
router.post('/quote',wrap(async(req,res,uid)=>{
 const c=await enabled(),route=await deliveryRoute(req,uid),size=req.body.size;R.validateSize(size);
 const result=await nearby(route.coords,uid,route.excludeOwners),estimate=await estimateWithDemand(route.coords,route.destination,size,c,result.count);
 res.json({...estimate,quoteToken:R.signQuote(uid,routeKey(route,size),estimate),pickup:route.pickup,count:result.count,items:result.items.map(publicProfile)});
}));
router.post('/pickup',wrap(async(req,res,uid)=>{const {business,order}=await businessFor(req,uid);if(!order||!['pending','confirmed'].includes(order.status))throw R.fail(409,'El pedido ya no permite definir el retiro.');await Job.init();const session=await mongoose.startSession();try{await session.withTransaction(async()=>{if(await Job.exists({activeOrder:order._id}).session(session))throw R.fail(409,'Ya existe un viaje para este pedido.');const r=await Order.updateOne({_id:order._id,status:{$in:['pending','confirmed']}},{$set:{deliveryMode:'local_pickup'}},{session});if(!r.matchedCount)throw R.fail(409,'El pedido cambió de estado.');});}finally{await session.endSession();}await notice([order.user,business.owner],'Retiro en local','Se eligió retirar el pedido directamente en el comercio.','pickup-choice-'+order._id,'/cadeteria');res.json({ok:true});}));
const releaseOpen={...T.clear,activeOrder:1,activeRequester:1,offerUntil:1,pickup:1,destination:1,pickupPoint:1};
const trackingUrl=j=>'/cadeteria/viaje/'+j._id;
const jobUrl=j=>'/cadeteria?viaje='+j._id+'#mis-viajes';
function pickupDistance(p,coords){
 if(Number.isFinite(p?.meters)&&p.meters>=0)return Math.round(p.meters/10)/100;
 try{return Math.round(R.km(p.position.coordinates,coords)*100)/100;}catch{return null;}
}
async function offerNotice(j,candidates){
 // A lock-screen notification uses a neighborhood/local name; exact pickup is available exclusively to invited eligible accounts in the private offer.
 const notified=await Promise.all(candidates.map(p=>{
  const km=pickupDistance(p,j.pickupPoint.coordinates),distance=km===null?'':` · retiro a ${km.toLocaleString('es-AR')} km de vos`;
  return notice([p.owner],'Solicitud de entrega',`Retiro: ${j.businessName}${distance} · entrega: ${j.destinationArea} · recorrido ${j.distanceKm} km · $ ${j.offeredAmount.toLocaleString('es-AR')}. Abrí para ver la dirección y responder.`,'offer-'+j._id+'-'+(+new Date(j.expiresAt))+'-'+(j.offerRound||0),jobUrl(j)).then(()=>true).catch(()=>false);
 }));
 return notified.every(Boolean);
}
router.post('/jobs',wrap(async(req,res,uid)=>{
 const c=await enabled(),route=await deliveryRoute(req,uid),{business,order}=route;
 if(business&&(!order||order.status!=='confirmed'))throw R.fail(409,'Confirmá el pedido con el negocio antes de pedir un cadete.');
 const d=req.body;if(d.accepted!==true||d.termsVersion!==R.TERMS)throw R.fail(400,'Aceptá las condiciones de contratación directa.');
 const address=R.cleanPostal(d.address),size=d.size;R.validateParcel(size,d.packageConfirmed);
 const area=R.areaFromAddress(address),pickupArea=business?business.name:R.areaFromAddress(route.pickup),description=size==='small'?'Paquete pequeño':'Paquete mediano';
 await Job.init();const now=new Date(),lock=order?{activeOrder:order._id}:{activeRequester:uid};
 await Job.updateMany({...lock,state:'open',expiresAt:{$lte:now}},{$set:{state:'cancelled'},$unset:releaseOpen});
 const found=await Job.findOne(lock).lean();if(found)return res.status(409).json({message:'Ya tenés una solicitud activa. Revisá Mis solicitudes y viajes.',id:found._id});
 const result=await nearby(route.coords,uid,route.excludeOwners);
 const estimate=d.quoteToken?R.readQuote(d.quoteToken,uid,routeKey(route,size)):await estimateWithDemand(route.coords,route.destination,size,c,result.count);
 // Old clients can continue only if they submit the calculated amount, never an arbitrary one.
 if(d.amount!==estimate.amount)throw R.fail(409,'El envío debe comenzar con el precio calculado. Volvé a calcular y confirmá.');
 const offer=estimate.amount,dispatch=await dispatchNearby(route.coords,uid,route.excludeOwners),candidates=dispatch.items;
 if(!candidates.length)throw R.fail(409,'No hay cadetes disponibles cerca del retiro.');
 const initial=candidates.slice(0,1),queued=candidates.slice(1),offerStart=new Date();
 const _id=new mongoose.Types.ObjectId(),scope=String(_id),data={_id,...lock,...(order?{order:order._id,buyer:order.user,seller:business.owner,business:business._id}:{buyer:uid}),requester:uid,businessName:pickupArea,pickup:R.seal(Buffer.from(route.pickup),scope+':pickup'),destination:R.seal(Buffer.from(JSON.stringify({address,coordinates:route.destination})),scope+':destination'),pickupPoint:{type:'Point',coordinates:route.coords},destinationArea:area,size,packageDescription:description,distanceKm:estimate.distanceKm,durationMinutes:estimate.durationMinutes,quoteMethod:estimate.method,quoteVersion:estimate.quoteVersion,marketReference:estimate.marketReference,pricingEconomyFactor:estimate.pricingEconomyFactor,pricingMarketFactor:estimate.pricingMarketFactor,estimate:offer,offeredAmount:offer,expiresAt:new Date(+now+R.OFFER_MS),offerUntil:R.offerDeadline(offerStart,new Date(+now+R.OFFER_MS)),offerRadius:dispatch.radius,candidates:initial.map(x=>x._id),queue:queued.map(x=>x._id),termsVersion:R.TERMS,acceptedAt:now};
 let j;const session=await mongoose.startSession();try{await session.withTransaction(async()=>{if(order){const r=await Order.updateOne({_id:order._id,status:'confirmed'},{$set:{deliveryMode:'courier'}},{session});if(!r.matchedCount)throw R.fail(409,'El pedido cambió de estado.');}[j]=await Job.create([data],{session});await Courier.updateOne({_id:initial[0]._id},{$set:{lastPreferredAt:offerStart}},{session});});}finally{await session.endSession();}
 const notified=await offerNotice(j,initial);scheduleDispatch(j);await notice([uid],'Solicitud enviada','El cadete más cercano tiene 30 segundos de prioridad. Luego se avisa a otros; solo uno puede tomar el viaje.','request-created-'+j._id,jobUrl(j)).catch(()=>{});res.status(201).json({id:j._id,notified});
}));
// One exclusive priority period, then a bounded group; MongoDB compare-and-set prevents double assignment.
async function advanceOffer(j,{force=false}={}){
 const now=new Date();if(j.state!=='open'||+new Date(j.expiresAt)<=+now)return {count:0};
 const previous=j.candidates||[],round=j.offerRound||0;
 if(!force&&j.offerUntil&&+new Date(j.offerUntil)>+now)return {count:0};
 const excluded=[...(j.declined||[]),...previous];
 const filter={_id:j._id,...R.jobOpen(now),candidates:previous,...(j.offerUntil?{offerUntil:j.offerUntil}:{offerUntil:{$exists:false}}),...(round?{offerRound:round}:{$or:[{offerRound:0},{offerRound:{$exists:false}}]})};
 let next=[],radius=j.offerRadius||2;
 const canExpand=round<R.MAX_OFFERS-1&&await serviceEnabled();
 if(canExpand){
  const result=await dispatchNearby(j.pickupPoint.coordinates,j.requester,[j.buyer,j.seller].filter(Boolean),excluded);
  radius=Math.max(radius,result.radius);next=result.items;
 }
 // Previous invitations remain valid; only explicit declines remove them.
 const all=[...previous,...next.map(x=>x._id)];
 const deadline=canExpand&&round+1<R.MAX_OFFERS-1?R.offerDeadline(new Date(),j.expiresAt):null;
 const saved=await Job.findOneAndUpdate(filter,{$set:{candidates:all,queue:[],counteroffers:[],offerRadius:radius,...(deadline?{offerUntil:deadline}:{})},...(!deadline?{$unset:{offerUntil:1}}:{}),$inc:{offerRound:1}},{new:true}).lean();
 if(!saved)return {count:0,changed:true};
 if(next.length){
  await offerNotice(saved,next);await notice([j.requester],'Buscando cadete','Ampliamos la solicitud a más cadetes de la zona. Los anteriores todavía pueden aceptar.','next-'+saved._id+'-'+saved.offerRound,jobUrl(saved)).catch(()=>{});
 }else if(!all.length&&!deadline)await notice([j.requester],'Sin cadetes disponibles','Por ahora ningún cadete aceptó el viaje. Podés cancelar y volver a solicitar.','no-candidate-'+saved._id+'-'+saved.offerRound,jobUrl(saved)).catch(()=>{});
 return {count:next.length,job:saved};
}
// Timers are best-effort on serverless; deadlines themselves are durable in MongoDB.
// A request from either participant also advances expired offers if the timer was interrupted.
function scheduleDispatch(j){
 if(!j?.offerUntil)return;
 const task=(async()=>{
  let current=j;
  for(let i=0;i<R.MAX_OFFERS&&current?.offerUntil;i++){
   await new Promise(resolve=>setTimeout(resolve,Math.max(0,+new Date(current.offerUntil)-Date.now()+100)));
   const latest=await Job.findById(current._id).lean();if(!latest||latest.state!=='open'||!latest.offerUntil)return;
   const result=await advanceOffer(latest);if(!result.job?.offerUntil)return;current=result.job;
  }
 })().catch(e=>console.warn('[courier dispatch]',e.name));
 try{require('@vercel/functions').waitUntil(task);}catch{}
}
router.post('/jobs/:id/retry',wrap(async(req,res,uid)=>{
 await requireService();const j=await Job.findOne({_id:id(req.params.id),requester:uid,...R.jobOpen()}).lean();if(!j)throw R.fail(409,'Solicitud no disponible.');
 if(j.candidates?.length&&j.offerUntil&&+new Date(j.offerUntil)>Date.now())throw R.fail(409,'Esperá los 30 segundos de respuesta del cadete.');
 if((j.offerRound||0)>=R.MAX_OFFERS-1)throw R.fail(409,'Se agotaron los intentos. Cancelá y creá otra solicitud.');
 const result=await advanceOffer(j,{force:true});if(result.job?.offerUntil)scheduleDispatch(result.job);res.json({count:result.count});
}));
function jobSummary(j,uid,p){const isRequester=same(j.requester,uid),isCourier=same(j.courierOwner,uid),isParty=isRequester||isCourier;const value={_id:String(j._id),order:j.order?String(j.order):null,candidateCount:j.candidates?.length||0,queuedCount:j.queue?.length||0,declinedCount:j.declined?.length||0,offerRound:j.offerRound||0,offerUntil:j.offerUntil||null,deliveryReportedAt:j.deliveryReportedAt||null,state:j.state==='open'&&new Date(j.expiresAt)<=new Date()?'expired':j.state,businessName:j.businessName,area:j.destinationArea,size:j.size,packageDescription:j.packageDescription,distanceKm:j.distanceKm,durationMinutes:j.durationMinutes,quoteMethod:j.quoteMethod,estimate:j.estimate,offeredAmount:j.offeredAmount,agreedAmount:j.agreedAmount,expiresAt:j.expiresAt,isRequester,isCourier,counteroffers:[],review:j.review,senderReview:j.senderReview,reported:!!j.report?.createdAt,canHide:[j.requester,j.buyer,j.seller,j.courierOwner].some(x=>same(x,uid))&&['cancelled','delivered'].includes(j.state)};if(!isParty&&p&&j.state==='open'&&new Date(j.expiresAt)>new Date()&&(j.candidates||[]).some(x=>same(x,p._id))){
  value.canRespond=true;const distance=pickupDistance(p,j.pickupPoint?.coordinates);if(R.availabilityState(p,true).active&&j.pickup&&distance!==null&&distance<=(j.offerRadius||R.RADIUS)){value.pickup=R.unseal(j.pickup,String(j._id)+':pickup').toString();value.pickupDistanceKm=distance;}
 }if(isParty&&['open','assigned','picked_up'].includes(j.state)&&R.canSeeAddress(j,uid)&&j.destination&&j.pickup){value.pickup=R.unseal(j.pickup,String(j._id)+':pickup').toString();value.destination=JSON.parse(R.unseal(j.destination,String(j._id)+':destination').toString()).address;}return value;}
router.get('/jobs',wrap(async(req,res,uid)=>{
 await Job.updateMany({requester:uid,state:'open',expiresAt:{$lte:new Date()}},{$set:{state:'cancelled'},$unset:releaseOpen});const p=await Courier.findOne({owner:uid}).lean();
 const due=await Job.find({...R.jobOpen(),offerUntil:{$lte:new Date()},...(p?.status==='approved'?{}:{$or:[{requester:uid}]})}).limit(5).lean();
 for(const j of due){const result=await advanceOffer(j).catch(()=>null);if(result?.job?.offerUntil)scheduleDispatch(result.job);}
 const filters=[{requester:uid},{courierOwner:uid},{buyer:uid,state:{$in:['assigned','picked_up','delivery_reported','delivered','cancelled']}},{seller:uid,state:{$in:['assigned','picked_up','delivery_reported','delivered','cancelled']}}];if(p?.status==='approved')filters.push({candidates:p._id,...R.jobOpen()});
 const jobs=await Job.find({$or:filters,hiddenFor:{$ne:uid}}).select('+pickup +destination').sort({createdAt:-1}).limit(40).lean();const ids=jobs.flatMap(j=>j.courier?[j.courier]:[]);const profiles=ids.length?await Courier.find({_id:{$in:ids}}).select('+identity').lean():[];const result=[];
 for(const j of jobs){const value=jobSummary(j,uid,p),cp=profiles.find(x=>same(x._id,j.courier));if(cp&&cp.identity&&[j.requester,j.buyer,j.seller,j.courierOwner].some(x=>same(x,uid))&&cp.shareIdentity&&['assigned','picked_up'].includes(j.state)){const identity=privateIdentity(cp);value.assigned={...publicProfile(cp),plate:identity.plate||null,phone:cp.phone};}if(value.isCourier)value.requesterId=String(j.requester);result.push(value);}res.json(result);
}));
async function assign(jobId,courierId){
 await Job.init();const session=await mongoose.startSession();let assigned;
 try{await session.withTransaction(async()=>{
 const j=await Job.findOne({_id:jobId,...R.activeOffer(),candidates:courierId}).session(session).lean();if(!j)throw R.fail(409,'El viaje ya no está disponible.');
 const p=await Courier.findOne({_id:courierId,...R.eligible()}).session(session).lean();if(!p||await Job.exists({activeCourier:courierId}).session(session)||!await User.exists({_id:p.owner,verified:true,blocked:{$ne:true},role:{$ne:'admin'}}).session(session))throw R.fail(409,'El cadete ya no está disponible.');
 if(R.km(p.position.coordinates,j.pickupPoint.coordinates)>(j.offerRadius||R.RADIUS))throw R.fail(409,'El cadete ya no está cerca del retiro.');
 if(j.order&&!await Order.exists({_id:j.order,status:'confirmed'}).session(session))throw R.fail(409,'El pedido cambió de estado.');
 const agreed=j.estimate;if(!Number.isSafeInteger(agreed)||agreed!==j.offeredAmount)throw R.fail(409,'El precio no es válido. Solicitá una cotización nueva.');
 await Courier.updateOne({_id:courierId},{$inc:{assignmentVersion:1}},{session});
 assigned=await Job.findOneAndUpdate({_id:j._id,...R.activeOffer(),candidates:courierId},{$set:{state:'assigned',courier:p._id,courierOwner:p.owner,activeCourier:p._id,agreedAmount:agreed,assignedAt:new Date(),queue:[...new Set([...(j.queue||[]),...(j.candidates||[])].filter(x=>!same(x,p._id)).map(String))].map(x=>new mongoose.Types.ObjectId(x))},$unset:{offerUntil:1}},{new:true,session}).lean();if(!assigned)throw R.fail(409,'Otro cadete aceptó primero.');
 });}finally{await session.endSession();}return assigned;
}
router.post('/jobs/:id/respond',wrap(async(req,res,uid)=>{
 const p=await own(uid),j=await Job.findOne({_id:id(req.params.id),candidates:p._id,...R.activeOffer()}).lean();if(!j)throw R.fail(409,'El viaje se cerró o ya fue asignado.');
 if(req.body?.action==='reject'){
  const remaining=await Job.findOneAndUpdate({_id:j._id,...R.activeOffer(),candidates:p._id},{$pull:{candidates:p._id},$addToSet:{declined:p._id}},{new:true}).lean();
  if(!remaining)throw R.fail(409,'El viaje se cerró o ya fue asignado.');
  if(!remaining.candidates.length){const result=await advanceOffer(remaining,{force:true});if(result.job?.offerUntil)scheduleDispatch(result.job);}
  else await notice([j.requester],'Un cadete no aceptó','La solicitud continúa abierta para los demás cadetes de la zona.','reject-'+j._id+'-'+p._id,jobUrl(j)).catch(()=>{});
  return res.json({ok:true});
 }
 if(req.body?.action!=='accept')throw R.fail(400,'Solo se puede aceptar o rechazar el importe calculado.');
 await requireService();if(!await Courier.exists({_id:p._id,...R.eligible()})||await Job.exists({activeCourier:p._id}))throw R.fail(409,'Activá tu disponibilidad y finalizá cualquier viaje activo antes de aceptar.');
 const a=await assign(j._id,p._id);const others=await Courier.find({_id:{$in:(a.candidates||[]).filter(x=>!same(x,p._id))}}).select('owner').lean();await notice(others.map(x=>x.owner),'Viaje ya asignado','Otro cadete aceptó primero. La solicitud se cerró para los demás.','taken-'+a._id+'-'+a.offerRound,jobUrl(a)).catch(()=>{});await notice([a.requester,a.buyer,a.seller,a.courierOwner],'Cadete asignado','El viaje fue aceptado al precio calculado. Abrí el mapa para seguir el recorrido.','assigned-'+a._id+'-'+(+new Date(a.assignedAt)),trackingUrl(a)).catch(()=>{});res.json({ok:true});
}));
router.post('/jobs/:id/choose',wrap(async()=>{throw R.fail(409,'Ya no se admiten contrapropuestas. Solicitá un envío al precio calculado.');}));
router.post('/jobs/:id/status',wrap(async(req,res,uid)=>{
 const jid=id(req.params.id),action=req.body?.action;let filter,update,title;
 if(action==='courier-cancel'){
  const now=new Date(),j=await Job.findOne({_id:jid,courierOwner:uid,state:'assigned'}).lean();
  if(!j)throw R.fail(409,'No se puede cancelar después de retirar el paquete.');
  const reopened=await Job.findOneAndUpdate({_id:jid,courierOwner:uid,state:'assigned',courier:j.courier},{$set:{state:'open',offerUntil:now,expiresAt:new Date(+now+R.OFFER_MS),candidates:[],offerRound:0},$addToSet:{declined:j.courier},$unset:{activeCourier:1,courier:1,courierOwner:1,agreedAmount:1,assignedAt:1,...T.clear}},{new:true}).lean();
  if(!reopened)throw R.fail(409,'No se puede cancelar después de retirar el paquete.');
  const result=await advanceOffer(reopened,{force:true});if(result.job?.offerUntil)scheduleDispatch(result.job);
  await notice([j.requester,j.buyer,j.seller],'Cadete canceló antes del retiro','Buscamos otro cadete para tu envío.','courier-cancel-'+jid+'-'+j.courier,jobUrl(j)).catch(()=>{});return res.json({ok:true});
 }
 if(action==='cancel'){filter={_id:jid,requester:uid,state:{$in:['open','assigned']}};update={$set:{state:'cancelled'},$unset:{...releaseOpen,activeCourier:1}};title='Solicitud cancelada';}
 else if(action==='pickup'){if(!await Courier.exists({owner:uid,status:'approved'}))throw R.fail(403,'Identidad suspendida. Contactá administración.');filter={_id:jid,courierOwner:uid,state:'assigned'};update={$set:{state:'picked_up',pickedUpAt:new Date()},$unset:{tracking:1,trackingAt:1,routeAttemptAt:1}};title='¡El paquete salió!';}
 else if(action==='delivered'){filter={_id:jid,requester:uid,state:'delivery_reported'};update={$set:{state:'delivered',deliveredAt:new Date()},$unset:{activeRequester:1,activeCourier:1,destination:1,pickup:1,pickupPoint:1,...T.clear}};title='Entrega confirmada por el solicitante';}
 else throw R.fail(400,'Estado inválido.');
 const j=await Job.findOneAndUpdate(filter,update,{new:true}).lean();if(!j)throw R.fail(409,'No podés hacer ese cambio. Después del retiro no se permite cancelar.');
 await notice([j.requester,j.courierOwner,j.buyer,j.seller],title,'Revisá el estado en Mis solicitudes y viajes.','state-'+j._id+'-'+action,trackingUrl(j)).catch(()=>{});res.json({ok:true});
}));
router.post('/jobs/:id/hide',wrap(async(req,res,uid)=>{
 const j=await Job.findOneAndUpdate({_id:id(req.params.id),state:{$in:['cancelled','delivered']},$or:[{requester:uid},{buyer:uid},{seller:uid},{courierOwner:uid}]},{$addToSet:{hiddenFor:uid}},{new:true}).select('_id').lean();
 if(!j)throw R.fail(409,'Solo podés quitar de tu historial un viaje propio cancelado o finalizado.');
 res.json({ok:true});
}));
router.post('/jobs/:id/proof',wrap(async(req,res,uid)=>{
 const jid=id(req.params.id),job=await Job.findOne({_id:jid,courierOwner:uid,state:'picked_up'}).lean();if(!job)throw R.fail(409,'Solo el cadete asignado puede acreditar la entrega después del retiro.');
 await new Promise((resolve,reject)=>upload(req,res,e=>e?reject(R.fail(400,'Adjuntá una foto JPG de hasta 750 KB.')):resolve()));
 const f=req.file,photo=f&&V.normalizePhoto(f.buffer,f.mimetype);if(!photo)throw R.fail(400,'Adjuntá una foto JPG válida del paquete entregado.');
 await DeliveryProof.init();const session=await mongoose.startSession();let saved;
 try{await session.withTransaction(async()=>{
  saved=await Job.findOneAndUpdate({_id:jid,courierOwner:uid,state:'picked_up'},{$set:{state:'delivery_reported',deliveryReportedAt:new Date()},$unset:{activeCourier:1,activeRequester:1,pickup:1,destination:1,pickupPoint:1,...T.clear}},{new:true,session}).lean();if(!saved)throw R.fail(409,'La entrega ya cambió de estado.');
  await DeliveryProof.create([{job:jid,...R.seal(photo,String(jid)+':delivery'),expiresAt:new Date(Date.now()+30*R.DAY)}],{session});
 });}finally{await session.endSession();}
 await notice([saved.requester,saved.buyer,saved.seller],'Entrega realizada · comprobante disponible','El cadete registró la entrega con una foto. Revisá la constancia y confirmá la recepción.','proof-'+jid,trackingUrl(saved)).catch(()=>{});res.json({ok:true});
}));
router.get('/jobs/:id/proof',wrap(async(req,res,uid)=>{
 const jid=id(req.params.id);if(!await Job.exists({_id:jid,state:{$in:['delivery_reported','delivered']},$or:[{requester:uid},{courierOwner:uid},{buyer:uid},{seller:uid}]}))throw R.fail(404,'Constancia no disponible.');
 const proof=await DeliveryProof.findOne({job:jid,expiresAt:{$gt:new Date()}}).lean();if(!proof)throw R.fail(404,'Constancia no disponible o vencida.');
 res.set('Content-Type','image/jpeg').set('X-Content-Type-Options','nosniff').send(R.unseal(proof,String(jid)+':delivery'));
}));
async function senderReputation(uid){
 const filter={requester:uid,state:'delivered','senderReview.rating':{$gte:1,$lte:5}};
 const [rows,reviews]=await Promise.all([Job.aggregate([{$match:filter},{$group:{_id:null,rating:{$avg:'$senderReview.rating'},reviewCount:{$sum:1}}}]).option({maxTimeMS:5000}),Job.find(filter).select('senderReview -_id').sort({'senderReview.createdAt':-1}).limit(20).lean()]);
 return {rating:rows[0]?.rating||0,reviewCount:rows[0]?.reviewCount||0,reviews:reviews.map(x=>x.senderReview)};
}
router.get('/sender-reputation',wrap(async(req,res,uid)=>res.json(await senderReputation(uid))));
router.get('/jobs/:id/sender-reputation',wrap(async(req,res,uid)=>{
 const p=await Courier.findOne({owner:uid,status:'approved'}).select('_id').lean();
 const j=await Job.findOne({_id:id(req.params.id),$or:[{courierOwner:uid},...(p?[{candidates:p._id,...R.jobOpen()}]:[])]}).select('requester').lean();
 if(!j)throw R.fail(404,'Reputación no disponible.');res.json(await senderReputation(j.requester));
}));
// A MongoDB budget coordinates all Vercel workers; no traffic amplification
// when both participants are watching or a public routing service is down.
async function consumePublicRoute(){
 const {RouteUsage}=require('../models/courierModels'),now=new Date(),key='osrm-'+now.toISOString().slice(0,10);
 try{
  const r=await RouteUsage.findOneAndUpdate({_id:key,$or:[{lastAt:{$exists:false}},{lastAt:{$lte:new Date(+now-M.PUBLIC_INTERVAL_MS)}}],count:{$lt:M.PUBLIC_MAX_DAY}},{$set:{lastAt:now,expiresAt:new Date(+now+3*R.DAY)},$inc:{count:1}},{upsert:true,new:true, setDefaultsOnInsert:false}).lean();
  return !!r;
 }catch{return false;}
}
const roadFor=(a,b,vehicle)=>M.mapRoadRoute(a,b,{vehicle,consume:consumePublicRoute});
const routeScope=j=>String(j._id)+':routePlan';
async function plannedRoute(j,points,vehicle){
 const existing=T.readPlan(j);if(M.isRoad(existing))return existing;
 const now=new Date();
 const claimed=await Job.findOneAndUpdate({_id:j._id,state:{$in:T.ACTIVE},assignedAt:j.assignedAt,$or:[{routePlanAt:{$exists:false}},{routePlanAt:{$lte:new Date(+now-M.ROUTE_RETRY_MS)}}]},{$set:{routePlanAt:now}},{new:true}).select('_id').lean();
 if(!claimed)return null;
 const route=await roadFor(points.pickup,points.destination,vehicle);
 if(!route)return null;
 const result=await Job.updateOne({_id:j._id,state:{$in:T.ACTIVE},assignedAt:j.assignedAt,routePlanAt:now},{$set:{routePlan:R.seal(Buffer.from(JSON.stringify(route)),routeScope(j))}});
 return result.matchedCount?route:null;
}
router.get('/jobs/:id/tracking',wrap(async(req,res,uid)=>{
 const j=await Job.findOne({_id:id(req.params.id),...T.filter(uid)}).select('+pickup +destination +tracking +routePlan').lean();if(!j)throw R.fail(404,'Viaje no disponible.');
 const job=jobSummary(j,uid,null),points=T.endpoints(j),data=points&&T.read(j);
 const live=!!data&&data.phase===T.phase(j)&&T.fresh(j.trackingAt);
 const courier=j.courier?await Courier.findById(j.courier).select('displayName vehicle publicId').lean():null;
 const plan=points&&courier?await plannedRoute(j,points,courier.vehicle).catch(()=>null):null;
 const liveRoute=live&&M.isRoad(data.route)?data.route:null;
 res.json({job,points:points||null,plannedRoute:plan||null,courier:courier?{name:courier.displayName,vehicle:courier.vehicle,publicId:courier.publicId}:null,location:live?{coords:data.coords,accuracy:data.accuracy,at:j.trackingAt,route:liveRoute}:null,lastUpdate:points?j.trackingAt||null:null,near:live?T.near(data.coords,points[T.phase(j)==='pickup'?'pickup':'destination'],data.accuracy):false});
}));
router.post('/jobs/:id/tracking',wrap(async(req,res,uid)=>{
 if(req.body?.consent!==true)throw R.fail(400,'Activá el seguimiento del viaje.');
 const jid=id(req.params.id),now=new Date(),sample=T.sample(req.body);
 const j=await Job.findOne({_id:jid,courierOwner:uid,state:{$in:T.ACTIVE}}).select('+pickup +destination +tracking +routePlan').lean();
 if(!j)throw R.fail(409,'El seguimiento terminó o no te corresponde.');
 if(req.body.phase!==T.phase(j))throw R.fail(409,'El viaje cambió de etapa. Actualizá el mapa.');
 if(!await Courier.exists({_id:j.courier,owner:uid,status:'approved'}))throw R.fail(403,'Identidad suspendida. Contactá administración.');
 if(j.trackingAt&&+now-+new Date(j.trackingAt)<T.INTERVAL_MS)return res.json({ok:true});
 const points=T.endpoints(j);if(!points)throw R.fail(409,'No hay coordenadas del viaje.');
 const phase=T.phase(j),target=points[phase==='pickup'?'pickup':'destination'],old=T.read(j);
 let route=old?.phase===phase&&M.isRoad(old.route)?old.route:null,routeCheckedAt=old?.phase===phase?old.routeCheckedAt:0;
 // Reuse the planned pickup-to-delivery street route if the GPS is on it.
 const plan=phase==='delivery'?T.readPlan(j):null;
 if((!route||M.offRoute(sample.coords,route)>M.MAX_OFF_ROUTE_M)&&M.isRoad(plan)&&M.offRoute(sample.coords,plan)<=M.MAX_OFF_ROUTE_M)route=plan;
 // Route requests are only necessary if there is no usable geometry, or the
 // courier actually leaves it. Keep GPS updates independent from route availability.
 if(M.needsRoute(sample.coords,route,routeCheckedAt,+now)){
  const claimed=await Job.findOneAndUpdate({_id:jid,courierOwner:uid,state:j.state,assignedAt:j.assignedAt,$or:[{routeAttemptAt:{$exists:false}},{routeAttemptAt:{$lte:new Date(+now-M.ROUTE_RETRY_MS)}}]},{$set:{routeAttemptAt:now}},{new:true}).select('_id').lean();
  if(claimed){
   const p=await Courier.findById(j.courier).select('vehicle').lean();
   const result=await roadFor(sample.coords,target,p?.vehicle);if(result)route=result;routeCheckedAt=+now;
  }
 }
 const nearField=phase==='pickup'?'nearPickupAt':'nearDeliveryAt';
 const saved=await Job.findOneAndUpdate({_id:jid,courierOwner:uid,state:j.state,assignedAt:j.assignedAt,$or:[{trackingAt:{$exists:false}},{trackingAt:{$lte:new Date(+now-T.INTERVAL_MS)}}]},{$set:{tracking:R.seal(Buffer.from(JSON.stringify({...sample,phase,route,routeCheckedAt})),String(jid)+':tracking'),trackingAt:now}},{new:true}).select('requester buyer seller state assignedAt nearPickupAt nearDeliveryAt').lean();
 if(!saved)return res.json({ok:true});
 if(!saved[nearField]&&T.near(sample.coords,target,sample.accuracy)){
  await notice([saved.requester,saved.buyer,saved.seller],phase==='pickup'?'El cadete está cerca del retiro':'¡Tu paquete está cerca!',phase==='pickup'?'Prepará el paquete. El cadete se encuentra a unos 300 metros o menos.':'El cadete está a unos 300 metros o menos del destino. Abrí el seguimiento.','near-'+jid+'-'+phase+'-'+(+new Date(j.assignedAt)),trackingUrl(j)).then(()=>Job.updateOne({_id:jid,state:j.state,assignedAt:j.assignedAt},{ $set:{[nearField]:now}})).catch(()=>{});
 }
 res.json({ok:true});
}));
router.post('/jobs/:id/review',wrap(async(req,res,uid)=>{
 const rating=req.body.rating;if(!Number.isInteger(rating)||rating<1||rating>5)throw R.fail(400,'Elegí de 1 a 5 estrellas.');const comment=T.comment(req.body.comment);
 const jid=id(req.params.id),existing=await Job.findOne({_id:jid,state:'delivered',$or:[{requester:uid},{courierOwner:uid}]}).select('requester courierOwner').lean();
 if(!existing||!existing.courierOwner||same(existing.requester,existing.courierOwner))throw R.fail(409,'Solo las partes de una entrega confirmada pueden calificar.');
 const sender=same(existing.requester,uid),field=sender?'review':'senderReview';
 const j=await Job.findOneAndUpdate({_id:jid,state:'delivered',[sender?'requester':'courierOwner']:uid,[field+'.createdAt']:{$exists:false}},{$set:{[field]:{rating,comment,createdAt:new Date()}}},{new:true}).lean();
 if(!j)throw R.fail(409,'Solo una reseña por entrega confirmada.');await notice([sender?j.courierOwner:j.requester],'Nueva valoración de cadetería','Recibiste una calificación por una entrega confirmada.','rating-'+jid+'-'+field,j.review?.createdAt&&j.senderReview?.createdAt?jobUrl(j):trackingUrl(j)).catch(()=>{});res.json({ok:true});
}));
router.post('/jobs/:id/report',wrap(async(req,res,uid)=>{
 const reason=R.text(req.body.reason,5,400),severity=req.body.severity==='standard'?'standard':'serious',jid=id(req.params.id);
 const session=await mongoose.startSession();let j;
 try{await session.withTransaction(async()=>{
  const filter={_id:jid,$or:[{requester:uid},{courierOwner:uid}],'report.createdAt':{$exists:false},state:{$ne:'cancelled'}};
  const existing=await Job.findOne(filter).session(session).lean();if(!existing)throw R.fail(409,'Reporte no disponible.');
  if(existing.courier)await Courier.updateOne({_id:existing.courier},{$inc:{assignmentVersion:1}},{session});
  j=await Job.findOneAndUpdate(filter,{$set:{report:{reason,severity,createdAt:new Date(),status:'pending'}}},{new:true,session}).lean();
  if(!j)throw R.fail(409,'Reporte no disponible.');
 });}finally{await session.endSession();}
 await notice(await admins(),'Reporte de cadetería','Un viaje requiere revisión.','report-'+j._id,'/cadeteria/admin#report-'+j._id);res.json({ok:true});
}));
router.get('/notices',wrap(async(req,res,uid)=>{const rows=await N.find({userId:uid,read:false,'meta.courierKey':{$exists:true}}).select('title message meta.url').sort({createdAt:-1}).limit(20).lean();res.json(rows.map(n=>({id:String(n._id),title:n.title,body:n.message,url:n.meta.url,kind:'courier'})));}));
router.patch('/notices/:id/read',wrap(async(req,res,uid)=>{await N.updateOne({_id:id(req.params.id),userId:uid,'meta.courierKey':{$exists:true}},{$set:{read:true}});res.json({ok:true});}));
// Keep the list independent of decryption or pricing. Documents are loaded only on explicit review.
router.get('/admin',wrap(async(req,res,uid)=>{
 await admin(uid);
 const [profiles,reports,incidents]=await Promise.all([Courier.find().select('-position -phone -paymentReference').sort({createdAt:-1}).limit(150).lean(),Job.find({'report.status':'pending'}).select('order state report requester courier').limit(100).lean(),Incident.find({status:'pending'}).sort({createdAt:-1}).limit(100).lean()]);
 const pending=profiles.filter(p=>p.status==='pending').slice(0,30);
 await Promise.all(pending.map(safeRegistrationNotice));
 res.json({profiles,reports,incidents,...(req.query.listOnly==='1'?{}:{config:await config().catch(()=>null)})});
}));
router.get('/admin/pricing',wrap(async(req,res,uid)=>{
 await admin(uid);
 // Admin needs a concrete refresh outcome, not merely a scheduled background task.
 // refreshPricing acquires a database lease and checks its due date before using external APIs.
 let refresh;
 try{refresh=await P.refreshPricing();}catch(e){console.warn('[courier-pricing] admin refresh failed',e.name);refresh={status:'error'};}
 const result=await config({kick:false});
 if(refresh.status==='error')result.pricing.economyStatus='unavailable';
 res.json({...result,refreshStatus:refresh.status});
}));
router.get('/admin/:courier/identity',wrap(async(req,res,uid)=>{await admin(uid);const p=await Courier.findById(id(req.params.courier)).select('+identity').lean();if(!p||!p.identity)throw R.fail(404,'Identidad no disponible.');try{res.json(privateIdentity(p));}catch{throw R.fail(409,'No se pudo leer la identidad cifrada. No apruebes sin verificar; contactá soporte.');}}));
router.post('/admin/:courier/report',wrap(async(req,res,uid)=>{
 await admin(uid);const pid=id(req.params.courier),reason=R.text(req.body.reason,5,400),severity=req.body.severity==='standard'?'standard':'serious';
 const session=await mongoose.startSession();try{await session.withTransaction(async()=>{const r=await Courier.updateOne({_id:pid,status:{$ne:'removed'}},{$inc:{assignmentVersion:1}},{session});if(!r.matchedCount)throw R.fail(404,'Perfil no disponible.');await Incident.create([{courier:pid,reporter:uid,reason,severity}],{session});});}finally{await session.endSession();}
 res.json({ok:true});
}));
router.patch('/admin/incidents/:id',wrap(async(req,res,uid)=>{await admin(uid);const r=await Incident.updateOne({_id:id(req.params.id),status:'pending'},{$set:{status:'reviewed',resolver:uid,resolvedAt:new Date()}});if(!r.modifiedCount)throw R.fail(409,'Reporte no disponible.');res.json({ok:true});}));
router.delete('/admin/:courier',wrap(async(req,res,uid)=>{await admin(uid);if(req.body?.confirm!==true)throw R.fail(400,'Confirmá la baja definitiva.');const note=R.text(req.body.note,5,400),result=await lifecycle.retire(id(req.params.courier),{adminId:uid,note,permanent:true});await notice([result.owner],'Perfil de cadetería dado de baja','La inscripción fue retirada por administración. Consultá el canal oficial para solicitar revisión.','removed-'+req.params.courier,'/cadeteria/inscripcion').catch(()=>{});res.json({ok:true});}));
router.get('/admin/:courier/evidence/:kind',wrap(async(req,res,uid)=>{await admin(uid);const e=await Evidence.findOne({courier:id(req.params.courier),kind:req.params.kind,expiresAt:{$gt:new Date()}}).lean();if(!e)throw R.fail(404,'Comprobante no disponible.');res.set('Content-Type',e.mime).set('X-Content-Type-Options','nosniff').send(R.unseal(e,proofScope(e.courier,e.kind)));}));
router.get('/admin/availability',wrap(async(req,res,uid)=>{await admin(uid);res.json({enabled:await serviceEnabled()});}));
router.patch('/admin/availability',wrap(async(req,res,uid)=>{
 await admin(uid);if(typeof req.body?.enabled!=='boolean')throw R.fail(400,'Elegí habilitar o pausar Cadetería.');
 // Save the switch without changing any rates, and return the persisted document.
 const saved=await Config.findOneAndUpdate({_id:'main'},{$set:{enabled:req.body.enabled}},{upsert:true,new:true,setDefaultsOnInsert:true}).lean();
 res.json({enabled:saved.enabled===true});
}));
router.patch('/admin/config',wrap(async(req,res,uid)=>{await admin(uid);const update=R.rateUpdate(req.body||{});await Config.updateOne({_id:'main'},{$set:update},{upsert:true});res.json({ok:true});}));
router.get('/admin/payments',wrap(async(req,res,uid)=>{
 await admin(uid);
 const now=new Date(),filters={current:{paidUntil:{$gt:now}},overdue:{paidUntil:{$ne:null,$lte:now}},unpaid:{paidUntil:null}},filter=String(req.query.status||'all');
 if(filter!=='all'&&!Object.hasOwn(filters,filter))throw R.fail(400,'Filtro de cuotas inválido.');
 const page=Math.max(1,Math.min(10000,Number.parseInt(req.query.page,10)||1)),limit=30,base={status:'approved'},query={...base,...(filters[filter]||{})};
 const [current,overdue,unpaid,items]=await Promise.all([
  ...Object.values(filters).map(f=>Courier.countDocuments({...base,...f})),
  Courier.find(query).select('publicId displayName vehicle paidUntil approvedUntil').sort({paidUntil:1,_id:1}).skip((page-1)*limit).limit(limit).lean()
 ]);
 const counts={current,overdue,unpaid},total=filter==='all'?current+overdue+unpaid:counts[filter];
 res.json({fee:R.FEE,counts,total,page,limit,items:items.map(p=>({...p,paymentStatus:R.paymentStatus(p,now)}))});
}));

router.patch('/admin/:courier/review',wrap(async(req,res,uid)=>{await admin(uid);const p=await Courier.findById(id(req.params.courier)).select('+identity').lean();if(!p)throw R.fail(404,'Inscripción no encontrada.');const d=req.body,action=d.action;if(!['approve','reject','ban'].includes(action)||['banned','removed'].includes(p.status))throw R.fail(409,'Estado no editable.');const note=R.text(d.note,5,400);let status,until;
 if(action==='approve'){if(p.status!=='pending'||d.checked!==true)throw R.fail(409,'Revisá identidad, mayoría de edad y comprobantes.');try{privateIdentity(p);}catch{throw R.fail(409,'No se pudo verificar la identidad cifrada.');}until=new Date(d.approvedUntil);if(!(until>new Date())||+until>Date.now()+90*R.DAY)throw R.fail(400,'Vigencia máxima: 90 días.');const docs=await Evidence.find({courier:p._id,expiresAt:{$gt:until}}).select('kind').lean();if(!R.proofKinds(p.vehicle).every(k=>docs.some(x=>x.kind===k)))throw R.fail(409,'Comprobantes insuficientes para esa vigencia.');status='approved';}
 else status=action==='ban'?'banned':'rejected';
 const r=await Courier.updateOne({_id:p._id,status:p.status,assignmentVersion:p.assignmentVersion},{$inc:{assignmentVersion:1},$set:{status,reviewNote:note,reviewedAt:new Date(),reviewer:uid,approvedUntil:until||null,available:false},$unset:{position:1,lastSeen:1}});if(!r.modifiedCount)throw R.fail(409,'El perfil cambió.');await notice([p.owner],status==='approved'?'Identidad de cadete aprobada':'Estado de inscripción actualizado',status==='approved'?'Activá tu cuenta con la cuota mensual confirmada.':'Ingresá para revisar el estado.','review-'+p._id+'-'+(+new Date(p.updatedAt)));res.json({ok:true});
}));
router.post('/admin/:courier/payment',wrap(async(req,res,uid)=>{await admin(uid);const pid=id(req.params.courier),ref=R.text(req.body.reference,5,100);if(req.body.amount!==R.FEE)throw R.fail(400,'La cuota mensual es $10.000.');await Payment.init();const session=await mongoose.startSession();let until;try{await session.withTransaction(async()=>{const p=await Courier.findOne({_id:pid,status:'approved'}).session(session).lean();if(!p)throw R.fail(409,'La identidad debe estar aprobada.');until=R.monthEnd(p.paidUntil);await Payment.create([{courier:pid,reference:ref,amount:R.FEE,paidUntil:until,admin:uid}],{session});await Courier.updateOne({_id:pid},{$set:{paidUntil:until,paymentReference:ref}},{session});});}finally{await session.endSession();}const p=await Courier.findById(pid).lean();const notified=await notice([p.owner],'Cuota de cadetería confirmada','Ya podés activar tu disponibilidad si tu documentación está vigente.','payment-'+pid+'-'+until.getTime()).then(()=>true).catch(()=>false);res.json({ok:true,paidUntil:until,notified});}));
router.patch('/admin/reports/:id',wrap(async(req,res,uid)=>{await admin(uid);const jid=id(req.params.id);if(req.body?.cancel===true){const j=await Job.findOneAndUpdate({_id:jid,'report.status':'pending',state:{$in:['open','assigned','picked_up']}},{$set:{state:'cancelled','report.status':'reviewed'},$unset:{...releaseOpen,activeCourier:1}},{new:true}).lean();if(!j)throw R.fail(409,'El viaje ya está cerrado.');await notice([j.requester,j.courierOwner],'Solicitud revisada','Administración cerró el viaje reportado. Coordiná cualquier devolución directamente.','admin-closed-'+jid);}else await Job.updateOne({_id:jid,'report.status':'pending'},{$set:{'report.status':'reviewed'}});res.json({ok:true});}));
module.exports=router;
