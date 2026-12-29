// La excepción comercial se concede exclusivamente a una cuenta verificada y administradora.
const EMAIL = "gjoaquinreynoso@gmail.com";
const OFFICIAL_NAME = "Rosario Market - Oficial";
const OFFICIAL_LOGO = "https://www.rosariomarket.com.ar/assets/navbarbolsa.png";
const OFFICIAL_BRANDING = Object.freeze({name:OFFICIAL_NAME,logo:OFFICIAL_LOGO});
const RESERVED_NAME_MESSAGE = "Este nombre está reservado exclusivamente para la cuenta oficial de Rosario Market.";
// Quita acentos, símbolos, espacios invisibles y variantes tipográficas comunes.
// No se usa el nombre como prueba de identidad: la cuenta se comprueba en MongoDB.
const lookalikes = { "а":"a","ɑ":"a","е":"e","о":"o","ο":"o","і":"i","ı":"i","с":"c","ϲ":"c","т":"t","к":"k","ѕ":"s","м":"m","г":"r","я":"r","ӏ":"l","ⅼ":"l","ι":"i" };
function nameKey(name) {
  return String(name ?? "").normalize("NFKD").toLowerCase().replace(/\p{M}/gu,"")
    .replace(/[аɑеоοіıсϲткѕмгяӏⅼι]/gu,c=>lookalikes[c]||c).replace(/[^a-z0-9]/g,"");
}
function isReservedBusinessName(name) {
  const key = nameKey(name);
  const match = k => /^rosariomarket[0-9]*$/.test(k) || /rosariomarket(?:oficial|official)|(?:oficial|official)rosariomarket/.test(k);
  return match(key) || match(key.replace(/0/g,"o").replace(/1/g,"i"));
}
function resolveBusinessName(name, adminCommerce) {
  if (adminCommerce) return OFFICIAL_NAME;
  if (typeof name !== "string" || !name.trim()) throw Object.assign(new Error("Ingresá el nombre del negocio."), {status:400});
  if (isReservedBusinessName(name)) throw Object.assign(new Error(RESERVED_NAME_MESSAGE), {status:409});
  return name.trim();
}
const accountFilter = { email: EMAIL, role: "admin", verified: true };
const isAdminCommerceAccount = account => Boolean(account && account.email === EMAIL && account.role === "admin" && account.verified === true);
async function isAdminCommerceId(id) {
  if (!id) return false;
  return Boolean(await require("../models/userModel").exists({ ...accountFilter, _id: id }));
}
async function getOfficialBusiness() {
  const account = await require("../models/userModel").findOne(accountFilter).select("_id").lean();
  if (!account) return null;
  const business = await require("../models/businessModel").findOne({owner:account._id}).sort({_id:1}).select("_id owner name logo blocked suspended").lean();
  return business && !business.blocked && !business.suspended ? {...business,...OFFICIAL_BRANDING} : null;
}
async function ensureOfficialBusinessName() {
  const account = await require("../models/userModel").findOne(accountFilter).select("_id").lean();
  if (!account) return;
  const Business = require("../models/businessModel");
  const existing = await Business.findOne({owner:account._id}).sort({_id:1}).select("_id name logo").lean();
  if (existing && (existing.name !== OFFICIAL_NAME || existing.logo !== OFFICIAL_LOGO)) await Business.updateOne({_id:existing._id,owner:account._id},{$set:OFFICIAL_BRANDING});
}
module.exports = { ensureOfficialBusinessName, accountFilter, isAdminCommerceAccount, isAdminCommerceId, OFFICIAL_NAME, OFFICIAL_LOGO, OFFICIAL_BRANDING, RESERVED_NAME_MESSAGE, isReservedBusinessName, resolveBusinessName, getOfficialBusiness };
