// Distances refer exclusively to the destination or campus, never the visitor's GPS.
const {institutions,fold}=require("./lodgingInstitutions");
const R=6371008.8,rad=x=>x*Math.PI/180;
const pointOf=i=>[i.lng,i.lat];
const normalize=v=>fold(v).replace(/[^a-z0-9]+/g," ").trim();
const unrSlugs=["odontologia-unr","medicina-unr","bioquimica-unr","ingenieria-unr","siberia","psicologia-unr"];
const groups=[
 {slug:"unr",name:"Universidad Nacional de Rosario (UNR)",aliases:["unr","universidad unr","universidad nacional de rosario","universidad nacional de rosario unr","la unr"],slugs:unrSlugs},
 {slug:"area-salud-unr",name:"Área Salud UNR · Francia y Santa Fe",aliases:["francia y santa fe","santa fe y francia","francia santa fe","santa fe francia","avenida francia y santa fe","av francia y santa fe","area salud","area salud unr"],slugs:["odontologia-unr","medicina-unr","bioquimica-unr"]}
];
const findGroup=v=>{const key=normalize(v).replace(/ rosario(?: santa fe)?(?: argentina)?$/,"");return groups.find(g=>[g.slug,g.name,...g.aliases].some(a=>normalize(a)===key));};
const bySlugs=slugs=>institutions.filter(x=>slugs.includes(x.slug));
function distance(a,b){
 const dlat=rad(b[1]-a[1]),dlng=rad(b[0]-a[0]);
 const h=Math.sin(dlat/2)**2+Math.cos(rad(a[1]))*Math.cos(rad(b[1]))*Math.sin(dlng/2)**2;
 return 2*R*Math.asin(Math.sqrt(Math.min(1,Math.max(0,h))));
}
function ranked(point,candidates=institutions){
 return candidates.map(i=>({...i,distanceMeters:Math.round(distance(point,pointOf(i)))})).sort((a,b)=>a.distanceMeters-b.distanceMeters||a.slug.localeCompare(b.slug));
}
// The 1 km threshold only suggests educational institutions around the *destination*.
// It never excludes a lodging, even when a lodging is very far away.
function nearby(point){return ranked(point).filter(i=>i.distanceMeters<=1000);}
function destinationReference({intent,explicit,group,destination,student,favoritesOnly}){
 if(favoritesOnly)return {mode:"saved",label:"Hospedajes guardados",institutions:[],point:null};
 if(explicit)return {mode:"institution",label:explicit.name,institutions:[explicit,...nearby(pointOf(explicit)).filter(i=>i.slug!==explicit.slug)],point:pointOf(explicit),institution:explicit};
 if(destination)return {mode:"address",label:destination.label,institutions:student?nearby(destination.point):[],point:destination.point};
 if(student){
  if(intent.institution)return destinationReference({intent,explicit:intent.institution,student});
  const g=group||intent.group||(intent.generalUNR?groups[0]:null);
  const list=g?bySlugs(g.slugs):institutions;
  return {mode:"campuses",label:g?g.name:"Instituciones educativas de Rosario",institutions:list,point:null};
 }
 // Browsing ordinary accommodation does not require an address or GPS.
 return {mode:"general",label:"Hospedajes en Rosario",institutions:[],point:null};
}
function hasDistanceReference(ref){return Boolean(ref?.point||(ref?.mode==="campuses"&&ref.institutions.length));}
// Mongo expression: spherical distance from a lodging's stored GeoJSON coordinate.
// Clamp the haversine term against floating-point error. Same radius as distance().
function distanceExpression(point){
 const lat={$degreesToRadians:{$arrayElemAt:["$location.coordinates",1]}},lng={$degreesToRadians:{$arrayElemAt:["$location.coordinates",0]}};
 const dlat={$divide:[{$subtract:[lat,rad(point[1])]},2]},dlng={$divide:[{$subtract:[lng,rad(point[0])]},2]};
 const h={$add:[{$pow:[{$sin:dlat},2]},{$multiply:[{$cos:lat},Math.cos(rad(point[1])),{$pow:[{$sin:dlng},2]}]}]};
 return {$multiply:[2*R,{$asin:{$sqrt:{$min:[1,{$max:[0,h]}]}}}]};
}
function referenceStages(filter,ref){
 if(ref?.point)return [{$geoNear:{near:{type:"Point",coordinates:ref.point},key:"location",distanceField:"distanceMeters",spherical:true,query:filter}}];
 if(ref?.mode==="campuses"&&ref.institutions.length)return [{$match:filter},{$set:{distanceMeters:{$min:ref.institutions.map(i=>distanceExpression(pointOf(i)))}}}];
 return [{$match:filter}];
}
function annotate(row,ref){
 const coords=row.location?.coordinates;
 if(!Array.isArray(coords)||coords.length!==2||!coords.every(Number.isFinite))return row;
 if(ref?.mode==="general"||(ref?.mode==="address"&&!ref.institutions.length))return {...row,nearbyInstitutions:[],distanceReference:ref.mode==="address"?ref.label:undefined};
 const referenceInstitutions=ref?.institutions?.length?ref.institutions:institutions;
 const nearest=ranked(coords,referenceInstitutions);
 const educational=nearest.slice(0,3);
 const named=ref?.mode==="campuses"?nearest[0]?.name:ref?.mode==="institution"||ref?.mode==="address"?ref.label:undefined;
 return {...row,nearbyInstitutions:educational,distanceReference:named};
}
module.exports={groups,findGroup,distance,ranked,nearby,destinationReference,hasDistanceReference,referenceStages,annotate};
