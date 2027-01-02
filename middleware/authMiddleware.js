const jwt = require("jsonwebtoken");
const User = require("../models/userModel");

module.exports = async (req, res, next) => {
  const token = req.headers.authorization?.split(" ")[1];
  if (!token) return res.status(401).json({ message: "No autorizado" });
  let decoded;
  try { decoded = jwt.verify(token, process.env.JWT_SECRET); }
  catch (_) { return res.status(401).json({ message: "Token inválido" }); }
  if (!decoded?.id || !["user","seller","admin"].includes(decoded.role)) return res.status(401).json({ message: "Token inválido" });
  try {
    // Roles and revocation are authoritative in the account, not an old JWT.
    const account = await User.findById(decoded.id).select("role blocked verified businessId +adminPasswordNonce +adminProvisionedAt").lean();
    if (!account || account.blocked || (!account.verified && !account.adminProvisionedAt)) return res.status(401).json({ message: "La cuenta no está disponible." });
    if (decoded.provisional && !account.adminPasswordNonce)
      return res.status(401).json({ message: "La contraseña temporal ya no está vigente. Volvé a iniciar sesión." });
    // Administrative promotion requires a fresh login; seller promotion is immediate.
    const role = account.role === "admin" && decoded.role !== "admin" ? "user" : (account.role || "user");
    req.user = { ...decoded, role };
    req.authAccount = { id: String(account._id), role: req.user.role, businessId: account.businessId ? String(account.businessId) : null, temporaryPasswordActive: Boolean(account.adminPasswordNonce) };
    next();
  } catch (err) {
    console.error("[auth] account lookup", err.name);
    return res.status(503).json({ message: "No pudimos comprobar la sesión. Intentá nuevamente." });
  }
};
