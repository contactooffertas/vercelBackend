'use strict';
const R=require('./courierRules');
const ACTIVE=['assigned','picked_up'], FRESH_MS=45000, INTERVAL_MS=12000, NEAR_METERS=300;
const parties=j=>[j.requester,j.buyer,j.seller,j.courierOwner].filter(Boolean);
const filter=uid=>({$or:['requester','buyer','seller','courierOwner'].map(k=>({[k]:uid}))});
const active=j=>ACTIVE.includes(j.state);
const clear={routePlan:1,routePlanAt:1,routeAttemptAt:1,tracking:1,trackingAt:1,nearPickupAt:1,nearDeliveryAt:1};
function sample(body){
 const coords=R.point(body?.coords),accuracy=body?.accuracy;
 if(typeof accuracy!=='number'||!Number.isFinite(accuracy)||accuracy<0||accuracy>150)throw R.fail(400,'Esperá una señal GPS más precisa.');
 return {coords,accuracy};
}
function near(coords,target,accuracy){return accuracy<=100&&R.km(coords,target)*1000+accuracy<=NEAR_METERS;}
function phase(j){return j.state==='assigned'?'pickup':'delivery';}
function fresh(at,now=Date.now()){return !!at&&now-+new Date(at)<=FRESH_MS&&now>=+new Date(at);}
function read(j){if(!j.tracking)return null;try{return JSON.parse(R.unseal(j.tracking,String(j._id)+':tracking').toString());}catch{return null;}}
function readPlan(j){if(!j.routePlan)return null;try{return JSON.parse(R.unseal(j.routePlan,String(j._id)+':routePlan').toString());}catch{return null;}}
function endpoints(j){if(!active(j)||!j.destination||!j.pickupPoint)return null;const dest=JSON.parse(R.unseal(j.destination,String(j._id)+':destination').toString());return {pickup:R.point(j.pickupPoint.coordinates),destination:R.point(dest.coordinates),pickupAddress:R.unseal(j.pickup,String(j._id)+':pickup').toString(),destinationAddress:dest.address};}
function coordinates(encoded){
 if(typeof encoded!=='string'||encoded.length>100000)return null;
 let i=0,lat=0,lng=0;const out=[];
 function number(){let value=0,shift=0,b;do{if(i>=encoded.length||shift>30)throw Error('polyline');b=encoded.charCodeAt(i++)-63;if(b<0||b>63)throw Error('polyline');value|=(b&31)<<shift;shift+=5;}while(b>=32);return value&1?~(value>>1):value>>1;}
 try{while(i<encoded.length){lat+=number();lng+=number();out.push(R.point([lng/1e5,lat/1e5]));if(out.length>4000)return null;}return out.length>=2?out:null;}catch{return null;}
}
function comment(value){const s=typeof value==='string'?value.trim().slice(0,300):'';if(/(?:\d[\s.-]*){7,}|[\w.+-]+@[\w.-]+\.[a-z]{2,}|https?:\/\//i.test(s))throw R.fail(400,'No incluyas datos personales, teléfonos, correos ni enlaces en la reseña.');return s;}
module.exports={ACTIVE,FRESH_MS,INTERVAL_MS,NEAR_METERS,parties,filter,active,clear,sample,near,phase,fresh,read,readPlan,endpoints,coordinates,comment};
