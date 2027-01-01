const express=require('express');
const mongoose=require('mongoose');
const multer=require('multer');
const cloud=require('../config/cloudinary');
const User=require('../models/userModel');
const Shop=require('../models/businessModel');
const {isAdminCommerceId}=require('../utils/adminCommerce');
const auth=require('../middleware/authMiddleware');
const {findForbiddenInObjectAsync}=require('../utils/contentPolicy');
const router=express.Router();
const {ownsClip,changeVideoPause}=require('../utils/videoPause');
const {viewerKey,recordView}=require('../utils/videoViews');
let viewIndex,uploadIndex;
const oid=mongoose.Schema.Types.ObjectId;
const schema=new mongoose.Schema({
  shop:{type:oid,required:true,index:true},owner:{type:oid,required:true},
  title:{type:String,required:true},asset:{type:String,required:true},duration:Number,uploadKey:String,
  status:{type:String,enum:['live','paused','review','deleted'],default:'live',index:true},
  views:{type:Number,default:0},termsAt:Date,likes:[String],saved:[String],reporters:[String],reason:String,reportedAt:Date
},{timestamps:true});
schema.index({status:1,_id:-1});
schema.index({saved:1});
const Clip=mongoose.models.MarketClip||mongoose.model('MarketClip',schema);
const Hidden=mongoose.models.ClipHidden||mongoose.model('ClipHidden',new mongoose.Schema({_id:String,shops:[String]}));
const valid=id=>typeof id==='string'&&/^[a-f0-9]{24}$/.test(id);
const error=(status,message)=>Object.assign(new Error(message),{publicStatus:status});
const route=fn=>async(req,res)=>{try{await fn(req,res)}catch(e){
  if(res.headersSent)return res.end();
  if(!e.publicStatus)console.error('Videos',e.name,e.http_code||e.code||'unavailable');
  res.status(e.publicStatus||503).json({message:e.publicStatus?e.message:'No pudimos completar la operación. Volvé a intentar.'});
}};
const unavailable=()=>error(404,'Video no disponible.');
const active=s=>s&&!s.blocked&&!s.suspended;
const paid=async s=>!!(active(s)&&((s.cuotaSuscriptor&&(!s.fechaFinaliza||+new Date(s.fechaFinaliza)>=Date.now()))||await isAdminCommerceId(s.owner)));
const optional=(req,res,next)=>req.headers.authorization?auth(req,res,next):next();
const member=async(req,res,next)=>{
  try{
    if(!req.user?.id||!await User.exists({_id:req.user.id}))return res.sendStatus(401);
    next();
  }catch{res.sendStatus(503)}
};
const admin=async(req,res,next)=>{
  try{
    if(req.user?.role!=='admin'||!await User.exists({_id:req.user.id,role:'admin'}))return res.sendStatus(403);
    next();
  }catch{res.sendStatus(503)}
};
const fields='name logo owner blocked suspended cuotaSuscriptor fechaFinaliza';
const shopOf=user=>Shop.findOne({owner:user}).select(fields).lean();
const checkTitle=async value=>{
  const title=typeof value==='string'?value.trim().replace(/\s+/g,' '):'';
  if(title.length<3||title.length>100||await findForbiddenInObjectAsync({title}))throw error(400,'Revisá el título. Usá de 3 a 100 caracteres y respetá las normas.');
  return title;
};
const view=(c,s,user,review=false)=>({
  id:String(c._id),title:c.title,duration:c.duration,status:c.status,
  shop:{id:String(s._id),name:s.name,logo:s.logo||''},
  likes:c.likes.length,liked:!!user&&c.likes.includes(user),saved:!!user&&c.saved.includes(user),
  own:String(c.owner)===user,available:active(s)&&c.status==='live',
  ...(review?{reason:c.reason,reportedAt:c.reportedAt,blocked:!!s.blocked}:{}),
});
const removeAsset=async id=>{
  const result=await cloud.uploader.destroy(id,{resource_type:'video',type:'authenticated',invalidate:true});
  if(!['ok','not found'].includes(result.result))throw error(503,'Video oculto. Falta retirar el archivo.');
};
async function erase(c){
  await Clip.updateOne({_id:c._id},{$set:{status:'deleted'}});
  await removeAsset(c.asset);
  await Clip.deleteOne({_id:c._id});
}
router.purge=async user=>{
  const owned=await Clip.find({owner:user}).lean();
  for(const c of owned)await erase(c);
  await Hidden.deleteOne({_id:String(user)});
  await Clip.updateMany({$or:[{likes:String(user)},{saved:String(user)},{reporters:String(user)}]},{$pull:{likes:String(user),saved:String(user),reporters:String(user)}});
};
router.use((req,res,next)=>{res.set('Cache-Control','private, no-store');next()});
router.get('/',optional,route(async(req,res)=>{
  const user=req.user?.id;
  const scope=String(req.query.scope||'feed');
  if(!['feed','saved','mine','review'].includes(scope))throw unavailable();
  if(scope!=='feed'&&!user)return res.sendStatus(401);
  if(scope==='review'&&(!user||req.user.role!=='admin'||!await User.exists({_id:user,role:'admin'})))return res.sendStatus(403);
  const shop=scope==='mine'?await shopOf(user):null;
  const match={status:'live'};
  if(scope==='mine'){
    if(!shop)return res.json({items:[],plus:false,shop:null});
    match.shop=shop._id;match.owner=new mongoose.Types.ObjectId(user);delete match.status;
  }
  if(scope==='review')match.status={$in:['review','deleted']};
  if(scope==='saved')match.saved=user;
  const ranked=scope==='mine'&&req.query.sort==='views';
  const totals=scope==='mine'?await Clip.aggregate([
    {$match:{...match,status:{$ne:'deleted'}}},
    {$group:{_id:null,views:{$sum:'$views'},videos:{$sum:1}}}
  ]):[];
  // La misma semilla conserva el orden al pedir otra página de esta visita.
  const shuffle=scope==='feed'&&!req.query.id&&!req.query.q&&typeof req.query.mix==='string'&&/^[a-f0-9]{16}$/.test(req.query.mix);
  const offset=(shuffle||ranked)&&/^\d{1,7}$/.test(req.query.before)?Number(req.query.before):0;
  if(valid(req.query.id))match._id=new mongoose.Types.ObjectId(req.query.id);
  else if(!shuffle&&!ranked&&valid(req.query.before))match._id={$lt:new mongoose.Types.ObjectId(req.query.before)};
  const filter={};
  if(scope==='feed'||scope==='saved'){
    filter['biz.blocked']={$ne:true};filter['biz.suspended']={$ne:true};
    if(user){
      const hidden=await Hidden.findById(user).lean();
      if(hidden?.shops?.length)match.shop={$nin:hidden.shops.filter(valid).map(x=>new mongoose.Types.ObjectId(x))};
    }
  }
  const term=String(req.query.q||'').trim().slice(0,60);
  if(term){
    const needle=new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'i');
    filter.$or=[{title:needle},{'biz.name':needle}];
  }
  const rows=await Clip.aggregate([{$match:match},...(shuffle?[
      {$set:{mixRank:{$toHashedIndexKey:{$concat:[req.query.mix,{$toString:'$_id'}]}}}},
      {$sort:{mixRank:1,_id:1}}
    ]:ranked?[
      {$set:{views:{$ifNull:['$views',0]}}},{$sort:{views:-1,_id:-1}}
    ]:[{$sort:{_id:-1}}]),
    {$lookup:{from:Shop.collection.name,localField:'shop',foreignField:'_id',as:'biz'}},
    {$unwind:'$biz'},{$match:filter},...(offset?[{$skip:offset}]:[]),{$limit:13}]);
  const items=rows.slice(0,12).map(c=>({
    ...view(c,c.biz,user,scope==='review'),
    ...(scope==='mine'&&ownsClip(c,c.biz,user)?{views:c.views||0}:{})
  }));
  res.json({items,next:rows.length>12?((shuffle||ranked)?String(offset+12):items.at(-1).id):null,...(scope==='mine'?{plus:await paid(shop),adminCommerce:await isAdminCommerceId(shop.owner),shop:shop.name,totalViews:totals[0]?.views||0,videoCount:totals[0]?.videos||0}:{})});
}));
router.get('/hidden',auth,member,route(async(req,res)=>{
  const h=await Hidden.findById(req.user.id).lean();
  res.json(await Shop.find({_id:{$in:h?.shops||[]}}).select('name').lean());
}));
router.put('/hidden/:shop',auth,member,route(async(req,res)=>{
  if(!valid(req.params.shop)||typeof req.body.hide!=='boolean')throw unavailable();
  const s=await Shop.findById(req.params.shop).select('owner').lean();
  if(!s||String(s.owner)===req.user.id)throw unavailable();
  await Hidden.updateOne({_id:req.user.id},{[req.body.hide?'$addToSet':'$pull']:{shops:req.params.shop}},{upsert:true});
  res.json({ok:true});
}));
const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:3900000,files:1,fields:6,fieldSize:512}}).single('clip');
router.post('/',auth,member,route(async(req,res)=>{
  const s=await shopOf(req.user.id);
  if(!await paid(s))throw error(403,'Necesitás una tienda activa con suscripción Plus vigente.');
  await new Promise((resolve,reject)=>upload(req,res,err=>err?reject(error(413,'El archivo supera el límite. Probá un video más corto.')):resolve()));
  const title=await checkTitle(req.body.title);
  if(req.body.terms!=='v1'||!req.file||!['video/mp4','video/webm'].includes(req.file.mimetype))throw error(400,'Seleccioná un video válido y aceptá las normas.');
  let bytes=req.file.buffer;
  const {batch,part,count}=req.body;
  let parts,uploadKey;
  const owner=String(req.user.id);
  if(batch!==undefined){
    if(!/^[a-f0-9]{32}$/.test(String(batch))||!/^([1-5])$/.test(count)||!/^\d$/.test(part)||+part>=+count)
      throw error(400,'Datos de carga inválidos.');
    uploadKey=owner+':'+batch;
    if(!uploadIndex)uploadIndex=Clip.collection.createIndex({uploadKey:1},{unique:true,sparse:true,name:'clip_upload_key'}).catch(e=>{uploadIndex=undefined;throw e});
    await uploadIndex;
    const existing=await Clip.findOne({uploadKey,owner,shop:s._id}).lean();
    if(existing)return res.json(view(existing,s,owner));
    parts=mongoose.connection.collection('rm_clip_parts');
    await parts.createIndex({expires:1},{expireAfterSeconds:0});
    const key=owner+'-'+batch+'-'+part;
    const match={owner,batch,count,mime:req.file.mimetype,expires:{$gt:new Date()}};
    if(+part<+count-1){
      await parts.replaceOne({_id:key},{_id:key,owner,batch,count,part,mime:req.file.mimetype,bytes,expires:new Date(Date.now()+900000)},{upsert:true});
      return res.json({received:+part});
    }
    const rows=await parts.find(match,{promoteBuffers:true}).sort({part:1}).toArray();
    if(rows.length!==+count-1||rows.some((r,i)=>+r.part!==i))throw error(409,'La carga se interrumpió. Volvé a publicar el video.');
    bytes=Buffer.concat([...rows.map(r=>Buffer.isBuffer(r.bytes)?r.bytes:Buffer.from(r.bytes.value(true))),bytes]);
  }
  if(!(bytes.toString('ascii',4,8)==='ftyp'||bytes.subarray(0,4).toString('hex')==='1a45dfa3'))throw error(422,'Formato de video no válido.');
  const result=await new Promise((resolve,reject)=>{
    cloud.uploader.upload_stream({resource_type:'video',type:'authenticated',folder:'rm-clips',format:'mp4',
      transformation:[{duration:90,width:540,height:960,crop:'pad',background:'rgb:142e46',video_codec:'h264',bit_rate:'750k'}]},
      (err,data)=>err?reject(err):resolve(data)).end(bytes);
  });
  let c;
  try{
    if(result.type!=='authenticated'||result.format!=='mp4'||result.width!==540||result.height!==960||!(result.duration>0&&result.duration<=90.1)||result.bytes>20000000)
      throw error(422,'No se pudo normalizar el video a 90 segundos. Probá otro archivo.');
    if(!await paid(await shopOf(req.user.id)))throw unavailable();
    c=await Clip.create({owner:req.user.id,shop:s._id,title,asset:result.public_id,duration:Math.min(90,Math.ceil(result.duration)),termsAt:new Date(),...(uploadKey?{uploadKey}:{})});
  }catch(e){
    // The DB response itself may have been lost after the write succeeded.
    if(uploadKey){
      const existing=await Clip.findOne({uploadKey,owner,shop:s._id}).lean();
      if(existing){
        if(existing.asset!==result.public_id)await removeAsset(result.public_id);
        return res.json(view(existing,s,owner));
      }
    }
    await removeAsset(result.public_id);
    throw e;
  }
  // Only clean up after the clip was durably created. A transient failure can
  // reuse all parts, and a lost response can return the existing clip.
  if(parts)try{await parts.deleteMany({owner,batch})}catch(e){console.warn('[videos] Limpieza de partes pendiente',e.name)}
  if(active(s) && c.status==='live'){
      try{
        const followers=await User.find({followingBusinesses:s._id,_id:{$ne:req.user.id}}).select('_id').lean();
        if(followers.length) await require('./pushRoute').notifyUsers(followers.map(u=>String(u._id)),{
          title:`Nuevo video de ${s.name}`,body:c.title,url:`/videos?v=${c._id}`,tag:`video-${c._id}`,type:'video'
        });
      }catch(e){ console.warn('[videos] No se pudo notificar a seguidores',e.name); }
    }
  res.status(201).json(view(c,s,req.user.id));
}));
async function lookup(id){
  if(!valid(id))throw unavailable();
  const c=await Clip.findById(id).lean();
  if(!c)throw unavailable();
  const s=await Shop.findById(c.shop).select(fields).lean();
  if(!s)throw unavailable();
  return {c,s};
}
router.post('/:id/view',optional,route(async(req,res)=>{
  const {c,s}=await lookup(req.params.id);
  if(c.status!=='live'||!active(s))throw unavailable();
  const key=viewerKey(c,req.user?.id,req.body?.guest);
  if(key && String(s.owner)!==req.user?.id){
    const locks=mongoose.connection.collection('rm_video_view_windows');
    viewIndex ||= locks.createIndex({expires:1},{expireAfterSeconds:0}).catch(e=>{viewIndex=null;throw e});
    await viewIndex;
    await recordView(Clip,locks,c,key);
  }
  res.json({ok:true});
}));
router.get('/:id/media',optional,route(async(req,res)=>{
  const {c,s}=await lookup(req.params.id);
  if(c.status==='deleted')throw unavailable();
  if(c.status==='paused'){
    if(!ownsClip(c,s,req.user?.id))throw unavailable();
  }else if(!active(s)||c.status!=='live'){
    if(!req.user?.id||req.user.role!=='admin'||!await User.exists({_id:req.user.id,role:'admin'}))throw unavailable();
  }
  const url=cloud.url(c.asset,{resource_type:'video',type:'authenticated',secure:true,sign_url:true,format:'mp4'});
  const headers={};
  if(req.headers.range&&/^bytes=\d+-\d*$/.test(req.headers.range))headers.Range=req.headers.range;
  const upstream=await fetch(url,{headers,signal:AbortSignal.timeout(60000)});
  if(!upstream.ok)return res.sendStatus(upstream.status===416?416:502);
  res.set('Content-Type','video/mp4').set('Accept-Ranges','bytes');
  if(upstream.headers.has('content-range'))res.set('Content-Range',upstream.headers.get('content-range'));
  res.status(upstream.status);
  await require('node:stream/promises').pipeline(require('node:stream').Readable.fromWeb(upstream.body),res);
}));
router.patch('/:id/pause',auth,member,route(async(req,res)=>{
  const {c,s}=await lookup(req.params.id);
  const {status,...result}=await changeVideoPause(Clip,c,s,req.user.id,req.body?.paused,await paid(s));
  res.status(status).json(result);
}));
router.patch('/:id',auth,member,route(async(req,res)=>{
  const title=await checkTitle(req.body.title);
  const s=await shopOf(req.user.id);
  if(!await paid(s)||!valid(req.params.id))throw unavailable();
  const r=await Clip.updateOne({_id:req.params.id,shop:s._id,owner:req.user.id,status:'live'},{$set:{title}});
  if(!r.matchedCount)throw unavailable();
  res.json({ok:true});
}));
router.delete('/:id',auth,member,route(async(req,res)=>{
  const {c,s}=await lookup(req.params.id);
  if(String(s.owner)!==req.user.id||String(c.owner)!==req.user.id)throw unavailable();
  await erase(c);res.json({ok:true});
}));
router.put('/:id/reaction',auth,member,route(async(req,res)=>{
  const {c,s}=await lookup(req.params.id);
  const {field,value}=req.body;
  if(!active(s)||c.status!=='live'||!['likes','saved'].includes(field)||typeof value!=='boolean')throw unavailable();
  const updated=await Clip.findOneAndUpdate({_id:c._id,status:'live'},{[value?'$addToSet':'$pull']:{[field]:req.user.id}},{new:true}).lean();
  if(!updated)throw unavailable();
  res.json(view(updated,s,req.user.id));
}));
router.post('/:id/report',auth,member,route(async(req,res)=>{
  const {c,s}=await lookup(req.params.id);
  if(String(s.owner)===req.user.id||!active(s))throw unavailable();
  const reason=req.body.reason;
  if(!['Engaño o fraude','Violencia o acoso','Contenido sexual','Derechos de autor','Spam','Otro'].includes(reason))throw error(400,'Elegí un motivo.');
  const result=await Clip.updateOne({_id:c._id,status:'live',reporters:{$ne:req.user.id}},
    {$set:{status:'review',reason,reportedAt:new Date()},$addToSet:{reporters:req.user.id}});
  if(!result.modifiedCount)throw error(409,'Ya se recibió la denuncia o el video no está disponible.');
  res.json({ok:true});
}));
router.post('/:id/moderate',auth,admin,route(async(req,res)=>{
  const {c,s}=await lookup(req.params.id);
  const action=req.body.action;
  if(!['review','deleted'].includes(c.status))throw unavailable();
  if(action==='delete')await erase(c);
  else if(action==='restore'&&c.status==='review'){
    await Clip.updateOne({_id:c._id,status:'review'},{$set:{status:'live'},$unset:{reason:1,reportedAt:1}});
  }else if(action==='block'){
    await Shop.updateOne({_id:s._id,blocked:{$ne:true}},{$set:{blocked:true,blockedReason:'Moderación de videos: '+(c.reason||'Incumplimiento'),appealStatus:'none',appealNote:null,appealAdminNote:null}});
  }else throw unavailable();
  res.json({ok:true});
}));
module.exports=router;


