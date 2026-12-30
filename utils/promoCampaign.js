const mongoose=require('mongoose');
const Campaign=require('../models/promoCampaignModel');
const Product=require('../models/productoModel');
const Business=require('../models/businessModel');
const {DAY,editable,error,offer,nextState}=require('./promoRules');
async function transaction(fn) {
  return mongoose.connection.transaction(fn);
}
// All price changes and state changes commit together; no timer lives in the browser.
async function advance(c,s,now=Date.now()) {
  if(!c) return c;
  const state=nextState(c,now,c.entries.length);
  if(state===c.status) return c;
  if(state==='COUNTDOWN_24H'){
    c.countdown_started_at=new Date(now);
    c.live_starts_at=new Date(now+DAY);
    c.notices.push({stage:state,done:false});
  }
  if(state==='LIVE'&&!c.test){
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
  if(state==='ENDED'){
    if(!c.test) for(const entry of c.entries){
      const update={$unset:{promoReservation:1,promoLive:1},$inc:{__v:1}};
      if(c.status==='LIVE') update.$set=entry.original.toObject?entry.original.toObject():entry.original;
      await Product.updateOne({_id:entry.product,promoReservation:c._id},update,{session:s});
    }
    c.slot=undefined;
  }
  c.status=state;
  await c.save({session:s});
  return c;
}
async function refresh(slot='real'){
  return transaction(async s=>{
    const c=await Campaign.findOne({slot}).session(s);
    return advance(c,s);
  });
}
async function start(userId,{type,ends_at,min_products_trigger=10,test=false}){
  const end=+new Date(ends_at);
  if(!['CYBER','BLACK'].includes(type)||!Number.isInteger(min_products_trigger)||min_products_trigger<1||min_products_trigger>100||!(end>Date.now()+DAY))
    throw error(400,'Elegí el evento y una finalización posterior a las próximas 24 horas.');
  if(!test&&!process.env.CRON_SECRET)throw error(503,'Configurá el servicio de ejecución automática antes de activar una campaña real.');
  await Campaign.init();
  await refresh(test?'test':'real');
  return Campaign.create({type,status:'RECRUITING',slot:test?'test':'real',test,createdBy:userId,min_products_trigger,ends_at:new Date(end),notices:[{stage:'RECRUITING',done:false}]});
}
async function changeEntry(userId,id,action,discount,slot='real'){
  // Refresh outside transaction so a failed mutation never rolls back a due transition.
  await refresh(slot);
  return transaction(async s=>{
    const c=await Campaign.findOne({slot}).session(s);
    if(!c) throw error(404,'No hay campaña activa.');
    if(c.test&&String(c.createdBy)!==String(userId)) throw error(403,'Prueba privada.');
    const p=await Product.findById(id).session(s);
    const b=p&&await Business.findOne({_id:p.businessId,owner:userId,blocked:{$ne:true},suspended:{$ne:true}}).session(s);
    if(!p||!b) throw error(404,'Producto propio no encontrado.');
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
module.exports={refresh,start,changeEntry,testAction};
