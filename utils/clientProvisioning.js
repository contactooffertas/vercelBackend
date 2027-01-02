const crypto = require("node:crypto");
function contactFields(input = {}) {
  const clean = (v, max, label) => {
    if (v == null) return "";
    if (typeof v !== "string" || v.trim().length > max) throw Object.assign(new Error(label+" inválido."),{status:400});
    return v.trim();
  };
  const raw = clean(input.whatsapp, 40, "WhatsApp");
  if (raw && (!/^\+?[\d\s().-]+$/.test(raw) || !/^\d{8,15}$/.test(raw.replace(/\D/g,""))))
    throw Object.assign(new Error("Ingresá un WhatsApp válido con código de área."),{status:400});
  return {whatsapp:raw,contactAddress:clean(input.contactAddress,250,"Dirección")};
}
function temporaryPassword(email, nonce, secret=process.env.JWT_SECRET) {
  if (!secret || !nonce) throw new Error("No se puede generar la clave temporal.");
  const label = String(email).split("@")[0].replace(/[^a-zA-Z0-9]/g,"").slice(0,12) || "cliente";
  const suffix = crypto.createHmac("sha256",secret).update("rm-client-temporary-v1:"+nonce).digest("base64url").slice(0,18);
  return label+"-"+suffix;
}
function newNonce(){return crypto.randomBytes(24).toString("hex");}
const privateSelection="+whatsapp +contactAddress +adminCreatedBy +adminProvisionedAt +adminActivatedAt +adminPasswordNonce";
function clientRow(user) {
  return {_id:user._id,name:user.name,email:user.email,role:user.role,whatsapp:user.whatsapp||"",contactAddress:user.contactAddress||"",businessId:user.businessId||null,createdAt:user.createdAt,blocked:!!user.blocked,pendingPassword:!!user.adminPasswordNonce,activatedAt:user.adminActivatedAt||null};
}
module.exports = {contactFields,temporaryPassword,newNonce,privateSelection,clientRow};
