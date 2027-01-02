const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
test('private order bell uses owner filters, unread flags and only necessary fields',async()=>{
 const handlers={},router={};for(const m of ['get','delete','post','put','patch'])router[m]=(path,...f)=>handlers[path]=f.at(-1);
 let filter,fields,populated;
 const query={select(v){fields=v;return this},populate(k,v){populated=v;return this},sort(){return this},lean:async()=>[{_id:'one',status:'pending',user:{name:'Comprador'}}]};
 const stubs={express:{Router:()=>router},'../models/orderModel':{find(q){filter=q;return query}},'../models/businessModel':{findOne:()=>({lean:async()=>({_id:'shop'})})},mongoose:{model:()=>({find:()=>({select:()=>({lean:async()=>[{_id:'product'}]})})})}};
 new Function('module','require',fs.readFileSync(__dirname+'/../routes/orderRoute.js','utf8'))({},k=>stubs[k]||{});
 const response=()=>({set(k,v){assert.equal(v,'private, no-store');return this},json(v){this.data=v;return this},status(n){throw Error('unexpected '+n)}});
 let res=response();await handlers['/my']({user:{id:'buyer'},query:{notices:'1'}},res);
 assert.equal(filter.user,'buyer');assert.equal(filter.hiddenPurchases.$ne,'buyer');assert.equal(filter.buyerStatusSeenAt,null);assert.ok(!fields.includes('items'));
 res=response();await handlers['/seller']({user:{id:'seller'},query:{notices:'1'}},res);
 assert.equal(filter.hiddenSales.$ne,'seller');assert.equal(filter.sellerSeenAt,null);assert.equal(filter.$and[0].$or[0].businessId,'shop');assert.equal(populated,'name');assert.equal(res.data[0].buyer.name,'Comprador');assert.equal(res.data[0].user,undefined);
});
