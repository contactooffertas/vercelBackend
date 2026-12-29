const {createHash}=require('node:crypto');
const windowMs=30*60*1000;
function viewerKey(clip,uid,guest){
  if(uid && (String(clip.owner)===uid || !/^[a-f0-9]{24}$/.test(uid)))return null;
  if(!uid && (typeof guest!=='string'||!/^[a-f0-9]{32}$/.test(guest)))return null;
  const key=uid?'member:'+uid:'guest:'+guest;
  return createHash('sha256').update(String(clip._id)+':'+key).digest('hex');
}
async function recordView(Clip,locks,clip,key,now=new Date()){
  const expires=new Date(+now+windowMs);
  try{
    await locks.updateOne({_id:key,expires:{$lte:now}},{$set:{expires}},{upsert:true});
  }catch(e){
    // A concurrent claim or an automatic replay within the window.
    if(e.code===11000)return false;
    throw e;
  }
  const result=await Clip.updateOne({_id:clip._id,shop:clip.shop,status:'live'},
    {$inc:{views:1}},{timestamps:false});
  if(!result.modifiedCount)await locks.deleteOne({_id:key,expires});
  return !!result.modifiedCount;
}
module.exports={viewerKey,recordView};
