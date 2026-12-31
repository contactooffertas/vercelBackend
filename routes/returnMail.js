const router = require('express').Router();
const crypto = require('node:crypto');
const User = require('../models/userModel');
const Mail = require('../models/ReturnMail');
const send = require('../utils/sendMail');
const auth = require('../middleware/authMiddleware');
const allowed = require('../utils/returnJob');
const day = 86400000;
const web = 'https://www.rosariomarket.com.ar';
const api = 'https://new-backend-lovat.vercel.app/api/return-mail';
const digest = data => crypto.createHmac('sha256',process.env.JWT_SECRET).update('return-v1:'+data).digest('hex');
const account = id=>User.findOne({_id:id,verified:true,blocked:{$ne:true}}).select('email').lean();
const eligible = () => ({enabled:true,version:'v1',claimedAt:null,consentAt:{$lte:new Date(Date.now()-30*day)},lastActive:{$lte:new Date(Date.now()-30*day)}});
const error = (res,status,message)=>res.status(status).json({message});
router.use((req,res,next)=>{res.set('Cache-Control','private, no-store');next();});

router.post('/run',async(req,res)=>{
  if (!await allowed(req.headers.authorization)) return res.sendStatus(403);
  // Reuse the existing authenticated daily schedule; pricing runs independently.
  require('../utils/courierPricing').kickPricing();
  const jobs=await Mail.find(eligible()).sort({lastActive:1}).limit(5).lean();
  const totals={accepted:0,failed:0,processed:jobs.length};
  await Promise.all(jobs.map(async row=>{
    const user=await account(row._id);
    if (!user?.email || digest(user.email)!==row.addressKey) {
      await Mail.updateOne({_id:row._id,addressKey:row.addressKey},{$set:{enabled:false,stoppedAt:new Date()}});
      return;
    }
    const token=crypto.randomBytes(32).toString('hex');
    const claim=await Mail.findOneAndUpdate({...eligible(),_id:row._id,addressKey:row.addressKey},
      {$set:{claimedAt:new Date(),stopKey:digest(token)}},{new:true});
    if (!claim) return;
    const url=api+'/stop/'+token;
    const notice="Ley 25.326, art. 27, inc. 3. 3. El titular podrá en cualquier momento solicitar el retiro o bloqueo de su nombre de los bancos de datos a los que se refiere el presente artículo.\nDecreto 1558/01, anexo I, art. 27. El retiro podrá ser total o parcial, bloqueando exclusivamente, a requerimiento del titular, el uso de alguno o algunos de los medios de comunicación en particular, como el correo, el teléfono, el correo electrónico u otros. En toda comunicación con fines de publicidad que se realice por correo, teléfono, correo electrónico, Internet u otro medio a distancia a conocer, se deberá indicar, en forma expresa y destacada, la posibilidad del titular del dato de solicitar el retiro o bloqueo, total o parcial, de su nombre de la base de datos. A pedido del interesado, se deberá informar el nombre del responsable o usuario del banco de datos que proveyó la información.";
    const body='Hace un tiempo que no visitás Rosario Market. Cuando quieras, volvé a descubrir productos y ofertas de negocios de Rosario.';
    const rights='Recibís esta única invitación porque la confirmaste en tu perfil. Podés solicitar el retiro o bloqueo total o parcial de tus datos para publicidad a contacto.offertas@gmail.com.';
    try {
      if (!await Mail.exists({_id:row._id,enabled:true,stopKey:digest(token)}) || !await User.exists({_id:row._id,verified:true,email:user.email,blocked:{$ne:true}})) return;
      const info=await send(user.email,'Publicidad · Volvé a Rosario Market',
        [body,web,rights,'Dar de baja: '+url,notice].join('\n\n'),
        '<div style="max-width:530px;margin:auto;color:#152c43;font:16px/1.6 Arial;border-top:5px solid #f97316;padding:20px"><strong>Rosario Market</strong><h2>¿Qué hay de nuevo en tu barrio?</h2><p>'+body+'</p><p><a href="'+web+'">Visitar Rosario Market</a></p><p><a href="'+url+'"><strong>Dar de baja las invitaciones</strong></a></p><p>'+rights+'</p><small>'+notice+'</small></div>',url);
      if(!info?.accepted?.length)throw Error('not accepted');
      totals.accepted++;
      await Mail.updateOne({_id:row._id},{$set:{sentAt:new Date(),enabled:false}});
    } catch {
      totals.failed++;
      await Mail.updateOne({_id:row._id},{$set:{failedAt:new Date(),enabled:false}});
    }
  }));
  res.json(totals);
});
router.get('/stop/:token',(req,res)=>{
  if(!/^[a-f0-9]{64}$/.test(req.params.token))return res.sendStatus(400);
  res.set('Referrer-Policy','no-referrer').type('html').send('<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Rosario Market</title><main style="font:18px system-ui;max-width:35rem;margin:auto;padding:24px"><h1>Rosario Market</h1><p>Esta baja afecta solo a las invitaciones. Vas a seguir recibiendo los mensajes necesarios para tu cuenta.</p><form method="post"><button style="padding:14px">Confirmar baja</button></form></main></html>');
});
router.post('/stop/:token',async(req,res)=>{
  if(!/^[a-f0-9]{64}$/.test(req.params.token))return res.sendStatus(400);
  await Mail.updateOne({stopKey:digest(req.params.token)},{$set:{enabled:false,stoppedAt:new Date()},$unset:{challenge:1,stopKey:1}});
  res.type('text').send('Rosario Market · Baja procesada. No recibirás más invitaciones de regreso.');
});
router.use(auth);
router.post('/activity',async(req,res)=>{
  await Mail.updateOne({_id:req.user.id,enabled:true,claimedAt:null},{$max:{lastActive:new Date()}});
  res.sendStatus(204);
});
router.get('/',async(req,res)=>{
  const row=await Mail.findById(req.user.id).lean();
  res.json({enabled:!!row?.enabled,used:!!row?.claimedAt,pending:!!row?.challenge && row.expires>Date.now()});
});
router.post('/cancel',async(req,res)=>{
  await Mail.updateOne({_id:req.user.id},{$set:{enabled:false,stoppedAt:new Date()},$unset:{challenge:1}});
  res.json({ok:true});
});
router.post('/request',async(req,res)=>{
  const user=await account(req.user.id);
  if (!user?.email || !/^[^\s,;<>@"]+@[^\s,;<>@"]+\.[^\s,;<>@"]+$/.test(user.email))return error(res,403,'Necesitás una cuenta con correo verificado.');
  const key=digest(user.email);
  if (await Mail.exists({addressKey:key,requestedAt:{$gt:new Date(Date.now()-600000)}}))return error(res,429,'Esperá 10 minutos para solicitar otro código.');
  const code=String(crypto.randomInt(100000,1000000));
  try {
    const reserved=await Mail.findOneAndUpdate({_id:user._id,claimedAt:null,enabled:{$ne:true},
      $or:[{requestedAt:null},{requestedAt:{$lt:new Date(Date.now()-600000)}}]},
      {$set:{addressKey:key,challenge:digest(key+code),requestedAt:new Date(),expires:new Date(Date.now()+600000),attempts:0}},
      {upsert:true,new:true});
    if(!reserved)throw Error();
    const msg='Tu código para activar una única invitación tras 30 días sin actividad en Rosario Market es '+code+'. Vence en 10 minutos. Si no lo pediste, ignorá este mensaje. Sin confirmación no se activa el envío.';
    await send(user.email,'Rosario Market · Confirmá tu preferencia de correo',msg,'<p>'+msg+'</p>');
    res.json({ok:true});
  } catch(e) {
    return error(res,e.code===11000?429:503,e.code===11000?'Ya hay una solicitud. Esperá 10 minutos para pedir otro código.':'No se pudo enviar el código.');
  }
});
router.post('/confirm',async(req,res)=>{
  const user=await account(req.user.id);
  const code=req.body?.code;
  if(!user?.email || typeof code!=='string'||!/^\d{6}$/.test(code))return error(res,400,'Ingresá los seis números.');
  const key=digest(user.email);
  const filter={_id:user._id,claimedAt:null,addressKey:key,expires:{$gt:new Date()},attempts:{$lt:5},challenge:{$exists:true}};
  const row=await Mail.findOneAndUpdate(filter,{$inc:{attempts:1}});
  if(!row||row.challenge!==digest(key+code))return error(res,400,'Código incorrecto o vencido.');
  const result=await Mail.updateOne({_id:user._id,challenge:row.challenge,claimedAt:null},
    {$set:{consentAt:new Date(),lastActive:new Date(),enabled:true,version:'v1'},$unset:{challenge:1,stoppedAt:1}});
  if(!result.matchedCount)return error(res,409,'La solicitud ya no está activa.');
  res.json({ok:true});
});
module.exports=router;
