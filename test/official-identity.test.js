const test=require("node:test");
const assert=require("node:assert/strict");
const {OFFICIAL_NAME, isReservedBusinessName, resolveBusinessName, isAdminCommerceAccount, accountFilter}=require("../utils/adminCommerce");
test("nombre oficial reservado, incluso variantes de suplantación comunes",()=>{
  for(const name of [OFFICIAL_NAME,"ROSARIO MARKET - OFICIAL","Rósário  Márket • Oficiál","RosarioMarketOficial","Rosario\u200B Market – Oficial","Rosario Market","ROSARIO MARKET OFFICIAL","Oficial Rosario Market","Rosari0 Market Of1cial","Rosario Market - Oficial 2","Rоsario Market - Ofіcial","Ｒｏｓａｒｉｏ Ｍａｒｋｅｔ Ｏｆｉｃｉａｌ"]){
    assert.ok(isReservedBusinessName(name),name);
    assert.throws(()=>resolveBusinessName(name,false),{status:409});
  }
  for(const name of ["Mercado de Rosario","Tienda Martu","Market de mi barrio","Rosario Market de comidas"])assert.equal(resolveBusinessName(name,false),name);
});
test("solo identidad de admin verificado puede obtener nombre oficial y queda fijo",()=>{
  assert.equal(resolveBusinessName("Otro nombre",isAdminCommerceAccount(accountFilter)),OFFICIAL_NAME);
  for(const user of [{...accountFilter,role:"seller"},{...accountFilter,verified:false},{...accountFilter,email:"otro@example.test"},null])assert.throws(()=>resolveBusinessName(OFFICIAL_NAME,isAdminCommerceAccount(user)),{status:409});
});
