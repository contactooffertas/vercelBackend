const {test}=require('node:test');
const assert=require('node:assert/strict');
const Module=require('node:module');
const commerce=require('../utils/adminCommerce');

test('only the verified administrator account is institutional, not ordinary official badges',()=>{
  assert.equal(commerce.isAdminCommerceAccount(commerce.accountFilter),true);
  assert.equal(commerce.isAdminCommerceAccount({...commerce.accountFilter,role:'user',identityOfficial:true}),false);
  assert.equal(commerce.isAdminCommerceAccount({...commerce.accountFilter,verified:false}),false);
  assert.equal(commerce.isAdminCommerceAccount({...commerce.accountFilter,email:'other@example.test',identityOfficial:true}),false);
});
test('migration removes only institutional coordinates, is idempotent and retains the official identity',async()=>{
  const account={_id:'admin-id'};
  let business={_id:'institutional-id',owner:account._id,address:'old address',location:{type:'Point',coordinates:[1,2]}};
  const updates=[];
  const original=Module._load;
  const query=value=>({sort(){return this},select(){return this},lean:async()=>value});
  Module._load=function(request,parent,...rest){
    if(request==='../models/userModel')return {findOne(filter){assert.deepEqual(filter,commerce.accountFilter);return query(account)}};
    if(request==='../models/businessModel')return {findOne(filter){assert.deepEqual(filter,{owner:account._id});return query(business)},async updateOne(filter,update){updates.push(['business',filter,update]);business={...business,...update.$set}}};
    if(request==='../models/productoModel')return {async updateMany(filter,update){updates.push(['products',filter,update])}};
    return original.call(this,request,parent,...rest);
  };
  try {
    const result=await commerce.getOfficialBusiness();
    assert.equal(result.city,'Rosario');
    assert.equal(result.address,'');
    assert.equal(result.location,null);
    assert.equal(result.virtualStore,true);
    assert.equal(result.name,commerce.OFFICIAL_NAME);
    assert.deepEqual(updates[0],['products',{businessId:business._id},{$set:{location:null,deliveryRadius:0}}]);
    assert.deepEqual(updates[1][1],{_id:business._id,owner:account._id});
    await commerce.ensureOfficialBusinessName();
    assert.equal(updates.length,2);
  }finally{Module._load=original}
});
