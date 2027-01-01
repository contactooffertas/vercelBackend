'use strict';
const {error,validateStart,hasExpired}=require('./promoRules');
const images=['capi-celebra','capi-black','capi-cyber','capi-reloj'];
const windows=['start','end','both'];
function validateVisuals(input,type){
  if(input===undefined)return {normal:type==='BLACK'?'capi-black':'capi-cyber',urgent:'capi-reloj',window:'both'};
  if(!input||typeof input!=='object'||!images.includes(input.normal)||!images.includes(input.urgent)||!windows.includes(input.window)||input.normal===input.urgent)throw error(400,'Elegí dos imágenes distintas del Capi y cuándo cambiar la imagen.');
  return {normal:input.normal,urgent:input.urgent,window:input.window};
}
function editCampaignFields(c,body,now=Date.now()){
  if(c.status==='ENDED'||c.archivedAt||hasExpired(c,now))throw error(409,'La campaña finalizada es parte del historial.');
  if(body.type!==undefined&&body.type!==c.type)throw error(400,'El tipo no puede cambiar después de convocar comercios.');
  const patch={};
  if(body.visuals!==undefined)patch.visuals=validateVisuals(body.visuals,c.type);
  if(body.min_products_trigger!==undefined&&body.min_products_trigger!==c.min_products_trigger){
    if(c.pausedAt||c.status!=='RECRUITING')throw error(409,'El mínimo de productos solo puede cambiar durante una convocatoria no pausada.');
    const min=body.min_products_trigger;
    if(!Number.isInteger(min)||min<1||min>100)throw error(400,'Ingresá un mínimo de 1 a 100 productos.');
    patch.min_products_trigger=min;
  }
  if(body.ends_at!==undefined&&+new Date(body.ends_at)!==+new Date(c.ends_at)){
    if(c.pausedAt)throw error(409,'Reanudá la campaña para cambiar su fecha.');
    const end=+new Date(body.ends_at);
    if(c.status==='RECRUITING')validateStart({type:c.type,ends_at:body.ends_at,min_products_trigger:patch.min_products_trigger??c.min_products_trigger},now);
    else if(!Number.isFinite(end)||end<=now||end<=+new Date(c.live_starts_at))throw error(400,'La finalización debe ser futura y posterior al inicio del evento.');
    patch.ends_at=new Date(end);
  }
  if(!Object.keys(patch).length)throw error(400,'No hay cambios para guardar.');
  return patch;
}
module.exports={validateVisuals,editCampaignFields};
