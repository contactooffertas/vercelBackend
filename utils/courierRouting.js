'use strict';
const R=require('./courierRules');
// Use only a dedicated, explicitly configured Routes key; never reuse unrelated keys.
// No calls to public demonstration servers and no new billing activation.
async function roadRoute(a,b,{fetcher=fetch,key=process.env.COURIER_GOOGLE_ROUTES_KEY,geometry=false,vehicle="motorcycle"}={}){
 const straight=R.km(a,b);
 if(!key)return null;
 const waypoint=([longitude,latitude])=>({location:{latLng:{latitude,longitude}}});
 try{
  const response=await fetcher('https://routes.googleapis.com/directions/v2:computeRoutes',{
   method:'POST',signal:AbortSignal.timeout(2500),headers:{'Content-Type':'application/json','X-Goog-Api-Key':key,'X-Goog-FieldMask':'routes.distanceMeters,routes.duration'+(geometry?',routes.polyline.encodedPolyline':'')},
   body:JSON.stringify({origin:waypoint(a),destination:waypoint(b),travelMode:geometry&&vehicle==='bicycle'?'BICYCLE':'DRIVE',...(geometry&&vehicle==='bicycle'?{}:{routingPreference:'TRAFFIC_AWARE'})})
  });
  if(!response.ok)return null;
  const route=(await response.json()).routes?.[0],distance=route?.distanceMeters/1000;
  const seconds=typeof route?.duration==='string'&&/^\d+(\.\d+)?s$/.test(route.duration)?Number(route.duration.slice(0,-1)):NaN;
  if(!Number.isFinite(distance)||distance<Math.max(0,straight*.95)||!Number.isFinite(seconds)||seconds<=0)return null;
  // Out-of-area real routes are rejected by the pricing rule, not silently approximated.
  return {distanceKm:distance,durationMinutes:Math.max(1,Math.ceil(seconds/60)),method:'google-road',...(geometry?{coordinates:require('./courierTracking').coordinates(route.polyline?.encodedPolyline)}:{})};
 }catch{return null;}
}
module.exports={roadRoute};
