// The public display name is shared across businesses and professional profiles.
// A MongoDB _id reservation prevents two simultaneous registrations of the same name.
const {randomUUID}=require('node:crypto');
const confusables={"а":"a","ɑ":"a","е":"e","о":"o","ο":"o","і":"i","ı":"i","с":"c","ϲ":"c","т":"t","к":"k","ѕ":"s","м":"m","г":"r","ӏ":"l","ⅼ":"l","ι":"i"};
function identityKey(name) {
  return String(name??"").normalize("NFKD").toLowerCase().replace(/\p{M}/gu,"")
    .replace(/[аɑеоοіıсϲткѕмгӏⅼι]/gu,c=>confusables[c]||c)
    .replace(/[^\p{L}\p{N}]+/gu," ").trim()
    .replace(/^(?:oficial|official|verificad[oa])\s+|\s+(?:oficial|official|verificad[oa])$/g,"")
    .replace(/ /g,"").replace(/(?:oficial|official|verificad[oa])$/,"");
}
const conflict=()=>Object.assign(new Error("Ese nombre ya está registrado en Rosario Market. Elegí un nombre propio y distinguible."),{status:409});
const locked=()=>Object.assign(new Error("El nombre tiene identidad oficial. Solicitá a la administración que retire la certificación antes de cambiarlo."),{status:409});
const models=()=>({business:{model:require('../models/businessModel'),name:'name'},professional:{model:require('../models/serviceProviderModel'),name:'displayName'}});
const reservationCollection=()=>models().business.model.db.collection('public_identity_names');
const sameListing=(row,kind,current)=>row.kind===kind&&current&&String(row._id)===String(current._id);
async function matchingListings(key) {
  const all=await Promise.all(Object.entries(models()).map(async([kind,{model,name}])=>{
    // Includes legacy listings created before this index was introduced.
    const rows=await model.find({$or:[{identityNameKey:key},{identityNameKey:{$exists:false}},{identityNameKey:""}]})
      .select('_id owner '+name+' identityOfficial').lean();
    return rows.filter(row=>identityKey(row[name])===key).map(row=>({...row,kind}));
  }));
  return all.flat();
}
async function claimName({kind,owner,current,name}) {
  const key=identityKey(name);
  if(!key||key.length>180||typeof name!=='string'||name.trim().length>180)
    throw Object.assign(new Error('Ingresá un nombre válido de hasta 180 caracteres.'),{status:400});
  const spec=models()[kind];
  if(!spec)throw Error('Tipo de identidad inválido');
  if(current?.identityOfficial&&current[spec.name]!==name)throw locked();
  const check=async()=>{const rows=await matchingListings(key);if(rows.some(row=>!sameListing(row,kind,current)))throw conflict();return rows;};
  await check();
  const collection=reservationCollection();
  const holder={owner:String(owner),kind};
  for(let attempt=0;attempt<2;attempt++){
    const now=new Date();
    try{
      await collection.updateOne({_id:key,...holder},{$set:{touchedAt:now},$setOnInsert:{...holder,claimId:randomUUID()}},{upsert:true});
      await check();
      return key;
    }catch(err){
      if(err.code!==11000)throw err;
      const existing=await collection.findOne({_id:key});
      // An abandoned provisional reservation can be reclaimed only if the
      // name is not present on ANY listing and no recent writer holds it.
      if(attempt===0&&existing&&new Date(existing.touchedAt).getTime()<Date.now()-15*60*1000&&(await matchingListings(key)).every(row=>sameListing(row,kind,current))){
        await collection.deleteOne({_id:key,claimId:existing.claimId,touchedAt:existing.touchedAt});
        continue;
      }
      throw conflict();
    }
  }
  throw conflict();
}
function certificationValid(profile,account) {
  return Boolean(profile?.identityOfficial===true && account?.verified===true && !account.blocked &&
    String(profile.owner?._id||profile.owner)===String(account._id) &&
    profile.identityEmail && profile.identityEmail===String(account.email||'').toLowerCase().trim());
}
async function certifiedForOwners(ownerIds) {
  if(!ownerIds.length)return new Map();
  const entries=await Promise.all(Object.entries(models()).map(async([kind,{model,name}])=>{
    const rows=await model.find({owner:{$in:ownerIds},identityOfficial:true,blocked:{$ne:true},...(kind==='business'?{suspended:{$ne:true}}:{active:true})})
      .select('_id owner '+name+' identityOfficial +identityEmail').populate('owner','_id email verified blocked').lean();
    return rows.filter(row=>certificationValid(row,row.owner)).map(row=>[String(row.owner._id),{id:String(row._id),kind,name:row[name]}]);
  }));
  return new Map(entries.reverse().flat()); // prefer public shop if owner also has a professional profile
}
module.exports={identityKey,claimName,matchingListings,certificationValid,certifiedForOwners,models,locked};
