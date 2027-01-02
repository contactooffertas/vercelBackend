const mongoose = require("mongoose");
const Business = require("../models/businessModel");
const User = require("../models/userModel");
const Product = require("../models/productoModel");
const Order = require("../models/orderModel");
const Featured = require("../models/featuredModel");
const Cart = require("../models/cartModel");
const cloudinary = require("../config/cloudinary");

async function destroyAsset(id) {
  if (!id) return;
  try { await cloudinary.uploader.destroy(id); }
  catch (e) { console.warn("[admin removal] asset cleanup", e.name); }
}
exports.deleteBusiness = async (req, res) => {
  if (req.user?.role !== "admin") return res.status(403).json({ message:"Acceso denegado" });
  if (req.body?.confirm !== true || !/^[a-f0-9]{24}$/i.test(req.params.id))
    return res.status(400).json({ message:"Confirmación de baja requerida." });
  const id = req.params.id;
  let audit;
  try {
    const business = await Business.findById(id).select("+adminRemovalAt").lean();
    if (!business) return res.status(404).json({ message:"Negocio no encontrado." });
    if (business.virtualStore || await User.exists({_id:business.owner,role:"admin"}))
      return res.status(403).json({ message:"El negocio institucional y los negocios administradores están protegidos." });
    const activeOrders = {businessId:id,status:{$in:["pending","confirmed","shipped"]}};
    if (await Order.exists(activeOrders))
      return res.status(409).json({message:"Hay pedidos en curso. Resolvelos antes de eliminar el negocio."});
    const now = new Date();
    const locked = await Business.findOneAndUpdate({_id:id,virtualStore:{$ne:true},$or:[{adminRemovalAt:null},{adminRemovalAt:{$lt:new Date(now.getTime()-120000)}}]},{$set:{blocked:true,blockedReason:"Baja administrativa",adminRemovalAt:now}});
    if (!locked) return res.status(409).json({message:"La baja ya está en proceso. Actualizá antes de volver a intentar."});
    const log = mongoose.connection.collection("admin_removals");
    audit = (await log.insertOne({kind:"business",target:business._id,actor:new mongoose.Types.ObjectId(req.user.id),status:"processing",createdAt:now})).insertedId;
    // Recheck after hiding the catalog. No active orders are removed.
    if (await Order.exists(activeOrders)) {
      await Business.updateOne({_id:id,adminRemovalAt:now},{$set:{adminRemovalAt:null,blocked:business.blocked,blockedReason:business.blockedReason||""}});
      await log.updateOne({_id:audit},{$set:{status:"cancelled"}});
      return res.status(409).json({message:"Hay un pedido nuevo. Resolvelo antes de eliminar el negocio."});
    }
    const products = await Product.find({businessId:id}).select("_id imagePublicId imagePublicIds").lean();
    const ids = products.map(p=>p._id);
    // Preserve completed purchase receipts, and don't associate them to a future shop.
    await Order.updateMany({businessId:id},{$set:{businessId:new mongoose.Types.ObjectId(),businessName:"Negocio dado de baja",businessPhone:""}});
    await Featured.deleteMany({business:id});
    await Cart.updateMany({"items.product":{$in:ids}},{$pull:{items:{product:{$in:ids}}}});
    await User.updateMany({$or:[{favoriteBusinesses:id},{followingBusinesses:id},{favorites:{$in:ids}}]},{$pull:{favoriteBusinesses:business._id,followingBusinesses:business._id,favorites:{$in:ids}}});
    await require("../routes/videos").purge(business.owner);
    await require("../models/TrackingEvent").deleteMany({business_id:String(business._id)});
    await require("../models/LeadProfile").deleteMany({business_id:String(business._id)});
    await Product.deleteMany({businessId:id});
    await User.updateMany({businessId:id},{$unset:{businessId:1}});
    // Keep the owner account and seller role, so it can create a new business.
    const deleted = await Business.deleteOne({_id:id,adminRemovalAt:now});
    if (deleted.deletedCount !== 1) throw new Error("La baja cambió de estado.");
    await log.updateOne({_id:audit},{$set:{status:"completed",completedAt:new Date(),products:ids.length}});
    const assets = [business.logoPublicId,...products.flatMap(p=>require("../utils/productGallery").publicIds(p))].filter(Boolean);
    for(let i=0;i<assets.length;i+=10) await Promise.all(assets.slice(i,i+10).map(destroyAsset));
    return res.json({success:true,message:"Negocio eliminado. La cuenta del titular sigue activa.",products:ids.length});
  } catch (err) {
    if(audit)await mongoose.connection.collection("admin_removals").updateOne({_id:audit},{$set:{status:"failed",updatedAt:new Date()}}).catch(()=>{});
    console.error("[admin business removal]",err.name);
    return res.status(500).json({message:"No se pudo confirmar la baja completa. Actualizá el panel antes de volver a intentar."});
  }
};
