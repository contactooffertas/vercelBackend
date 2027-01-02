// authController/userController.js
const User     = require('../models/userModel');
const Product  = require('../models/productoModel');
const Business = require('../models/businessModel');
const cloudinary = require('../config/cloudinary');
const bcrypt   = require('bcryptjs');
const fs       = require('fs');

const DEFAULT_AVATAR = '/assets/offerton.jpg';

async function safeCloudinaryDestroy(publicId) {
  if (!publicId) return;
  try {
    await cloudinary.uploader.destroy(publicId, { invalidate: true });
  } catch (error) {
    console.error('Cloudinary avatar cleanup error:', error.message);
  }
}

function removeTempFile(path) {
  if (!path) return;
  try { if (fs.existsSync(path)) fs.unlinkSync(path); } catch (_) {}
}

/* GET PROFILE + STATS */
exports.getProfile = async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('-password -verificationCode -resetPasswordCode -resetPasswordCodeExpires +whatsapp +contactAddress');
    if (!user) return res.status(404).json({ message: 'Usuario no encontrado' });

    let productCount = 0;
    if (user.role === 'seller' || require('../utils/adminCommerce').isAdminCommerceAccount(user)) {
      const business = await Business.findOne({ owner: req.user.id });
      if (business) {
        productCount = await Product.countDocuments({ businessId: business._id });
      }
    }

    res.json({
      ...user.toObject(),
      stats: {
        purchases:  user.purchases || 0,
        favorites:  (user.favorites?.length || 0) + (user.favoriteBusinesses?.length || 0),
        products:   productCount,
      },
    });
  } catch (error) {
    console.error('getProfile error:', error);
    res.status(500).json({ message: 'Error obteniendo perfil' });
  }
};

/* UPDATE NOMBRE / EMAIL */
exports.updateProfile = async (req, res) => {
  try {
    const { name, email } = req.body;
    let contacts;
    try { contacts=require('../utils/clientProvisioning').contactFields(req.body); } catch(err) { return res.status(400).json({message:err.message}); }
    if (email !== undefined) {
      if(typeof email !== 'string')return res.status(400).json({message:'Correo inválido'});
      const current = await User.findById(req.user.id).select('email +adminPasswordNonce').lean();
      if(current?.adminPasswordNonce && current.email!==email)return res.status(409).json({message:'Cambiá primero tu contraseña temporal.'});
      if(current && current.email !== email){
        const protectedIdentity=await Promise.all(Object.values(require('../utils/publicIdentity').models()).map(({model})=>model.exists({owner:req.user.id,identityOfficial:true})));
        if(protectedIdentity.some(Boolean))return res.status(409).json({message:'Tu identidad oficial está vinculada a este correo. Pedí a la administración que retire la certificación antes de modificarlo.'});
      }
      if(current && current.email !== email)
        await require('../models/ReturnMail').updateOne({_id:current._id},{$set:{enabled:false,stoppedAt:new Date()},$unset:{challenge:1}});
    }
    const user = await User.findByIdAndUpdate(
      req.user.id,
      { name, email, ...(req.body.whatsapp!==undefined?{whatsapp:contacts.whatsapp}:{}), ...(req.body.contactAddress!==undefined?{contactAddress:contacts.contactAddress}:{}) },
      { new: true }
    ).select('-password -verificationCode -resetPasswordCode -resetPasswordCodeExpires +whatsapp +contactAddress');
    res.json({ message: 'Perfil actualizado', user });
  } catch (error) {
    res.status(500).json({ message: 'Error actualizando perfil' });
  }
};

/* CHANGE PASSWORD */
exports.changePassword = async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword)
      return res.status(400).json({ message: 'Todos los campos son requeridos' });
    if (newPassword.length < 6)
      return res.status(400).json({ message: 'Mínimo 6 caracteres' });

    const user = await User.findById(req.user.id).select('+adminPasswordNonce');
    if (!user) return res.status(404).json({ message: 'Usuario no encontrado' });
    const provisional=!!user.adminPasswordNonce;
    if(provisional && (typeof newPassword!=='string'||newPassword.length<10||newPassword===currentPassword))return res.status(400).json({message:'Elegí una clave nueva de al menos 10 caracteres.'});
    if(provisional && req.body.terminosAceptados!==true)return res.status(400).json({message:'El titular debe aceptar los Términos y Condiciones.'});

    const isMatch = await bcrypt.compare(currentPassword, user.password);
    if (!isMatch) return res.status(400).json({ message: 'La contraseña actual es incorrecta' });

    const hash=await bcrypt.hash(newPassword, 10);
    const changed=await User.updateOne({_id:user._id,password:user.password},{$set:{password:hash,...(provisional?{adminActivatedAt:new Date(),terminosAceptados:true,terminosAceptadosAt:new Date()}: {})},$unset:{adminPasswordNonce:1}});
    if(!changed.modifiedCount)return res.status(409).json({message:'La contraseña cambió. Iniciá sesión nuevamente.'});
    res.json({ message: 'Contraseña actualizada correctamente',relogin:provisional });
  } catch (error) {
    res.status(500).json({ message: 'Error cambiando contraseña' });
  }
};

/* UPDATE AVATAR */
exports.updateAvatar = async (req, res) => {
  let uploadedPublicId = null;
  let avatarSaved = false;
  try {
    if (!req.file) return res.status(400).json({ message: 'No se recibió ninguna imagen' });

    const user = await User.findById(req.user.id);
    if (!user) return res.status(404).json({ message: 'Usuario no encontrado' });

    const previousPublicId = user.avatarPublicId;

    const result = await cloudinary.uploader.upload(req.file.path, {
      folder: 'users/avatars',
      transformation: [{ width: 1200, height: 1200, crop: 'limit', quality: 'auto:good' }],
    });
    uploadedPublicId = result.public_id;

    user.avatar         = result.secure_url;
    user.avatarPublicId = result.public_id;
    await user.save();
    avatarSaved = true;

    if (previousPublicId && previousPublicId !== result.public_id) {
      await safeCloudinaryDestroy(previousPublicId);
    }

    res.json({ message: 'Avatar actualizado', avatar: result.secure_url });
  } catch (error) {
    if (uploadedPublicId && !avatarSaved) await safeCloudinaryDestroy(uploadedPublicId);
    console.error('updateAvatar error:', error);
    res.status(500).json({ message: 'Error subiendo avatar' });
  } finally {
    removeTempFile(req.file?.path);
  }
};

/* DELETE AVATAR */
exports.deleteAvatar = async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    if (!user) return res.status(404).json({ message: 'Usuario no encontrado' });

    const previousPublicId = user.avatarPublicId;
    user.avatar = DEFAULT_AVATAR;
    user.avatarPublicId = undefined;
    await user.save();
    await safeCloudinaryDestroy(previousPublicId);

    res.json({ message: 'Avatar eliminado', avatar: DEFAULT_AVATAR });
  } catch (error) {
    console.error('deleteAvatar error:', error);
    res.status(500).json({ message: 'Error eliminando avatar' });
  }
};

/* ── GUARDAR UBICACIÓN (comprador y vendedor) ─────────────────────────────────
   PUT /api/user/location
   body: { lat, lng }
   Sirve para que cualquier usuario (no solo sellers) guarde su posición y
   aparezca en los resultados de búsqueda por cercanía.
*/
exports.saveLocation = async (req, res) => {
  try {
    const lat = parseFloat(req.body.lat);
    const lng = parseFloat(req.body.lng);

    if (isNaN(lat) || isNaN(lng)) {
      return res.status(400).json({ message: 'Coordenadas inválidas' });
    }
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return res.status(400).json({ message: 'Coordenadas fuera de rango' });
    }

    await User.findByIdAndUpdate(req.user.id, {
      lat,
      lng,
      locationEnabled: true,
    });

    res.json({ ok: true, lat, lng });
  } catch (error) {
    console.error('saveLocation error:', error);
    res.status(500).json({ message: 'Error guardando ubicación' });
  }
};

/* ── DESACTIVAR UBICACIÓN ─────────────────────────────────────────────────────
   DELETE /api/user/location
*/
exports.removeLocation = async (req, res) => {
  try {
    await User.findByIdAndUpdate(req.user.id, {
      lat:             null,
      lng:             null,
      locationEnabled: false,
    });
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ message: 'Error eliminando ubicación' });
  }
};
