const test=require("node:test"),assert=require("node:assert/strict");
const {parseLodgingQuery,queryClause,sortFor,canSuggest}=require("../utils/lodgingSearch");
const {destinationReference,referenceStages}=require("../utils/lodgingDestinations");
const {publicFilter}=require("../utils/lodgingVerification");
const {institutions,subcategories}=require("../utils/lodgingInstitutions");
const slugs=subcategories.map(s=>s.slug);
test("UNR is a broad location search, not a business-name constraint",()=>{
 for(const q of ["UNR","Universidad Nacional de Rosario","unr!"]){
  const intent=parseLodgingQuery(q);assert.equal(intent.generalUNR,true);assert.equal(queryClause(intent,slugs),null);
  const reference=destinationReference({intent,student:true});
  assert.equal(reference.mode,"campuses");assert.equal(reference.point,null);
  assert.ok(reference.institutions.some(i=>i.slug==="odontologia-unr"));
  assert.ok(reference.institutions.some(i=>i.slug==="psicologia-unr"));
 }
});
test("faculty reference and property type can be searched together",()=>{
 const intent=parseLodgingQuery("Hoteles cerca de Medicina");
 assert.equal(intent.institution.slug,"medicina-unr");assert.equal(intent.type.slug,"hoteles-aparts");
 const reference=destinationReference({intent,student:true});assert.equal(reference.institution.slug,"medicina-unr");
 const selected=destinationReference({intent,explicit:institutions.find(i=>i.slug==="utn"),student:true});assert.equal(selected.institution.slug,"utn");
});
test("plural hotel search matches approved listing name even if declared as a temporary room",()=>{
 const c=queryClause(parseLodgingQuery("Hoteles"),slugs);
 assert.equal(c.$or[0].subtype,"hoteles-aparts");
 assert.ok(new RegExp(c.$or[1].searchText.$regex).test("hotel lens suipacha 1950 habitaciones-temporarios"));
 assert.ok(!new RegExp(c.$or[1].searchText.$regex).test("superhotelero"));
 assert.deepEqual(queryClause(parseLodgingQuery("Hotel Lens"),slugs).$and.map(x=>x.searchText.$regex),["hotel","lens"]);
});
test("geo distance has no maximum; suggested results retain all publication guards",()=>{
 const filter={...publicFilter(new Date("2026-12-31")),subtype:{$in:slugs}};
 const [stage]=referenceStages(filter,{point:[-60.64,-32.95]});
 assert.deepEqual(stage.$geoNear.query,filter);
 assert.equal(stage.$geoNear.maxDistance,undefined);
 assert.equal(filter.verificationStatus,"approved");assert.equal(filter.active,true);assert.equal(filter.blocked,false);
 assert.equal(filter.addressVerified,true);assert.equal(filter.photosVerified,true);assert.ok(filter.verifiedUntil.$gt);
 assert.equal(sortFor("nearest",[-60.64,-32.95]),"nearest");
 assert.equal(sortFor("rating",[-60.64,-32.95],true),"nearest");
 assert.equal(sortFor("price",null,true),"recommended");
});
test("suggestions only broaden empty first pages, and never broaden saved favorites",()=>{
 assert.ok(canSuggest({favoritesOnly:false,hasFilters:true,page:0,rows:[]}));
 for(const overrides of [{favoritesOnly:true},{hasFilters:false},{page:1},{rows:[{}]}])assert.equal(canSuggest({favoritesOnly:false,hasFilters:true,page:0,rows:[],...overrides}),false);
});
