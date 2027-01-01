'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),T=require('../utils/courierTracking');
test('Trip tracking tolerates only accurate in-zone positions and marks stale samples',()=>{
 const p=[-60.65,-32.95];assert.deepEqual(T.sample({coords:p,accuracy:20}),{coords:p,accuracy:20});
 assert.throws(()=>T.sample({coords:p,accuracy:151}));assert.throws(()=>T.sample({coords:[0,0],accuracy:2}));
 assert.equal(T.near(p,p,10),true);assert.equal(T.near(p,p,110),false);
 assert.equal(T.near(p,[-60.65,-32.953],10),false);
 assert.equal(T.fresh(new Date(1000),46000),true);assert.equal(T.fresh(new Date(1000),46001),false);
 assert.equal(T.active({state:'delivery_reported'}),false);
});
test('GPS and address access stays limited to trip participants; cleanup at end',()=>{
 assert.deepEqual(T.filter('uid'),{$or:[{requester:'uid'},{buyer:'uid'},{seller:'uid'},{courierOwner:'uid'}]});
 const s=fs.readFileSync(require.resolve('../routes/courierRoute'),'utf8');
 assert.ok(s.includes("courierOwner:uid,state:{$in:T.ACTIVE}"));
 assert.ok(s.includes('...T.filter(uid)'));
 assert.ok(s.includes("pickup:1,destination:1,pickupPoint:1,...T.clear"));
 assert.ok(s.includes("field+'.createdAt'"));
 assert.throws(()=>T.comment('Tel 3411234567'));assert.equal(T.comment('Muy amable'),'Muy amable');
});
