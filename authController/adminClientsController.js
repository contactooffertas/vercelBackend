const User = require("../models/userModel");
const bcrypt = require("bcryptjs");
const {accountFilter}=require("../utils/adminCommerce");
const {contactFields,temporaryPassword,newNonce,privateSelection,clientRow}=require("../utils/clientProvisioning");
async function ownerOnly(req,res,next){
  try {
    if(!await User.exists({...accountFilter,_id:req.user.id,blocked:{$ne:true}}))return res.status(403).json({message:"Solo la cuenta administradora titular puede gestionar clientes."});
    res.set("Cache-Control","no-store");
    next();
  } catch (_) { res.status(503).json({message:"No se pudo comprobar el permiso."}); }
}
const filter = req => ({adminCreatedBy:req.user.id});
async function list(req,res){
  try{
    const page=Math.max(1,Math.min(10000,parseInt(req.query.page,10)||1));
    const search=String(req.query.search||"").trim().slice(0,120);
    const query={...filter(req)};
    if(search){const escaped=search.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");query.$or=[{name:{$regex:escaped,$options:"i"}},{email:{$regex:escaped,$options:"i"}},{whatsapp:{$regex:escaped,$options:"i"}}];}
    const [rows,total,pending,all]=await Promise.all([
      User.find(query).select(privateSelection).sort({createdAt:-1,_id:-1}).skip((page-1)*25).limit(25).lean(),
      User.countDocuments(query),User.countDocuments({...filter(req),adminPasswordNonce:{$type:"string"}}),User.countDocuments(filter(req))
    ]);
    res.json({clients:rows.map(clientRow),total,pending,registered:all,pages:Math.max(1,Math.ceil(total/25))});
  }catch(_){res.status(500).json({message:"No pudimos cargar tus clientes."});}
}
async function create(req,res){
  try{
    const body=req.body||{};
    const email=typeof body.email==="string"?body.email.trim().toLowerCase():"";
    if(email.length>254||!/^\S+@[^\s@]+\.[^\s@]+$/.test(email)||email.split("@").length!==2)return res.status(400).json({message:"Ingresá un correo válido."});
    if(body.consent!==true)return res.status(400).json({message:"Confirmá que el cliente autorizó el alta."});
    const name=typeof body.name==="string"&&body.name.trim()?body.name.trim():email.split("@")[0];
    if(name.length>120)return res.status(400).json({message:"El nombre es demasiado largo."});
    const contact=contactFields(body);
    if(await User.exists({email:new RegExp("^"+email.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")+"$","i")}))return res.status(409).json({message:"El correo ya está registrado. No se modificó esa cuenta."});
    const nonce=newNonce(), password=temporaryPassword(email,nonce);
    const user=await User.create({name,email,...contact,role:"user",verified:false,terminosAceptados:false,password:await bcrypt.hash(password,12),adminCreatedBy:req.user.id,adminProvisionedAt:new Date(),adminPasswordNonce:nonce});
    return res.status(201).json({client:clientRow(user),temporaryPassword:password});
  }catch(err){res.status(err.code===11000?409:err.status||500).json({message:err.code===11000?"El correo ya está registrado.":err.status?err.message:"No se pudo registrar el cliente."});}
}
async function reveal(req,res){
  try{
    const user=await User.findOne({...filter(req),_id:req.params.id}).select(privateSelection).lean();
    if(!user)return res.status(404).json({message:"Cliente no encontrado."});
    if(!user.adminPasswordNonce)return res.status(409).json({message:"El cliente ya cambió su contraseña. No es posible consultarla."});
    const password=temporaryPassword(user.email,user.adminPasswordNonce);
    if(!await bcrypt.compare(password,user.password))return res.status(409).json({message:"La clave temporal ya no está vigente. El cliente puede recuperar su cuenta."});
    res.json({temporaryPassword:password});
  }catch(_){res.status(500).json({message:"No se pudo consultar la clave temporal."});}
}
async function seller(req,res){
  try{
    const user=await User.findOneAndUpdate({...filter(req),_id:req.params.id,role:{$in:["user","seller"]},blocked:{$ne:true},adminRemovalAt:null},{$set:{role:"seller"}},{new:true}).select(privateSelection);
    if(!user)return res.status(409).json({message:"Solo se puede habilitar un cliente registrado que no esté bloqueado ni en proceso de baja."});
    res.json({client:clientRow(user)});
  }catch(_){res.status(500).json({message:"No se pudo habilitar el perfil de negocio."});}
}
module.exports={ownerOnly,list,create,reveal,seller};
