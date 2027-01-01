const test=require("node:test"),assert=require("node:assert/strict");
const {institutions}=require("../utils/lodgingInstitutions");
const {groups,findGroup,distance,nearby,destinationReference,hasDistanceReference,referenceStages,annotate}=require("../utils/lodgingDestinations");
const {parseLodgingQuery,queryClause}=require("../utils/lodgingSearch");
const med=institutions.find(i=>i.slug==="medicina-unr"),od=institutions.find(i=>i.slug==="odontologia-unr");
const point=[med.lng,med.lat],make=(input)=>destinationReference({intent:parseLodgingQuery(""),student:true,...input});
test("UNR and Universidad UNR select multiple genuine faculties rather than current GPS",()=>{
 for(const q of ["UNR","Universidad UNR","Universidad Nacional de Rosario","Hoteles cerca de la UNR"]){
  const intent=parseLodgingQuery(q),ref=make({intent,coords:[-61.12,-33.54]});
  assert.equal(ref.mode,"campuses");assert.equal(ref.point,null);
  assert.equal(ref.institutions.length,6);assert.ok(ref.institutions.some(i=>i.slug==="psicologia-unr"));
 }
});
test("Francia y Santa Fe recognizes the health campus, not Psychology",()=>{
 for(const q of ["Francia y Santa Fe","Santa Fe y Francia","Av. Francia y Santa Fe, Rosario"]){
  const g=findGroup(q);assert.equal(g.slug,"area-salud-unr");
  const ref=make({intent:parseLodgingQuery(q)});
  assert.equal(ref.institutions.length,3);assert.ok(!ref.institutions.some(i=>i.slug==="psicologia-unr"));
 }
 assert.ok(nearby(point).some(i=>i.slug===od.slug));assert.ok(!nearby(point).some(i=>i.slug==="psicologia-unr"));
});
test("arbitrary selected address has priority and no maximum lodging distance",()=>{
 const ref=make({destination:{point,label:"Dirección elegida"},coords:[-61.12,-33.54]});
 assert.deepEqual(ref.point,point);assert.ok(ref.institutions.length>=2);
 const filter={verificationStatus:"approved",active:true};
 const [stage]=referenceStages(filter,ref);
 assert.deepEqual(stage.$geoNear.query,filter);assert.equal(stage.$geoNear.maxDistance,undefined);
 assert.equal(stage.$geoNear.distanceField,"distanceMeters");
});
test("general stays browse immediately without GPS; selected destination orders by distance; favorites independently accessible",()=>{
 const general=make({student:false});
 assert.equal(general.mode,"general");assert.equal(general.point,null);assert.equal(hasDistanceReference(general),false);
 assert.deepEqual(referenceStages({active:true},general),[{$match:{active:true}}]);
 assert.deepEqual(annotate({location:{coordinates:point}},general).nearbyInstitutions,[]);
 assert.equal(make({student:false,intent:parseLodgingQuery("UNR")}).mode,"general");
 const ref=make({student:false,destination:{point,label:"Lugar de trabajo"}});
 assert.equal(ref.mode,"address");assert.equal(ref.institutions.length,0);assert.deepEqual(ref.point,point);assert.equal(hasDistanceReference(ref),true);
 const saved=make({student:false,favoritesOnly:true});assert.equal(saved.mode,"saved");assert.equal(hasDistanceReference(saved),false);
});
test("campus search orders by minimum distance across its faculties and card carries its own nearest name",()=>{
 const ref=make({group:groups[0]});const stages=referenceStages({active:true},ref);
 assert.deepEqual(stages[0],{$match:{active:true}});
 assert.equal(stages[1].$set.distanceMeters.$min.length,6);
 const item=annotate({location:{coordinates:point},distanceMeters:0},ref);
 assert.equal(item.distanceReference,med.name);assert.equal(item.nearbyInstitutions[0].distanceMeters,0);
 assert.ok(item.nearbyInstitutions[1].distanceMeters<200);
 assert.equal(distance(point,point),0);
 assert.ok(distance(point,[-61.12,-33.54])>60000);
});
test("specific faculty reference takes priority over broad search and is never overwritten by visitor location",()=>{
 const ref=make({explicit:od,intent:parseLodgingQuery("UNR"),coords:[-61.12,-33.54]});
 assert.equal(ref.mode,"institution");assert.deepEqual(ref.point,[od.lng,od.lat]);
 const card=annotate({location:{coordinates:point}},ref);
 assert.equal(card.distanceReference,od.name);
});
