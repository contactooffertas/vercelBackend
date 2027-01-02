const jwt = require('jsonwebtoken');

module.exports = async (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ message: 'No autorizado' });

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    if (decoded.provisional) {
      const valid=await require('../models/userModel').exists({_id:decoded.id,adminPasswordNonce:{$type:'string'},blocked:{$ne:true}});
      if(!valid)return res.status(401).json({message:'La contraseña temporal ya no está vigente. Volvé a iniciar sesión.'});
    }
    req.user = decoded;
    next();
  } catch (err) {
    res.status(401).json({ message: 'Token inválido' });
  }
};