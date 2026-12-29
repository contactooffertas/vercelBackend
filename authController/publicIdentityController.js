const User=require('../models/userModel');
const {identityKey,claimName,models,certificationValid}=require('../utils/publicIdentity');
const {isAdminCommerceId,isReservedBusinessName}=require('../utils/adminCommerce');
const emailKey=email=>String(email||'').trim().toLowerCase();
const fields='_id owner identityOfficial +identityEmail identityReviewedAt +identityNote blocked suspended active';
const secure=handler=>async(req,res)=>{
  res.set('Cache-Control','private, no-store');
  try{
    // Do not trust a stale role from a JWT.
    const admin=await User.findOne({_id:req.user?.id,role:'admin',verified:true,blocked:{$ne:true}}).select('_id').lean();
    if(!admin)return res.sendStatus(403);
    return await handler(req,res);
  }catch(err){console.error('[identity]',err.message);res.status(err.status||500).json({message:err.status?err.message:'No se pudo completar la operación de identidad.'});}
};
exports.adminList=secure(async(req,res)=>{
  const q=String(req.query.q||'').trim().slice(0,160);
  const rx=new RegExp(q.replace(/[.*+?^$${}()|[\]\\]/g,'\\$&'),'i');
  const ownerIds=q?await User.distinct('_id',{$or:[{name:rx},{email:rx}]}):[];
  const all=await Promise.all(Object.entries(models()).map(async([kind,{model,name}])=>{
    const filter=q?{$or:[{[name]:rx},{owner:{$in:ownerIds}}]}:{};
    const rows=await model.find(filter).select(fields+' '+name).populate('owner','_id email name verified blocked').sort({identityOfficial:-1,updatedAt:-1}).limit(100).lean();
    return rows.map(row=>({id:String(row._id),kind,name:row[name],ownerName:row.owner?.name||'',email:row.owner?.email||'',emailVerified:row.owner?.verified===true&&!row.owner?.blocked,
      official:row.identityOfficial===true,valid:certificationValid(row,row.owner),reviewedAt:row.identityReviewedAt,note:row.identityNote||'',blocked:!!(row.blocked||row.suspended),institutional:isReservedBusinessName(row[name])}));
  }));
  res.json({entries:all.flat()});
});
exports.setIdentity=secure(async(req,res)=>{
  const spec=models()[req.params.kind];
  if(!spec||!String(req.params.id).match(/^[a-f0-9]{24}$/i))return res.sendStatus(400);
  if(typeof req.body?.official!=='boolean')return res.sendStatus(400);
  const note=String(req.body.note||'').trim().slice(0,500);
  if(note.length<10)return res.status(400).json({message:'Registrá cómo comprobaste la identidad o el motivo de retiro (mínimo 10 caracteres).'});
  const row=await spec.model.findById(req.params.id).select(fields+' '+spec.name).lean();
  if(!row)return res.sendStatus(404);
  // The institutional account has its own immutable designation.
  if(isReservedBusinessName(row[spec.name]))return res.status(409).json({message:'La identidad institucional de Rosario Market se administra por separado.'});
  const official=req.body.official;
  let email='';
  if(official){
    const account=await User.findById(row.owner).select('email verified blocked').lean();
    email=emailKey(account?.email);
    if(!account?.verified||account.blocked||!email||email!==emailKey(req.body.email))
      return res.status(409).json({message:'Verificá el correo registrado y recargá los datos antes de otorgar la identidad.'});
    if(row.blocked||row.suspended)return res.status(409).json({message:'No se puede certificar una cuenta bloqueada.'});
    if((await isAdminCommerceId(row.owner))&&req.params.kind==='business')return res.status(409).json({message:'Este negocio es institucional.'});
    await claimName({kind:req.params.kind,owner:row.owner,current:row,name:row[spec.name]});
  }
  const saved=await spec.model.findOneAndUpdate({_id:row._id,owner:row.owner,[spec.name]:row[spec.name]},
    {$set:{identityOfficial:official,identityEmail:email,identityReviewedAt:new Date(),identityReviewer:req.user.id,identityNote:note,...(official?{identityNameKey:identityKey(row[spec.name])}:{})}},{returnDocument:'after'});
  if(!saved)return res.status(409).json({message:'El perfil cambió durante la revisión. Volvé a cargarlo.'});
  res.json({ok:true,official});
});
exports.publicIdentities=async(req,res)=>{
  try{
    res.set('Cache-Control','no-store');
    const all=await Promise.all(Object.entries(models()).map(async([kind,{model}])=>{
      const rows=await model.find({identityOfficial:true,blocked:{$ne:true},...(kind==='business'?{suspended:{$ne:true}}:{active:true})})
        .select('_id owner identityOfficial +identityEmail').populate('owner','_id email verified blocked').lean();
      return [kind,rows.filter(row=>certificationValid(row,row.owner)).map(row=>String(row._id))];
    }));
    res.json(Object.fromEntries(all)); // never returns account emails or notes
  }catch(err){res.status(500).json({message:'No se pudieron verificar las identidades.'});}
};
