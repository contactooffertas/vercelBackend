const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const User = require("../models/userModel");
const connectDB = require("../config/db");

module.exports = async (req, res) => {
  try {
    await connectDB();

    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");
    if (!email || !password) {
      return res.status(400).json({ message: "Email y contraseña son requeridos" });
    }

    const user = await User.findOne({ email }).select("+adminProvisionedAt +adminPasswordNonce +adminActivatedAt");
    if (!user) return res.status(400).json({ message: "Credenciales inválidas" });

    const match = await bcrypt.compare(password, user.password);
    if (!match) return res.status(400).json({ message: "Credenciales inválidas" });

    if (user.blocked) return res.status(403).json({message:"La cuenta está bloqueada."});
    if (!user.verified && !user.adminProvisionedAt) {
      return res.status(403).json({
        message: "Primero verificá tu correo electrónico.",
        requiresVerification: true,
        email: user.email,
      });
    }

    const token = jwt.sign(
      { id: user._id, role: user.role, ...(user.adminPasswordNonce ? { provisional: true } : {}) },
      process.env.JWT_SECRET,
      { expiresIn: user.adminPasswordNonce ? "2h" : "7d" }
    );

    const publicUser=user.toObject();
    for(const field of ["password","verificationCode","verificationCodeExpires","resetPasswordCode","resetPasswordCodeExpires","adminPasswordNonce","adminProvisionedAt","adminActivatedAt","adminCreatedBy"])delete publicUser[field];
    publicUser.temporaryPasswordActive=!!user.adminPasswordNonce;
    res.set("Cache-Control","no-store");
    return res.json({ token, user:publicUser });
  } catch (err) {
    console.error("❌ LOGIN:", err.message);
    return res.status(503).json({
      message: "El servicio está tardando en responder. Intentá nuevamente en unos segundos.",
    });
  }
};
