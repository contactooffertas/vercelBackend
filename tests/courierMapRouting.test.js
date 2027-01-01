'use strict';
const assert=require('node:assert/strict'),test=require('node:test'),M=require('../utils/courierMapRouting'),T=require('../utils/courierTracking');
const a=[-60.65,-32.95],b=[-60.648,-32.949],corner=[-60.65,-32.949];
const sample={ok:true,json:async()=>({code:'Ok',routes:[{distance:305,duration:60,geometry:{coordinates:[a,corner,b]}}]})};
test('OSRM map routes respect vehicle mode and preserve all street geometry',async()=>{
 let calls=0;
 const route=await M.mapRoadRoute(a,b,{env:{},vehicle:'motorcycle',consume:async()=>true,fetcher:async(url,opts)=>{calls++;assert.match(url,/routing\.openstreetmap\.de\/routed-car\/route\/v1\/driving\//);assert.match(url,/geometries=geojson/);assert.match(opts.headers['User-Agent'],/RosarioMarket/);return sample;}});
 assert.equal(calls,1);assert.equal(route.method,'osm-road');assert.deepEqual(route.coordinates,[a,corner,b]);assert.equal(route.distanceKm,.305);
 assert.equal(M.endpoint('bicycle',{}).base.includes('/routed-bike/'),true);
 assert.equal(M.endpoint('motorcycle',{COURIER_PUBLIC_OSRM:'0'}),null);
});
test('Rejected or unbudgeted route never produces fabricated geometry',async()=>{
 let calls=0;
 assert.equal(await M.mapRoadRoute(a,b,{env:{},consume:async()=>false,fetcher:async()=>{calls++;return sample}}),null);
 assert.equal(calls,0);
 assert.equal(await M.mapRoadRoute(a,b,{env:{},consume:async()=>true,fetcher:async()=>({ok:true,json:async()=>({code:'NoRoute'})})}),null);
 const wrong={ok:true,json:async()=>({code:'Ok',routes:[{distance:700,duration:60,geometry:{coordinates:[[-60.66,-32.95],b]}}]})};
 assert.equal(await M.mapRoadRoute(a,b,{env:{},consume:async()=>true,fetcher:async()=>wrong}),null);
});
test('Route is reused along street segments and recalculated only after an actual deviation/cooldown',()=>{
 const route={method:'osm-road',coordinates:[a,corner,b]};
 const now=100000;
 assert.equal(M.needsRoute(corner,route,0,now),false);
 assert.equal(M.needsRoute([-60.66,-32.95],route,now-1000,now),false);
 assert.equal(M.needsRoute([-60.66,-32.95],route,now-31000,now),true);
 assert.equal(M.needsRoute(a,null,0,now),true);
 assert.equal(T.clear.routePlan,1);assert.equal(T.clear.routeAttemptAt,1);
});
