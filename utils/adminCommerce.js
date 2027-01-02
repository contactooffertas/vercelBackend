// La excepción comercial se concede exclusivamente a una cuenta verificada y administradora.
const EMAIL = "gjoaquinreynoso@gmail.com";
const OFFICIAL_NAME = "Rosario Market";
const OFFICIAL_LOGO = "https://www.rosariomarket.com.ar/assets/navbarbolsa.png";
const OFFICIAL_BRANDING = Object.freeze({name:OFFICIAL_NAME,logo:OFFICIAL_LOGO});
const OFFICIAL_VIRTUAL = Object.freeze({city:"Rosario",address:"",location:null,virtualStore:true});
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
async function ensureVirtualBusiness(account,business) {
  if (!business || !account || String(business.owner)!==String(account._id)) return;
  if (business.virtualStore === true && business.city === "Rosario" && business.address === "" && business.location === null) {
    if (business.name !== OFFICIAL_NAME || business.logo !== OFFICIAL_LOGO)
      await require("../models/businessModel").updateOne({_id:business._id,owner:account._id},{$set:OFFICIAL_BRANDING});
    return;
  }
  // Remove inherited coordinates only from this institutional store and its catalog.
  await require("../models/productoModel").updateMany({businessId:business._id},{$set:{location:null,deliveryRadius:0}});
  await require("../models/businessModel").updateOne({_id:business._id,owner:account._id},{$set:{...OFFICIAL_BRANDING,...OFFICIAL_VIRTUAL}});
}
const officialSelection="_id owner name logo city address location virtualStore blocked suspended";
async function getOfficialBusiness() {
  const account = await require("../models/userModel").findOne(accountFilter).select("_id").lean();
  if (!account) return null;
  const business = await require("../models/businessModel").findOne({owner:account._id}).sort({_id:1}).select(officialSelection).lean();
  await ensureVirtualBusiness(account,business);
  return business && !business.blocked && !business.suspended ? {...business,...OFFICIAL_BRANDING,...OFFICIAL_VIRTUAL} : null;
}
async function ensureOfficialBusinessName() {
  await getOfficialBusiness();
}
module.exports = { ensureOfficialBusinessName, accountFilter, isAdminCommerceAccount, isAdminCommerceId, OFFICIAL_NAME, OFFICIAL_LOGO, OFFICIAL_BRANDING, OFFICIAL_VIRTUAL, RESERVED_NAME_MESSAGE, isReservedBusinessName, resolveBusinessName, getOfficialBusiness };

