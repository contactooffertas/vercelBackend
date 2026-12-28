const test = require('node:test');
const assert = require('node:assert/strict');
const { area, recipients, view, clean, amount, validId } = require('../utils/wanted');
const buyer='a'.repeat(24), one='b'.repeat(24), two='c'.repeat(24);
const doc = {buyer,to:[one,two],unread:[one],expires:new Date(Date.now()+60000),
  names:{[one]:'Primero',[two]:'Segundo'},threads:{[one]:[{text:'público para uno'}],[two]:[{text:'privado del segundo'}]}};
test('deduplica propietarios y excluye al solicitante y registros sin dueño',()=>{
  const rows=[{owner:buyer},{owner:one,name:'A'},{owner:one,name:'B'},{owner:two,displayName:'C'},{}];
  assert.deepEqual([...recipients(rows,buyer).keys()],[one,two]);
});
test('filtra por radio en km con longitud antes de latitud',()=>{
  assert.deepEqual(area({}),{});
  assert.deepEqual(area({km:5,lng:-60.6,lat:-32.9}).location.$geoWithin.$centerSphere,[[-60.6,-32.9],5/6371]);
  assert.throws(()=>area({km:5}));
  assert.throws(()=>area({km:3,lng:10,lat:95}));
  assert.throws(()=>area({km:-5}));
});
test('solo el comprador ve todas las propuestas',()=>{
  const mine=view(doc,buyer), first=view(doc,one);
  assert.equal(mine.threads.length,2);
  assert.equal(mine.count,2);
  assert.equal(first.threads.length,1);
  assert.equal(first.unread,true);
  assert.equal(view(doc,two).unread,false);
  for(const secret of [buyer,two,'Segundo','privado del segundo'])assert.ok(!JSON.stringify(first).includes(secret));
  assert.throws(()=>view(doc,'d'.repeat(24)),{publicStatus:404});
});
test('estados de cierre y vencimiento',()=>{
  assert.equal(view(doc,buyer).open,true);
  assert.equal(view({...doc,closed:true},one).open,false);
  assert.equal(view({...doc,expires:new Date(0)},one).open,false);
});
test('rechaza importes, texto y claves inválidas',()=>{
  assert.equal(amount(21000),21000);
  assert.equal(amount(null),null);
  for(const v of [-1,{},1.5,0,'12'])assert.throws(()=>amount(v));
  assert.throws(()=>clean('  ',1,10));
  assert.throws(()=>clean('muy largo',1,4));
  assert.equal(validId('a.$unset'),false);
});
