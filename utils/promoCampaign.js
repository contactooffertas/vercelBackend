const mongoose=require('mongoose');
const Campaign=require('../models/promoCampaignModel');
const Product=require('../models/productoModel');
const Business=require('../models/businessModel');
const {DAY,editable,error,offer,nextState,hasAccepted,resumeDates,validateStart,TERMS_VERSION,publicStage,hasExpired}=require('./promoRules');
const {validateVisuals,editCampaignFields}=require('./promoAdminRules');
async function transaction(fn) {
  return mongoose.connection.transaction(fn);
}
// All price changes and state changes commit together; no timer lives in the browser.
async function advance(c,s,now=Date.now()) {
  if(!c) return c;
  const state=nextState(c,now,c.entries.length);
  // Backfill only the currently relevant public stage for a previously created campaign.
  const stage=publicStage({...c.toObject(),status:state});
  const missing=stage&&!c.notices.some(n=>n.stage===stage);
  if(missing)c.notices.push({stage,done:false});
  if(state===c.status){if(missing)await c.save({session:s});return c;}
  if(state==='COUNTDOWN_24H'){
    c.countdown_started_at=new Date(now);
    c.live_starts_at=new Date(now+DAY);
    c.notices.push({stage:state,done:false});
  }
  if(state==='LIVE'&&!c.test)await applyLive(c,s);
  if(state==='ENDED'){
    if(!c.test)await restorePrices(c,s,true,c.status==='LIVE');
    c.slot=undefined;
    c.pausedAt=undefined;
  }
  c.status=state;
  await c.save({session:s});
  return c;
}
async function applyLive(c,s){
    const valid=[];
    for(const entry of c.entries){
      const p=await Product.findOne({_id:entry.product,promoReservation:c._id}).session(s);
      const b=await Business.exists({_id:entry.business,blocked:{$ne:true},suspended:{$ne:true}}).session(s);
      if(!p||!b||p.blocked||p.paused||p.underReview){
        if(p) await Product.updateOne({_id:p._id,promoReservation:c._id},{$unset:{promoReservation:1},$inc:{__v:1}},{session:s});
        continue;
      }
      await Product.updateOne({_id:p._id,promoReservation:c._id},{$set:{
        price:entry.reference,originalPrice:entry.reference,discount:entry.discount,
        promoLive:c.type
      },$inc:{__v:1}},{session:s});
      valid.push(entry);
    }
    c.entries=valid;
  }
async function restorePrices(c,s,unlock,restore){
  for(const entry of c.entries){
    const update={$unset:{promoLive:1},$inc:{__v:1}};
    if(unlock)update.$unset.promoReservation=1;
    if(restore){
      const original=entry.original.toObject?entry.original.toObject():entry.original;
      update.$set={};
      for(const k of ['price','originalPrice','discount']){
        if(original[k]===undefined)update.$unset[k]=1;
        else update.$set[k]=original[k];
      }
    }
    await Product.updateOne({_id:entry.product,promoReservation:c._id},update,{session:s});
  }
}
async function control(userId,id,action){
  await refresh();
  return transaction(async s=>{
    const c=await Campaign.findOne({_id:id,slot:'real',test:false}).session(s);
    if(!c)throw error(404,'No hay campaña real activa.');
    const now=Date.now();
    if(hasExpired(c,now))return advance(c,s,now);
    if(action==='pause'){
      if(c.pausedAt)return c;
      if(c.status==='LIVE')await restorePrices(c,s,false,true);
      c.pausedAt=new Date(now);
    }else if(action==='resume'){
      if(!c.pausedAt)return c;
      resumeDates(c);
      if(c.status==='LIVE')await applyLive(c,s);
    }else if(action==='end'){
      c.pausedAt=undefined;c.ends_at=new Date(now);
    }else throw error(400,'Acción inválida.');
    c.controls.push({action,at:new Date(now),by:userId});
    await c.save({session:s});
    return advance(c,s,now);
  });
}
async function acceptCampaign(userId,id,termsVersion){
  await refresh();
  return transaction(async s=>{
    const c=await Campaign.findOne({_id:id,slot:'real',test:false}).session(s);
    if(!c||c.pausedAt||hasExpired(c)||!editable(c.status))throw error(409,'La convocatoria no está abierta.');
    const b=await Business.findOne({owner:userId,blocked:{$ne:true},suspended:{$ne:true}}).session(s);
    if(!b)throw error(403,'Solo pueden participar comercios habilitados.');
    if(!hasAccepted(c,userId,b._id)){
      if(termsVersion!==TERMS_VERSION)throw error(400,'Leé y aceptá las condiciones de participación vigentes.');
      c.participants.push({business:b._id,owner:userId,acceptedAt:new Date(),termsVersion});
      await c.save({session:s});
    }
    return c;
  });
}
async function refresh(slot='real'){
  let queued=false;
  const result=await transaction(async s=>{
    const c=await Campaign.findOne({slot}).session(s);
    const before=c?.notices.length||0;
    const updated=await advance(c,s);
    queued=slot==='real'&&!!updated&&updated.notices.length>before;
    return updated;
  });
  // When a request detects a due transition, start sending now, not only on the next cron.
  if(queued){
    const pending=require('./promoNotice').dispatch().catch(e=>console.warn('[promo] dispatch',e.message));
    try{require('@vercel/functions').waitUntil(pending);}catch{}
  }
  return result;
}
async function start(userId,{type,ends_at,min_products_trigger=10,test=false,visuals}){
  const end=validateStart({type,ends_at,min_products_trigger});
  const selected=validateVisuals(visuals,type);
  if(!test&&!process.env.CRON_SECRET)throw error(503,'Configurá el servicio de ejecución automática antes de activar una campaña real.');
  await Campaign.init();
  await refresh(test?'test':'real');
  return Campaign.create({type,status:'RECRUITING',slot:test?'test':'real',test,createdBy:userId,min_products_trigger,visuals:selected,ends_at:new Date(end),notices:test?[]:[{stage:'RECRUITING',done:false},{stage:'PUBLIC_UPCOMING',done:false}]});
}
async function editCampaign(userId,id,body){
  await refresh();await refresh('test');
  return transaction(async s=>{
    const c=await Campaign.findOne({_id:id,archivedAt:{$exists:false}}).session(s);
    if(!c||c.test&&String(c.createdBy)!==String(userId))throw error(404,'Campaña no disponible.');
    const now=Date.now();
    // Recheck the persisted status after taking the transaction snapshot.
    const patch=editCampaignFields(c,body,now);
    c.set(patch);
    c.controls.push({action:'edit',at:new Date(now),by:userId});
    await c.save({session:s});
    return advance(c,s,now);
  });
}
async function archiveCampaign(userId,id,restore=false){
  await refresh();
  return transaction(async s=>{
    const c=await Campaign.findOne({_id:id,test:false}).session(s);
    if(!c)throw error(404,'Campaña no encontrada.');
    const now=Date.now();
    if(restore){
      if(!c.archivedAt||c.status!=='ENDED')throw error(409,'Solo se restauran registros finalizados.');
      c.archivedAt=undefined;
    }else{
      if(c.archivedAt)return c;
      // Restore prices and unlock all products in the same transaction as archive.
      if(c.status!=='ENDED'){
        c.pausedAt=undefined;c.ends_at=new Date(now);
        await advance(c,s,now);
        if(c.status!=='ENDED')throw error(409,'No se pudo finalizar la campaña.');
      }
      c.archivedAt=new Date(now);
    }
    c.controls.push({action:restore?'restore':'archive',at:new Date(now),by:userId});
    await c.save({session:s});
    return c;
  });
}
async function changeEntry(userId,id,action,discount,slot='real'){
  // Refresh outside transaction so a failed mutation never rolls back a due transition.
  await refresh(slot);
  return transaction(async s=>{
    const c=await Campaign.findOne({slot}).session(s);
    if(!c) throw error(404,'No hay campaña activa.');
    if(hasExpired(c))throw error(409,'La campaña terminó.');
    if(c.pausedAt)throw error(423,'La campaña está pausada.');
    if(c.test&&String(c.createdBy)!==String(userId)) throw error(403,'Prueba privada.');
    const p=await Product.findById(id).session(s);
    const b=p&&await Business.findOne({_id:p.businessId,owner:userId,blocked:{$ne:true},suspended:{$ne:true}}).session(s);
    if(!p||!b) throw error(404,'Producto propio no encontrado.');
    if(!c.test&&!hasAccepted(c,userId,b._id))throw error(403,'Aceptá la invitación antes de adherir productos.');
    if(!c.test&&!c.participants.some(e=>String(e.business)===String(b._id)&&String(e.owner)===String(userId)))c.participants.push({business:b._id,owner:userId,acceptedAt:new Date()});
    const i=c.entries.findIndex(e=>String(e.product)===String(id));
    if(c.status==='LIVE'){
      if(action!=='stock'||i<0) throw error(423,'Evento activo: solo podés marcar sin stock.');
      if(!c.test) await Product.updateOne({_id:id,promoReservation:c._id},{$set:{stock:0},$inc:{__v:1}},{session:s});
      c.entries[i].soldOut=true;
    }else{
      if(!editable(c.status)) throw error(409,'La campaña no admite cambios.');
      if(action==='remove'){
        if(i<0) throw error(404,'No adherido.');
        c.entries.splice(i,1);
        if(!c.test) await Product.updateOne({_id:id,promoReservation:c._id},{$unset:{promoReservation:1},$inc:{__v:1}},{session:s});
      }else if(action==='add'){
        if(i>=0) throw error(409,'Quitá el producto antes de cambiar su descuento.');
        if(c.entries.length>=500) throw error(409,'Se alcanzó la capacidad de esta campaña.');
        const pricing=offer(p,discount);
        if(!c.test){
          const locked=await Product.updateOne({_id:id,promoReservation:{$exists:false},__v:p.__v},{$set:{promoReservation:c._id},$inc:{__v:1}},{session:s});
          if(!locked.modifiedCount) throw error(409,'El producto cambió o ya pertenece a un evento.');
        }
        c.entries.push({product:p._id,owner:userId,business:b._id,name:p.name,image:p.image,...pricing,original:{price:p.price,originalPrice:p.originalPrice,discount:p.discount||0}});
      }else throw error(400,'Acción inválida.');
    }
    await c.save({session:s});
    return advance(c,s);
  });
}
async function testAction(userId,action){
  return transaction(async s=>{
    const c=await Campaign.findOne({slot:'test',createdBy:userId}).session(s);
    if(!c) throw error(404,'No hay prueba activa.');
    if(action==='stop'){c.ends_at=new Date();return advance(c,s);}
    if(action==='near-start'&&c.status==='COUNTDOWN_24H'){
      const now=Date.now();c.live_starts_at=new Date(Math.min(+c.live_starts_at,now+90*60000));c.countdown_started_at=new Date(+c.live_starts_at-DAY);
      await c.save({session:s});return c;
    }
    if(action==='near-end'&&c.status==='LIVE'){
      c.ends_at=new Date(Math.min(+c.ends_at,Date.now()+90*60000));await c.save({session:s});return c;
    }
    if(action==='add'&&editable(c.status)){
      const p={product:new mongoose.Types.ObjectId(),owner:userId,business:new mongoose.Types.ObjectId(),name:'Producto de demostración '+(c.entries.length+1),reference:10000,discount:20,promoPrice:8000};
      if(c.entries.length>=500)throw error(409,'Límite de prueba.');
      c.entries.push(p);await c.save({session:s});return advance(c,s);
    }
    if(action.startsWith('remove-')&&editable(c.status)){
      const i=c.entries.findIndex(e=>String(e.product)===action.slice(7));
      if(i<0)throw error(404,'Producto de prueba no encontrado.');
      c.entries.splice(i,1);await c.save({session:s});return c;
    }
    if(action.startsWith('stock-')&&c.status==='LIVE'){
      const e=c.entries.find(e=>String(e.product)===action.slice(6));
      if(!e)throw error(404,'Producto de prueba no encontrado.');
      e.soldOut=true;await c.save({session:s});return c;
    }
    if(action==='advance'&&c.status==='RECRUITING'){
      // Synthetic items are never persisted to the catalog.
      while(c.entries.length<c.min_products_trigger){
        c.entries.push({product:new mongoose.Types.ObjectId(),owner:userId,business:new mongoose.Types.ObjectId(),name:'Producto de demostración '+(c.entries.length+1),reference:10000,discount:20,promoPrice:8000});
      }
      await c.save({session:s});
      return advance(c,s);
    }
    if(action==='advance'&&c.status==='COUNTDOWN_24H'){
      c.live_starts_at=new Date();return advance(c,s);
    }
    if(action==='advance'&&c.status==='LIVE'){c.ends_at=new Date();return advance(c,s);}
    throw error(400,'Acción inválida.');
  });
}
async function readPublic(){
  return require('./promoRead').readPublicCampaign(
    ()=>Campaign.findOne({slot:'real'}).lean(),
    ()=>refresh()
  );
}
module.exports={refresh,readPublic,start,changeEntry,testAction,control,acceptCampaign,editCampaign,archiveCampaign};

