'use strict';
const mongoose=require('mongoose'),{Courier,Evidence,Job,Payment,Incident,DeliveryProof}=require('../models/courierModels'),R=require('./courierRules');
const seriousJobs=profile=>({courier:profile,...R.seriousPending});
async function blockers(profile,session){
 const withSession=q=>session?q.session(session):q;
 const trip=await withSession(Job.exists({activeCourier:profile}));
 const job=await withSession(Job.exists(seriousJobs(profile)));
 const incident=await withSession(Incident.exists({courier:profile,status:'pending',severity:'serious'}));
 return {activeTrip:!!trip,seriousReport:!!(job||incident)};
}
// Profiles permanently removed by administration keep only keyed identifiers and an audit reference.
async function retire(profileId,{adminId=null,note='',permanent=false}={}){
 const session=await mongoose.startSession();let removed;
 try{await session.withTransaction(async()=>{
  const p=await Courier.findById(profileId).session(session).lean();if(!p)throw R.fail(404,'Inscripción no encontrada.');
  if(p.status==='removed'){removed={permanent:true,owner:p.owner};return;}
  const locked=await Courier.updateOne({_id:p._id,assignmentVersion:p.assignmentVersion},{$inc:{assignmentVersion:1}},{session});if(!locked.matchedCount)throw R.fail(409,'El perfil cambió. Actualizá e intentá de nuevo.');
  const reasons=await blockers(p._id,session);
  if(reasons.activeTrip)throw R.fail(409,'Finalizá o resolvé el viaje activo antes de dar de baja el perfil.');
  if(!adminId&&reasons.seriousReport)throw R.fail(409,'Tenés un reporte grave pendiente. Contactá a administración para resolverlo antes de eliminar el perfil.');
  const keep=permanent||p.status==='banned';
  await Evidence.deleteMany({courier:p._id},{session});
  await Payment.deleteMany({courier:p._id},{session});
  await Job.updateMany({candidates:p._id},{$pull:{candidates:p._id,counteroffers:{courier:p._id}}},{session});
  const deliveryIds=await Job.find({courier:p._id}).distinct('_id').session(session);
  await DeliveryProof.deleteMany({job:{$in:deliveryIds}},{session});
  await Job.updateMany({courier:p._id},{$unset:{courierOwner:1,pickup:1,destination:1,pickupPoint:1,routePlan:1,routePlanAt:1,routeAttemptAt:1,tracking:1,trackingAt:1,nearPickupAt:1,nearDeliveryAt:1}},{session});
  if(keep)await Courier.updateOne({_id:p._id},{$set:{status:'removed',displayName:'Identidad dada de baja',available:false,shareIdentity:false,retiredAt:new Date(),...(adminId?{reviewer:adminId,reviewedAt:new Date(),reviewNote:note}:{})},$unset:{identity:1,phone:1,vehicleDescription:1,bio:1,position:1,lastSeen:1,availabilityToken:1,paymentReference:1,paidUntil:1,approvedUntil:1,consentedAt:1}},{session});
  else await Courier.deleteOne({_id:p._id},{session});
  removed={permanent:keep,owner:p.owner};
 });}finally{await session.endSession();}
 return removed;
}
module.exports={blockers,retire};
