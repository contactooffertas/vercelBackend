const TrackingEvent = require('../models/TrackingEvent');
const LeadProfile = require('../models/LeadProfile');
const Business = require('../models/businessModel');
const oid = v => typeof v === 'string' && /^[a-f0-9]{24}$/i.test(v);
const validId = v => typeof v === 'string' && /^[a-z0-9_-]{8,80}$/i.test(v);
const allowed = new Set(TrackingEvent.schema.path('event_name').enumValues);

exports.trackEvent = async (req,res) => {
  try {
    const { business_id, anonymous_id, session_id, event_name, properties:p = {}, consent } = req.body || {};
    if (consent !== 'stats-v1' || !validId(anonymous_id) || !validId(session_id) ||
      (business_id !== 'global' && !oid(business_id)) || !allowed.has(event_name) || !p)
      return res.status(400).json({ok:false});
    const seconds = Math.max(0,Math.min(3600,Math.floor(Number(p.seconds) || 0)));
    const properties = { consent, seconds, signedIn:p.signedIn===true };
    if (oid(p.product_id)) properties.product_id = p.product_id;
    if (['chat_click','whatsapp_click','add_to_cart','favorite','follow','rate','share'].includes(p.action)) properties.action=p.action;
    if (['google','facebook','instagram','whatsapp','tiktok','youtube','direct','other'].includes(p.source)) properties.source=p.source;
    const section = ['negocio','servicios','categoria','panel','profile','register','login','productos','buscar'].includes(p.section) ? p.section : '';
    const user_agent = /RosarioMarketAndroid/i.test(req.headers['user-agent']) ? 'RosarioMarketAndroid' :
      /Android|iPhone|Mobile/i.test(req.headers['user-agent']) ? 'Mobile' : 'Desktop';
    const key = { business_id, anonymous_id };
    const inc = { lead_score: ({product_view:10,product_click:20,lead_conversion:50,whatsapp_click:50})[event_name] || (event_name==='dwell_time' && seconds>30 ? 15 : 0) };
    if (event_name==='page_leave') inc.total_time_spent=seconds;
    if (properties.product_id && ['product_view','dwell_time'].includes(event_name)) {
      const field = event_name==='product_view' ? 'views' : 'seconds';
      inc['top_products.'+properties.product_id+'.'+field]=field==='views'?1:seconds;
    }
    const profile = await LeadProfile.findOneAndUpdate(key, {
      $setOnInsert:{first_seen:new Date(),total_sessions:1}, $set:{last_seen:new Date(),session_id}, $inc:inc
    },{upsert:true,new:true,setDefaultsOnInsert:false}).select('_id');
    await TrackingEvent.create({...key,profile_id:profile._id,session_id,event_name,properties,
      user_agent,url:'https://www.rosariomarket.com.ar/'+section});
    return res.json({ok:true});
  } catch { return res.status(503).json({ok:false}); }
};

exports.getLeadsByBusiness = async (req,res) => {
  try {
    const business_id=req.params.businessId;
    const owner=req.user?.id || req.user?._id;
    if (!oid(business_id) || !oid(owner) || !await Business.exists({_id:business_id,owner}))
      return res.status(403).json({message:'Acceso restringido al titular del negocio.'});
    const leads=await LeadProfile.find({business_id}).select('_id lead_score last_seen total_time_spent top_products')
      .sort({lead_score:-1,last_seen:-1}).limit(100).lean();
    const topProducts=await TrackingEvent.aggregate([
      {$match:{business_id,event_name:{$in:['product_view','dwell_time']},'properties.product_id':{$type:'string'}}},
      {$group:{_id:'$properties.product_id',totalViews:{$sum:{$cond:[{$eq:['$event_name','product_view']},1,0]}},
        totalSeconds:{$sum:'$properties.seconds'}}},{$sort:{totalViews:-1}},{$limit:10}
    ]);
    return res.set('Cache-Control','private, no-store').json({leads,topProducts});
  } catch { return res.status(500).json({message:'No se pudo consultar el informe.'}); }
};
