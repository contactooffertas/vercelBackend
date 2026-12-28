const router = require('express').Router();
const mongoose = require('mongoose');
const { randomBytes } = require('node:crypto');
const Product = require('../models/productoModel');
const { related } = require('../utils/wantedRelated');
const Business = require('../models/businessModel');
const Service = require('../models/serviceProviderModel');
const Category = require('../models/categoryModel');
const User = require('../models/userModel');
const { notifyUsers } = require('./pushRoute');
const { MARKET_CATEGORIES, categoryQueryValues } = require('../utils/categories');
const { deleteClosed, wantedPhoto, validId, check, clean, amount, area, recipients, view } = require('../utils/wanted');

const day = 86400000;
const business = {blocked:{$ne:true}, suspended:{$ne:true}};
const services = {active:true, blocked:false};
const {tradeOptions} = require('../utils/wantedTrades');
router.get('/shared/:token',async(req,res)=>{
  res.set({'Cache-Control':'private, no-store','X-Robots-Tag':'noindex'});
  const shareKey = req.params.token;
  check(/^[a-f0-9]{48}$/.test(shareKey),'Enlace no disponible.',404);
  const doc = await mongoose.connection.db.collection('wanted').findOne(
    {shareKey,closed:false,expires:{$gt:new Date()}},
    {projection:{_id:0,title:1,label:1,expires:1}});
  check(doc,'El aviso venció, se cerró o se desactivó el enlace.',404);
  res.json(doc);
});
let ready;
router.use(require('../middleware/authMiddleware'), async (req,res,next) => {
  try {
    res.set('Cache-Control','private, no-store');
    const uid = req.user.id;
    check(validId(uid) && await User.exists({_id:uid}), 'Iniciá sesión nuevamente.', 401);
    const db = mongoose.connection.db;
    req.box = db.collection('wanted');
    req.limits = db.collection('wanted_limits');
    ready ||= Promise.all([
      req.box.createIndex({shareKey:1},{unique:true,sparse:true}),
      req.box.createIndex({buyer:1,nonce:1},{unique:true}),
      req.box.createIndex({buyer:1,updated:-1}), req.box.createIndex({to:1,updated:-1}),
      req.box.createIndex({unread:1}), req.box.createIndex({purge:1},{expireAfterSeconds:0}),
      req.limits.createIndex({purge:1},{expireAfterSeconds:0})
    ]).catch(err => {ready = undefined; throw err;});
    await ready;
    req.uid = uid;
    req.access = {$or:[{buyer:uid},{to:uid}]};
    next();
  } catch (err) { next(err); }
});
async function limit(req, kind, period, max) {
  const key = kind + ':' + req.uid + ':' + Math.floor(Date.now()/period);
  const entry = await req.limits.findOneAndUpdate({_id:key},
    {$inc:{n:1},$setOnInsert:{purge:new Date(Date.now()+period*2)}},
    {upsert:true,returnDocument:'after', includeResultMetadata:false});
  check(entry.n <= max,'Alcanzaste el límite de envíos. Probá más tarde.',429);
}
async function push(ids, id, title, body, reply) {
  // The durable inbox is authoritative even if a device is offline.
  try {
    await notifyUsers(ids,{title,body,url:'/busquedas?id='+id,tag:'wanted-'+id+(reply?'-'+reply.seller:''),type:'wanted',reply});
  } catch { console.warn('No se pudo enviar push de búsqueda', id); }
}
async function options() {
  const [cats,trades] = await Promise.all([
    Category.find({active:true}).select('slug name').sort({order:1}).lean(),
    Service.distinct('trades',services)
  ]);
  const list = cats.length ? cats : MARKET_CATEGORIES.map(slug=>({slug,name:slug}));
  return [
    ...list.filter(c=>c.slug!=='supermercado').map(c=>({key:'b:'+c.slug,label:c.name})),
    {key:'b:supermercado',label:'Supermercado'},
    ...tradeOptions(trades)
  ];
}
function categoriesFor(slug) {
  const cats = categoryQueryValues(slug);
  if (slug==='alimentos') cats.push('supermercado');
  return cats;
}
router.get('/options',async(req,res)=>res.json(await options()));
router.get('/count',async(req,res)=>res.json({count:await req.box.countDocuments({unread:req.uid})}));
router.get('/',async(req,res)=>{
  const skip = Number(req.query.skip || 0);
  check(Number.isSafeInteger(skip) && skip>=0 && skip<=100000,'Página inválida.');
  // Never load conversation bodies for an inbox page.
  const rows = await req.box.aggregate([
    {$match:req.access}, {$sort:{updated:-1,_id:-1}}, {$skip:skip}, {$limit:21},
    {$project:{photo:1,title:1,label:1,expires:1,closed:1,updated:1,
      mine:{$eq:['$buyer',req.uid]}, unread:{$in:[req.uid,'$unread']},
      count:{$cond:[{$eq:['$buyer',req.uid]},{$size:'$to'},'$$REMOVE']},
      replies:{$cond:[{$eq:['$buyer',req.uid]},{$size:{$objectToArray:'$threads'}},
        {$cond:[{$isArray:'$threads.'+req.uid},1,0]}]}
    }}
  ]).toArray();
  res.json({more:rows.length>20,items:rows.slice(0,20).map(d=>{
    return {...d,open:!d.closed && d.expires>new Date()};
  })});
});
router.post('/',async(req,res)=>{
  const input = req.body || {};
  const nonce = clean(input.nonce,16,64);
  check(/^[a-zA-Z0-9-]+$/.test(nonce),'Identificador inválido.');
  const previous = await req.box.findOne({buyer:req.uid,nonce},{projection:{to:1}});
  if (previous) return res.json({_id:previous._id,count:previous.to.length});
  const photo = wantedPhoto(input.photo);
  const title = clean(input.title,4,100);
  const description = clean(input.description || '',0,500);
  const budget = amount(input.budget);
  const geo = area(input);
  check([6,24,48,72].includes(input.hours),'Elegí un plazo válido.');
  const option = (await options()).find(o=>o.key===input.key);
  check(option,'Seleccioná un rubro disponible.');
  const service = option.key.startsWith('s:');
  const slug = option.key.slice(2);
  const cats = categoriesFor(slug);
  const rows = await (service
    ? Service.find({...services,...geo,trades:{$in:option.aliases}}).select('owner displayName')
    : Business.find({...business,...geo,categories:{$in:cats}}).select('owner name')).lean();
  const names = recipients(rows,req.uid);
  check(service || names.size,'No hay destinatarios para ese rubro y zona. Probá ampliar el radio.',422);
  await limit(req,'publish',day,5);
  const created = new Date();
  const expires = new Date(Date.now()+input.hours*3600000);
  const to = [...names.keys()];
  const _id = randomBytes(12).toString('hex');
  // Only the exact storefronts matched at publication, never the buyer's coordinates.
  const profiles = rows.filter(row=>names.has(String(row.owner))).map(row=>String(row._id));
  await req.box.insertOne({_id,slug,profiles,nonce,buyer:req.uid,to,names:Object.fromEntries(names),service,
    photo,title,description,budget,label:option.label,km:input.km||0,created,updated:created,
    expires,purge:new Date(+expires+30*day),threads:{},unread:to,closed:false});
  if(to.length) await push(to,_id,'Nuevo pedido · '+option.label,'Abrí el aviso para enviar una propuesta.');
  res.status(201).json({_id,count:to.length});
});
router.param('id',(req,res,next,id)=>{
  check(validId(id),'Aviso no disponible.',404);
  req.match = {...req.access,_id:id};
  next();
});
// Load separately so chat polling does not re-run product matching.
router.get('/:id/related',async(req,res)=>{
  const doc = await req.box.findOne({_id:req.params.id,buyer:req.uid},
    {projection:{buyer:1,to:1,service:1,profiles:1,slug:1,title:1,description:1}});
  check(doc,'Aviso no disponible.',404);
  const scope = {owner:{$in:doc.to}};
  if (doc.profiles) scope._id = {$in:doc.profiles};
  if (doc.service) {
    if (doc.slug) {
      const choices = tradeOptions([doc.slug,...await Service.distinct('trades',{...scope,...services})]);
      scope.trades = {$in:choices.find(o=>o.aliases.includes(doc.slug))?.aliases || [doc.slug]};
    }
    const profiles = await Service.find({...scope,...services}).select('owner displayName headline').lean();
    return res.json(related(doc,profiles,[]));
  }
  if (doc.slug) scope.categories = {$in:categoriesFor(doc.slug)};
  const profiles = await Business.find({...scope,...business}).select('owner name').lean();
  const products = await Product.find({paused:{$ne:true},businessId:{$in:profiles.map(p=>p._id)},
    blocked:{$ne:true},underReview:{$ne:true},stock:{$gt:0}})
    .select('businessId name').lean();
  res.json(related(doc,profiles,products));
});
router.get('/:id',async(req,res)=>{
  const doc = await req.box.findOne(req.match);
  check(doc,'Aviso no disponible.',404);
  res.json(view(doc,req.uid));
});
router.post('/:id/share',async(req,res)=>{
  const enabled = req.body?.enabled;
  check(typeof enabled==='boolean','Indicá si querés compartir el aviso.');
  const result = await req.box.updateOne(
    {_id:req.params.id,buyer:req.uid,closed:false,expires:{$gt:new Date()}},
    enabled ? [{$set:{shareKey:{$ifNull:['$shareKey',randomBytes(24).toString('hex')]}}}]
      : {$unset:{shareKey:''}});
  check(result.matchedCount,'Aviso no disponible.',404);
  res.json({ok:true});
});
router.post('/:id/read',async(req,res)=>{
  const updated = new Date(req.body?.updated);
  check(Number.isFinite(+updated),'Fecha inválida.');
  await req.box.updateOne({...req.match,updated},{$pull:{unread:req.uid}});
  res.json({ok:true});
});
router.post('/:id/delete',async(req,res)=>{
  check(req.body?.confirm===true,'Confirmá el borrado del aviso.');
  await deleteClosed(req.box,req.params.id,req.uid);
  res.json({ok:true});
});
router.post('/:id/close',async(req,res)=>{
  const result = await req.box.updateOne({_id:req.params.id,buyer:req.uid,closed:false},
    {$set:{closed:true,updated:new Date(),unread:[]}});
  check(result.modifiedCount,'No se pudo cerrar este aviso.',409);
  res.json({ok:true});
});
router.post('/:id/messages',async(req,res)=>{
  const doc = await req.box.findOne(req.match);
  check(doc,'Aviso no disponible.',404);
  if(req.body?.replyAs) check(req.body.replyAs===req.uid,'Cambió la sesión.',403);
  const mine = doc.buyer===req.uid;
  const seller = mine ? req.body?.seller : req.uid;
  check(validId(seller) && doc.to.includes(seller) && (!mine || doc.threads[seller]?.length),
    'Conversación no disponible.',403);
  const active = doc.service ? Service.exists({...services,owner:seller}) : Business.exists({...business,owner:seller});
  check(await active,'Este perfil ya no está disponible.',403);
  const text = clean(req.body?.text,1,600);
  const price = mine ? null : amount(req.body.price);
  const key = 'threads.'+seller;
  const nonce = clean(req.body.nonce, 16, 64);
  check(/^[a-zA-Z0-9-]+$/.test(nonce),'Identificador inválido.');
  if (doc.threads[seller]?.some(m=>m.nonce===nonce && m.mine===mine)) return res.json({ok:true});
  const target = mine ? seller : doc.buyer;
  await limit(req,'chat',60000,12);
  const at = new Date();
  const result = await req.box.updateOne({...req.match,closed:false,expires:{$gt:at},
    [key+'.99']:{$exists:false},[key]:{$not:{$elemMatch:{nonce,mine}}}},{$push:{[key]:{mine,text,price,at,nonce}},
    $set:{updated:at},$addToSet:{unread:target}});
  check(result.modifiedCount,'Aviso cerrado, vencido o con 100 mensajes en esta conversación.',409);
  await push([target],doc._id,mine?'El cliente respondió':'Respuesta de '+doc.names[seller],
    'Tenés un mensaje privado en Estoy buscando.', {
      seller, wantedId:doc._id, recipient:target,
      preview:(price?'$'+price.toLocaleString('es-AR')+' · ':'')+Array.from(text).slice(0,220).join('')
    });
  res.status(201).json({ok:true});
});
router.use((err,req,res,next)=>{
  if (!err.publicStatus) console.error('wanted',err.name,err.code);
  res.status(err.publicStatus || 500).json({message:err.publicStatus ? err.message : 'No pudimos procesar el aviso.'});
});
module.exports = router;
