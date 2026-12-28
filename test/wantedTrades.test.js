const test = require('node:test');
const assert = require('node:assert/strict');
const {tradeOptions} = require('../utils/wantedTrades');
test('Agrupa variantes sin mezclar oficios',()=>{
  const list = tradeOptions(['Gerontóloga','gerentologo','ACOMPAÑANTES TERAPÉUTICOS','acompanante terapeutico','Mecánico','mecanico']);
  for(const [key,raw] of [['Gerontólogo/a','Gerontóloga'],['Gerontólogo/a','gerentologo'],['Acompañante terapéutico','ACOMPAÑANTES TERAPÉUTICOS'],['Acompañante terapéutico','acompanante terapeutico'],['Mecánico','mecanico']])
    assert.deepEqual(list.filter(item=>item.aliases.includes(raw)).map(item=>item.key),['s:'+key]);
  assert.ok(tradeOptions([]).some(o=>o.aliases.includes('acompanantes terapeutico')));
});
test('El enlace solo aparece en el panel del creador',()=>{
  const {view}=require('../utils/wanted');
  const doc={buyer:'a',shareKey:'secret',to:['b'],threads:{},unread:[]};
  assert.equal(view(doc,'a').shareKey,'secret');
  assert.equal(view(doc,'b').shareKey,undefined);
  assert.throws(()=>view(doc,'c'));
});
