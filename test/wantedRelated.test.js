const test = require('node:test');
const assert = require('node:assert/strict');
const {related} = require('../utils/wantedRelated');
const doc = {buyer:'me',to:['a','b','c'],service:false,title:'Busco dos cubiertas 175/65 R14',description:'Michelín'};
const shops = [{owner:'a',_id:'1',name:'Autos'},{owner:'b',_id:'2',name:'Gomería'},
  {owner:'c',_id:'3',name:'Neumáticos'},{owner:'other',_id:'4',name:'Ajeno'},{owner:'me',_id:'5',name:'Mi tienda'}];
test('prioriza productos, considera acentos y plurales y presenta una sola ficha por tienda',()=>{
  const cards=related(doc,shops,[{businessId:'2',name:'Cubierta R14',_id:'p'},
    {businessId:'2',name:'Cubierta Michelin 175 65 R14',_id:'q'},
    {businessId:'3',name:'Michelin',_id:'r'}]);
  assert.deepEqual(cards.map(c=>c.id),['2','3','1']);
  assert.equal(cards[0].product.id,'q');
  assert.equal(cards[2].product,undefined);
  assert.equal(cards[0].owner,undefined);
});
test('solo muestra perfiles destinatarios y distingue servicios de tiendas',()=>{
  assert.deepEqual(related(doc,shops.slice(3),[]),[]);
  const cards=related({...doc,service:true},[{owner:'a',_id:'8',displayName:'Taller'}],[]);
  assert.equal(cards[0].service,true);
  assert.equal(cards[0].name,'Taller');
});
