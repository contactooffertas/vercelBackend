const assert=require('node:assert/strict'),fs=require('node:fs')
const handlers={},sent=[]
let order={_id:'order1',user:'buyer',businessId:'shop',status:'pending',save:async()=>{}}
const shop={_id:'shop',owner:'seller'},model={findById:()=>order,findOneAndUpdate:async(q,u)=>{if(q.status!==order.status)return null;Object.assign(order,u.$set);return order}}
const query=v=>({select:()=>({lean:()=>v})})
const router={};for(const m of ['get','delete','post','put','patch'])router[m]=(path,...f)=>handlers[path]=f.at(-1)
const mocks={'../models/orderModel':model,'../models/businessModel':{findOne:({owner})=>query(owner==='seller'?shop:null),findById:()=>query(shop)},'../routes/pushRoute':{notifyUsers:async(ids,data)=>{sent.push([ids[0],data.url]);return {totalDelivered:1}}},express:{Router:()=>router}}
function run(p){let m={};new Function('module','require',fs.readFileSync(__dirname+'/../'+p+'.js','utf8'))(m,k=>mocks[k]||{});return m.exports}
const notify=mocks['../utils/orderNotice']=run('utils/orderNotice')
run('routes/orderRoute')
async function act(path,id){let status=200;await handlers['/:id/'+path]({user:{id},params:{id:'order1'},app:{get:()=>null}},{json(){},status(n){status=n;return this},sendStatus(n){status=n}});return status}
;(async()=>{
assert.equal(await act('accept','buyer'),403)
await notify(order,'created')
assert.equal(await act('accept','seller'),200)
assert.equal(await act('accept','seller'),409)
assert.equal(await act('ship','seller'),200)
assert.equal(await act('ship','seller'),400)
assert.equal(await act('keep','buyer'),200)
assert.deepEqual(sent,[['seller','/ordenes'],['buyer','/panel?tab=purchases'],['buyer','/panel?tab=purchases'],['seller','/ordenes']])
assert.equal(order.status,'delivered')
console.log("Avisos y permisos OK")
})()