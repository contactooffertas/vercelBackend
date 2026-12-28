function ownsClip(clip, shop, uid) {
  return Boolean(uid && shop && String(clip.owner)===uid && String(shop.owner)===uid &&
    String(clip.shop)===String(shop._id));
}
async function changeVideoPause(Clip, clip, shop, uid, paused, canPublish) {
  if (!ownsClip(clip,shop,uid)) return {status:404,message:'Video no disponible.'};
  if (typeof paused!=='boolean') return {status:400,message:'Indicá si querés pausar el video.'};
  if (!paused && !canPublish) return {status:403,message:'Para reactivar necesitás una tienda activa y Plus vigente.'};
  const status=paused?'paused':'live';
  // Check the current status in the write so a concurrent report cannot be undone.
  const result=await Clip.updateOne({_id:clip._id,shop:shop._id,owner:uid,status:{$in:['live','paused']}},
    {$set:{status}});
  if(!result.matchedCount)return {status:409,message:'Este video ya no se puede modificar.'};
  return {status:200,paused};
}
module.exports={ownsClip,changeVideoPause};
