const test=require("node:test");
const assert=require("node:assert/strict");
const {accountFilter,isAdminCommerceAccount}=require("../utils/adminCommerce");
const {isSafeHttpsUrl,paymentMode}=require("../utils/externalPayment");
test("solo administrador designado y verificado",()=>{
  assert.equal(isAdminCommerceAccount(accountFilter),true);
  for(const entry of [{...accountFilter,email:"other@example.com"},{...accountFilter,role:"seller"},{...accountFilter,verified:false},null])assert.equal(isAdminCommerceAccount(entry),false);
});
test("cada comercio elige su enlace HTTPS externo; sin credenciales ni destino local",()=>{
  const config={enabled:true,paymentLink:"https://mpago.la/example"};
  assert.equal(paymentMode(config,false),"link");
  assert.equal(paymentMode(config,true),"link");
  assert.equal(paymentMode({enabled:true,paymentLink:""},true),"automatic");
  assert.equal(paymentMode({enabled:true,paymentLink:""},false),null);
  assert.equal(paymentMode({...config,enabled:false},true),null);
  for(const link of ["http://mpago.la/example","javascript:alert(1)","https://user:pass@mpago.la/x","https://127.0.0.1","https://localhost","https://rosariomarket.com.ar/pago","https://mpago.la:444/x"])assert.equal(isSafeHttpsUrl(link),false);
});
