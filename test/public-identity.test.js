const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const {identityKey,certificationValid}=require('../utils/publicIdentity');
test('public name normalization rejects common cloned names',()=>{
  const base=identityKey('Tienda de mascotas');
  for(const n of ['TIENDA DE MASCOTAS','Tiénda  de - mascotas','Tienda de masсotas','Ｔｉｅｎｄａ de mascotas','Tienda\u200b de mascotaS','Tienda de mascotas - Oficial','Tienda de mascotasoficial','Oficial tienda de mascotas'])
    assert.equal(identityKey(n),base,n);
  assert.notEqual(identityKey('Tienda de perros'),base);
});
test('certification follows the registered verified account, not a display name',()=>{
  const p={identityOfficial:true,identityEmail:'owner@example.test',owner:'a'};
  const a={_id:'a',email:'Owner@example.test',verified:true};
  assert.equal(certificationValid(p,a),true);
  assert.equal(certificationValid(p,{...a,email:'another@example.test'}),false);
  assert.equal(certificationValid(p,{...a,verified:false}),false);
  assert.equal(certificationValid(p,{...a,blocked:true}),false);
  assert.equal(certificationValid(p,{...a,_id:'b'}),false);
  assert.equal(certificationValid({...p,identityOfficial:false},a),false);
});
function fixture(business=[],professional=[]){
  const reservations=new Map();
  const collection={
    async updateOne(filter,op){
      const old=reservations.get(filter._id);
      if(old&&(old.owner!==filter.owner||old.kind!==filter.kind))throw Object.assign(Error('duplicate'),{code:11000});
      reservations.set(filter._id,{...old,...op.$setOnInsert,...op.$set,_id:filter._id});
    },
    async findOne(f){return reservations.get(f._id)},
    async deleteOne(f){reservations.delete(f._id)}
  };
  const model=rows=>({db:{collection:()=>collection},find:()=>({select(){return this},lean:async()=>rows})});
  const module={exports:{}},stubs={'../models/businessModel':model(business),'../models/serviceProviderModel':model(professional)};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../utils/publicIdentity.js'),'utf8'),{module,Date,require:id=>stubs[id]||require(id)});
  return module.exports;
}
test('legacy business name cannot be registered as a professional profile with accent variants',async()=>{
  const u=fixture([{_id:'old',owner:'one',name:'Tienda de mascotas'}]);
  await assert.rejects(u.claimName({kind:'professional',owner:'two',name:'Tiénda de Mascotas'}),{status:409});
  assert.equal(await u.claimName({kind:'business',owner:'one',current:{_id:'old',name:'Tienda de mascotas'},name:'Tienda de mascotas'}),'tiendademascotas');
});
test('concurrent new business and professional cannot both reserve a normalized name',async()=>{
  const u=fixture();
  const results=await Promise.allSettled([u.claimName({kind:'business',owner:'a',name:'La Estrella'}),u.claimName({kind:'professional',owner:'b',name:'La estrélla'})]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(results.filter(r=>r.status==='rejected'&&r.reason.status===409).length,1);
});
test('certified listing name is locked until admin revokes its certificate',async()=>{
  const u=fixture();
  await assert.rejects(u.claimName({kind:'business',owner:'a',current:{_id:'old',name:'La Estrella',identityOfficial:true},name:'Otra tienda'}),{status:409});
});
test('public badge query never returns the registered email or review note',async()=>{
  const source=fs.readFileSync(path.join(__dirname,'../authController/publicIdentityController.js'),'utf8');
  const row={_id:'shop',identityOfficial:true,identityEmail:'secret@example.test',owner:{_id:'a',email:'secret@example.test',verified:true},identityNote:'private'};
  const model={find:()=>({select(){return this},populate(){return this},lean:async()=>[row]})};
  const stubs={'../models/userModel':{},'../utils/publicIdentity':{models:()=>({business:{model}}),certificationValid},'../utils/adminCommerce':{}};
  const exports={};
  vm.runInNewContext(source,{exports,console,require:id=>stubs[id]||require(id)});
  const res={set(){},json(body){this.body=body},status(n){this.statusCode=n;return this}};
  await exports.publicIdentities({},res);
  assert.deepEqual(JSON.parse(JSON.stringify(res.body)),{business:['shop']});
});
test('forged admin role is not enough to grant official identity',async()=>{
  const source=fs.readFileSync(path.join(__dirname,'../authController/publicIdentityController.js'),'utf8');
  const exports={},stubs={'../models/userModel':{findOne:()=>({select(){return this},lean:async()=>null})},'../utils/publicIdentity':{},'../utils/adminCommerce':{}};
  vm.runInNewContext(source,{exports,console,require:id=>stubs[id]||require(id)});
  const res={set(){},sendStatus(n){this.statusCode=n}};
  await exports.setIdentity({user:{id:'user',role:'admin'},params:{kind:'business',id:'a'},body:{official:true}},res);
  assert.equal(res.statusCode,403);
});
