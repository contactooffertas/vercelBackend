const mongoose = require('mongoose');
const TrackingEvent = require('../models/TrackingEvent');
const totals = () => mongoose.connection.db.collection('cookie_decisions_daily');
const localDay = date => new Date(date.getTime()-10800000).toISOString().slice(0,10);
exports.record = async (req,res)=>{
  const value=req.body?.choice;
  if (!['yes','no'].includes(value) || !req.is('application/json')) return res.sendStatus(400);
  if (!['https://www.rosariomarket.com.ar','https://rosariomarket.com.ar'].includes(req.get('Origin'))) return res.sendStatus(403);
  try {
    await totals().updateOne({_id:localDay(new Date())},{$inc:{[value]:1}},{upsert:true});
    res.sendStatus(204);
  } catch {res.sendStatus(503)}
};
exports.report = async (req,res)=>{
  try {
    const days=[1,7,30,90,180].includes(Number(req.query.days))?Number(req.query.days):30;
    const first=localDay(new Date(Date.now()-(days-1)*86400000));
    const since=new Date(first+'T00:00:00-03:00');
    const [choices,activity] = await Promise.all([
      totals().find({_id:{$gte:first}}).sort({_id:-1}).toArray(),
      TrackingEvent.aggregate([
        {$match:{createdAt:{$gte:since},'properties.consent':'stats-v1'}},
        {$group:{_id:'$anonymous_id',events:{$sum:1},last:{$max:'$createdAt'},
          pages:{$sum:{$cond:[{$eq:['$event_name','page_enter']},1,0]}},
          app:{$max:{$cond:[{$eq:['$user_agent','RosarioMarketAndroid']},1,0]}}}},
        {$group:{_id:null,browsers:{$sum:1},events:{$sum:'$events'},last:{$max:'$last'},pages:{$sum:'$pages'},app:{$sum:'$app'}}}
      ])
    ]);
    const sum=key=>choices.reduce((total,row)=>total+(row[key]||0),0);
    res.set('Cache-Control','private, no-store').json({days,yes:sum('yes'),no:sum('no'),
      choices:choices.map(r=>({date:r._id,yes:r.yes||0,no:r.no||0})),
      browsers:0,pages:0,events:0,app:0,...activity[0]});
  } catch { res.status(503).json({message:'No se pudieron consultar las métricas de cookies.'}) }
};
