// Reference points from public map data, not walking-route distances. Source attribution: OpenStreetMap contributors / GeoNames.
const institutions = [
 {slug:"odontologia-unr",name:"Facultad de Odontología UNR",aliases:["odontologia","odontologia unr"],address:"Santa Fe 3160",lat:-32.93985,lng:-60.66598,source:"https://mapcarta.com/es/24884052"},
 {slug:"medicina-unr",name:"Facultad de Ciencias Médicas UNR",aliases:["medicina","ciencias medicas"],address:"Santa Fe 3100",lat:-32.93996,lng:-60.66485,source:"https://www.openstreetmap.org/way/188242178"},
 {slug:"ingenieria-unr",name:"Facultad de Ingeniería UNR (Pellegrini)",aliases:["ingenieria","exactas","fceia"],address:"Av. Pellegrini 250",lat:-32.95925,lng:-60.62886111,source:"https://www.openstreetmap.org/way/383917146"},
 {slug:"siberia",name:"Ciudad Universitaria (La Siberia)",aliases:["siberia","cur","ciudad universitaria","arquitectura"],address:"Referencia: parada Ciudad Universitaria",lat:-32.96607,lng:-60.62426,source:"https://www.openstreetmap.org/node/4998612156"},
 {slug:"psicologia-unr",name:"Facultad de Psicología UNR",aliases:["psicologia","psicologia unr","facultad de psicologia"],address:"Riobamba 250 bis",lat:-32.96625,lng:-60.62319,source:"https://www.openstreetmap.org/node/5550448298"},
 {slug:"bioquimica-unr",name:"Facultad de Ciencias Bioquímicas y Farmacéuticas UNR",aliases:["bioquimica","bioquimica unr","farmacia","farmacia unr","ciencias bioquimicas"],address:"Suipacha 531",lat:-32.93878,lng:-60.66309,source:"https://www.openstreetmap.org/way/676881482"},
 {slug:"utn",name:"UTN Facultad Regional Rosario",aliases:["utn","tecnologica"],address:"Zeballos",lat:-32.95473,lng:-60.64378,source:"https://www.openstreetmap.org/way/187591366"},
 {slug:"uca",name:"Universidad Católica Argentina (UCA)",aliases:["uca","catolica argentina"],address:"Av. Pellegrini 3314",lat:-32.95119,lng:-60.6713,source:"https://www.openstreetmap.org/way/183938228"},
 {slug:"politecnico",name:"Instituto Politécnico Superior",aliases:["politecnico","ips"],address:"Ayacucho 1667",lat:-32.9587,lng:-60.62878,source:"https://www.openstreetmap.org/way/383917147"},
 {slug:"superior-de-comercio",name:"Escuela Superior de Comercio Libertador General San Martín",aliases:["superior de comercio","escuela de comercio"],address:"Balcarce 1240",lat:-32.94968,lng:-60.65357,source:"https://www.openstreetmap.org/node/4900334754"}
];
const fold=value=>String(value||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().trim();
const matchInstitution=q=>{const term=fold(q);return term?institutions.find(i=>[i.slug,i.name,...i.aliases].some(v=>fold(v)===term)):undefined;};
const subcategories=[
 {slug:"hoteles-aparts",name:"Hoteles / Aparts"},
 {slug:"pensiones-estudiantiles",name:"Pensiones estudiantiles"},
 {slug:"residencias-universitarias",name:"Residencias universitarias"},
 {slug:"habitaciones-temporarios",name:"Habitaciones / alquiler temporario"}
];
module.exports={institutions,matchInstitution,fold,subcategories};
