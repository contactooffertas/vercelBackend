const test=require('node:test');
const assert=require('node:assert/strict');
const changePause=require('../utils/productPause');
const owner='a'.repeat(24),id='b'.repeat(24),other='c'.repeat(24);
function setup(){
  const item={_id:id,user:owner,businessId:'shop',stock:7,price:1500,blocked:true};
  const Business={findOne:()=>({select:()=>({lean:async()=>({_id:'shop'})})})};
  const Product={findOneAndUpdate:async(filter,change)=>{
    if(!Object.entries(filter).every(([key,value])=>value&&typeof value==='object'&&Object.hasOwn(value,'$exists')
      ? Object.hasOwn(item,key)===value.$exists : value===item[key]))return null;
    return Object.assign(item,change.$set);
  }};
  return {item,apply:(uid,state)=>changePause(Product,Business,uid,id,state)};
}
test('pausar y volver a publicar conserva stock, precio y moderación',async()=>{
  const {item,apply}=setup();
  const before={...item};
  for(const paused of [true,true,false,false]){
    assert.deepEqual(await apply(owner,paused),{status:200,paused});
    assert.deepEqual(item,{...before,paused});
  }
});
test('no puede cambiar la pausa otro usuario ni otra tienda',async()=>{
  const {item,apply}=setup();
  assert.equal((await apply(other,true)).status,404);
  item.businessId='different';
  assert.equal((await apply(owner,true)).status,404);
  assert.equal(item.paused,undefined);
});
test('solo acepta booleanos y sesión válida',async()=>{
  const {apply}=setup();
  for(const value of [null,1,'false',{}])assert.equal((await apply(owner,value)).status,400);
  assert.equal((await apply(undefined,true)).status,400);
});

test('un producto reservado para una campaña no se puede pausar',async()=>{
  const {item,apply}=setup();item.promoReservation='campaign';
  assert.equal((await apply(owner,true)).status,404);
  assert.equal(item.paused,undefined);
});
