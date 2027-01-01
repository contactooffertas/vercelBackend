'use strict';
const R=require('./courierRules');
const PUBLIC='https://routing.openstreetmap.de';
const PUBLIC_MAX_DAY=120, PUBLIC_INTERVAL_MS=2000;
const ROUTE_RETRY_MS=30000, MAX_OFF_ROUTE_M=90;
// The public OSRM service is already used by "Cómo llegar". Only incidental map
// display uses this capped fallback; dispatch and prices do not depend on it.
// Dedicated OSRM endpoints can be configured for sustained traffic.
function endpoint(vehicle,env=process.env){
 const bicycle=vehicle==='bicycle',configured=bicycle?env.COURIER_OSRM_BIKE_URL:env.COURIER_OSRM_CAR_URL;
 if(configured){
  try{const url=new URL(configured);if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)return null;
   const base=url.href.replace(/\/$/,'');return {base,public:base.startsWith(PUBLIC+'/')||url.hostname==='router.project-osrm.org',profile:bicycle?'bicycle':'motorcycle'};
  }catch{return null;}
 }
 if(env.COURIER_PUBLIC_OSRM==='0')return null;
 return {base:PUBLIC+(bicycle?'/routed-bike':'/routed-car')+'/route/v1/driving',public:true,profile:bicycle?'bicycle':'motorcycle'};
}
function isRoad(route){return route?.method==='osm-road'&&Array.isArray(route.coordinates)&&route.coordinates.length>=2;}
function offRoute(coords,route){
 if(!isRoad(route))return Infinity;
 const scale=Math.cos(coords[1]*Math.PI/180);let best=Infinity;
 for(let i=0;i<route.coordinates.length-1;i++){
  const a=route.coordinates[i],b=route.coordinates[i+1],dx=(b[0]-a[0])*scale,dy=b[1]-a[1],den=dx*dx+dy*dy;
  const t=den?Math.max(0,Math.min(1,((coords[0]-a[0])*scale*dx+(coords[1]-a[1])*dy)/den)):0;
  best=Math.min(best,R.km(coords,[a[0]+t*(b[0]-a[0]),a[1]+t*(b[1]-a[1])])*1000);
 }
 return best;
}
function needsRoute(coords,route,lastChecked,now=Date.now()){
 return (!isRoad(route)||offRoute(coords,route)>MAX_OFF_ROUTE_M)&&(!lastChecked||now-lastChecked>=ROUTE_RETRY_MS);
}
async function mapRoadRoute(a,b,{vehicle='motorcycle',fetcher=fetch,consume=async()=>false,env=process.env}={}){
 R.point(a);R.point(b);const service=endpoint(vehicle,env);if(!service)return null;
 try{
  if(service.public&&!await consume())return null;
  // Public map requests include coordinates only; no names, account or shipment ID.
  const pair=[a,b].map(x=>x.map(n=>n.toFixed(5)).join(',')).join(';');
  const response=await fetcher(service.base+'/'+pair+'?overview=full&geometries=geojson&steps=false&generate_hints=false',{
   headers:{'User-Agent':'RosarioMarket/1.0 (https://rosariomarket.com.ar)','Accept':'application/json','Referer':'https://rosariomarket.com.ar/'},signal:AbortSignal.timeout(5000)
  });
  if(!response.ok)return null;
  const body=await response.json(),route=body?.routes?.[0],coords=route?.geometry?.coordinates,distance=route?.distance,duration=route?.duration;
  if(body.code!=='Ok'||!Array.isArray(coords)||coords.length<2||coords.length>5000||!Number.isFinite(distance)||distance<Math.max(0,R.km(a,b)*950)||!Number.isFinite(duration)||duration<0)return null;
  const geometry=coords.map(R.point);
  if(R.km(a,geometry[0])>.2||R.km(b,geometry[geometry.length-1])>.2)return null;
  return {coordinates:geometry,distanceKm:distance/1000,durationMinutes:Math.max(1,Math.ceil(duration/60)),origin:a,method:'osm-road',profile:service.profile};
 }catch{return null;}
}
module.exports={endpoint,mapRoadRoute,isRoad,offRoute,needsRoute,PUBLIC_MAX_DAY,PUBLIC_INTERVAL_MS,ROUTE_RETRY_MS,MAX_OFF_ROUTE_M};
