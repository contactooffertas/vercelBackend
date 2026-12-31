// Parse search intent independently of publication/verification eligibility.
const {institutions,fold,matchInstitution}=require("./lodgingInstitutions");
const normalized=value=>fold(value).replace(/[^a-z0-9]+/g," ").trim();
const escapeRegex=value=>value.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
const types=[
 {slug:"hoteles-aparts",terms:["hotel","hoteles","apart","aparts","apart hotel","aparthotel","apart hoteles","hoteles aparts"]},
 {slug:"pensiones-estudiantiles",terms:["pension","pensiones","pension estudiantil","pensiones estudiantiles"]},
 {slug:"residencias-universitarias",terms:["residencia","residencias","residencia universitaria","residencias universitarias"]},
 {slug:"habitaciones-temporarios",terms:["habitacion","habitaciones","alquiler temporario","alquileres temporarios","habitaciones alquiler temporario"]}
];
const broad=new Set(["","hospedaje","hospedajes","alojamiento","alojamientos","alquiler","alquileres","alquiler estudiantes","alquiler para estudiantes","estudiante","estudiantes","rosario","hospedaje en rosario","alojamientos en rosario","universidad","facultad","facultades"]);
function parseLodgingQuery(query){
 let term=normalized(query);
 let institution=matchInstitution(query)||institutions.find(i=>[i.name,i.slug,...i.aliases].some(v=>normalized(v)===term));
 let generalUNR=false;
 if(institution)return {institution,generalUNR,term:"",type:null};
 // A faculty mentioned after a proximity phrase is the reference, not a property-name filter.
 const vicinity=term.match(/^(.*?)\b(?:cerca de|cerca del|cerca a|proximo a|proxima a)\s+(.*)$/);
 if(vicinity){
  const destination=vicinity[2].replace(/^(?:la |el |de la )/,"");
  institution=institutions.find(i=>[i.name,i.slug,...i.aliases].some(v=>normalized(v)===destination));
  if(institution)term=vicinity[1].trim();
 }
 if(!institution){
  const group=term.match(/^(?:(.*?)\s+)?(?:unr|universidad nacional de rosario)$/);
  if(group){generalUNR=true;term=(group[1]||"").replace(/\s*(?:cerca de|cerca del|cerca a|cerca|en|de la|de)$/,"").trim();}
 }
 term=term.replace(/\s+en rosario$/,"").replace(/\s+para estudiantes$/,"").trim();
 if(broad.has(term))term="";
 const type=types.find(t=>t.terms.includes(term))||null;
 return {institution,generalUNR,term,type};
}
function queryClause(intent,allowedSlugs){
 if(!intent.term)return null;
 if(intent.type){
  const {slug,terms}=intent.type;
  // The declared type stays authoritative, but a different type whose name contains
  // "Hotel" can also match the user's free-text search.
  const textTerms=terms.map(escapeRegex).join("|");
  return {$or:[...(allowedSlugs.includes(slug)?[{subtype:slug}]:[]),{searchText:{$regex:"(?:^|[^a-z0-9])(?:"+textTerms+")(?:$|[^a-z0-9])"}}]};
 }
 const words=intent.term.split(" ").filter(Boolean);
 return {$and:words.map(word=>({searchText:{$regex:escapeRegex(word)}}))};
}
function chooseReference(intent,explicit,coords){
 // A specific faculty takes precedence unless the user explicitly chose another.
 const institution=explicit||intent.institution||(!coords&&intent.generalUNR?institutions.find(i=>i.slug==="siberia"):null);
 return {institution:institution||null,point:institution?[institution.lng,institution.lat]:coords||null};
}
function sortFor(sort,point,alternatives=false){
 if(alternatives)return point?"nearest":"recommended";
 return sort;
}
function searchStages(filter,point){
 return point?[{$geoNear:{near:{type:"Point",coordinates:point},key:"location",distanceField:"distanceMeters",spherical:true,query:filter}}]:[{$match:filter}];
}
function canSuggest({favoritesOnly,hasFilters,page,rows}){
 return !favoritesOnly&&hasFilters&&page===0&&rows.length===0;
}
module.exports={parseLodgingQuery,queryClause,chooseReference,sortFor,searchStages,canSuggest};
