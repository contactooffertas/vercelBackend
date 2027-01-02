const test=require("node:test"),assert=require("node:assert/strict");
const {contactFields,temporaryPassword,newNonce,clientRow}=require("../utils/clientProvisioning");
const {OFFICIAL_NAME,isReservedBusinessName,resolveBusinessName}=require("../utils/adminCommerce");
test("contact information is optional, bounded and rejects invalid phone values",()=>{
 assert.deepEqual(contactFields({}),{whatsapp:"",contactAddress:""});
 assert.deepEqual(contactFields({whatsapp:" +54 9 341 1234567 ",contactAddress:" Calle 123 "}),{whatsapp:"+54 9 341 1234567",contactAddress:"Calle 123"});
 assert.throws(()=>contactFields({whatsapp:"número no válido"}),{status:400});
 assert.throws(()=>contactFields({contactAddress:"x".repeat(251)}),{status:400});
});
test("temporary password is reproducible only from the server key and per-account nonce",()=>{
 const nonce=newNonce(),other=newNonce();
 const a=temporaryPassword("negocio@example.com",nonce,"key-a");
 assert.match(a,/^negocio-[A-Za-z0-9_-]{18}$/);
 assert.equal(a,temporaryPassword("negocio@example.com",nonce,"key-a"));
 assert.notEqual(a,temporaryPassword("negocio@example.com",other,"key-a"));
 assert.notEqual(a,temporaryPassword("negocio@example.com",nonce,"key-b"));
 assert.equal(clientRow({email:"negocio@example.com",adminPasswordNonce:nonce}).pendingPassword,true);
 assert.equal("adminPasswordNonce" in clientRow({adminPasswordNonce:nonce}),false);
 assert.equal("password" in clientRow({password:"hash"}),false);
 assert.equal(clientRow({adminActivatedAt:new Date()}).pendingPassword,false);
});
test("official name no longer includes the suffix and both names remain reserved",()=>{
 assert.equal(OFFICIAL_NAME,"Rosario Market");
 assert.equal(resolveBusinessName("otro nombre",true),"Rosario Market");
 assert.equal(isReservedBusinessName("Rosario Market - Oficial"),true);
 assert.equal(isReservedBusinessName("Rosario Market"),true);
 assert.throws(()=>resolveBusinessName("Rosario Market",false),{status:409});
});
