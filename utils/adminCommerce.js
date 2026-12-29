// La excepción comercial se concede exclusivamente a una cuenta verificada y administradora.
const EMAIL = "gjoaquinreynoso@gmail.com";
const accountFilter = { email: EMAIL, role: "admin", verified: true };
const isAdminCommerceAccount = account => Boolean(account && account.email === EMAIL && account.role === "admin" && account.verified === true);
async function isAdminCommerceId(id) {
  if (!id) return false;
  return Boolean(await require("../models/userModel").exists({ ...accountFilter, _id: id }));
}
module.exports = { accountFilter, isAdminCommerceAccount, isAdminCommerceId };
