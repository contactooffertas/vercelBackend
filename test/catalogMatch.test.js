const test=require('node:test');
const assert=require('node:assert/strict');
const {terms,rank,filter}=require('../utils/catalogMatch');
const score=(q,name,extra='',fuzzy=false)=>rank(terms(q),[name,extra],fuzzy);
test('precisión del producto antes que el rubro',()=>{
  assert.ok(score('dónde comprar zapatillas','Zapatilla blanca'));
  assert.equal(score('zapatillas','Remera','Ropa y Moda'),0);
  assert.equal(score('comida para perros','Comida para gatos','Mascotas'),0);
  assert.equal(score('pan','Pantalla HD'),0);
  assert.ok(score('jarro de acero','Jarro de acero')>score('jarro de acero','Kit','incluye jarro de acero'));
});
test('tildes, plurales, sinónimos y categorías',()=>{
  assert.ok(score('cubiertas','Neumático'));
  assert.ok(score('celulares','Teléfono'));
  assert.ok(score('electricista','Juan','Electricidad'));
  assert.ok(score('tecnologia','Tablet','Tecnología'));
  assert.ok(score('presentes srl','Presentes SRL'));
  assert.ok(score('zapatillas rojas','Zapatilla roja'));
});
test('errores leves solo en segunda pasada, sin cambiar medidas',()=>{
  assert.equal(score('zapatilas','zapatillas'),0);
  assert.ok(score('zapatilas','zapatillas','',true));
  assert.ok(score('camrea','camera','',true));
  assert.equal(score('175/65 R14','175/65 R15','',true),0);
  assert.equal(score('iphone 12','iPhone 120','',true),0);
  assert.equal(score('','Arroz'),0);
});
test('candidatos de Mongo incluyen nombres con acentos y términos equivalentes',()=>{
  for(const [q,name] of [['cubiertas','Neumático'],['zapatilas','Zapatillas'],['telefono','Teléfono']]){
    assert.ok(filter(terms(q),['name'],true).$and[0].$or[0].name.test(name));
  }
  assert.ok(rank(terms('za'),['Zapatillas'],false,true));
});
test('combina el producto y el nombre del comercio',()=>{
  assert.ok(rank(terms('jarro Presentes SRL'),['Jarro de acero','Hogar','','Presentes SRL']));
  assert.equal(rank(terms('jarro Presentes SRL'),['Jarro de acero','Hogar','','Otra tienda']),0);
});
