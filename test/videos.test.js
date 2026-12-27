const SOURCE=require('node:fs').readFileSync(require.resolve('../routes/videos'),'utf8');
const assert=require('node:assert/strict');
const routes={},router={use(){}};for(const m of ['get','post','delete','patch','put'])router[m]=(k,...f)=>routes[m+k]=f;
const owner='1'.repeat(24),user='2'.repeat(24),id='3'.repeat(24),shop='4'.repeat(24);
let c={_id:id,owner,shop,title:'TV',duration:28,status:'live',asset:'test',likes:[],saved:[],reporters:[]},s={_id:shop,owner,name:'Tienda',blocked:false,cuotaSuscriptor:false};
const chain=x=>({lean:()=>x,select(){return this}});
const clips={findById:()=>chain(c),aggregate:async pipeline=>{
 const match=pipeline[0].$match;return c&&match.status===c.status&&!s.blocked?[{...c,biz:s}]:[]},
updateOne:async(q,u)=>{if(q.status&&c.status!==q.status)return {modifiedCount:0};Object.assign(c,u.$set);return {modifiedCount:1}},
deleteOne:async()=>{c=null},findOneAndUpdate:(q,u)=>{if(u.$addToSet)c.saved=[...new Set([...c.saved,user])];return chain(c)}};
const mocks={express:{Router:()=>router},mongoose:{Schema:class{static Types={ObjectId:String};index(){}},models:{MarketClip:clips,ClipHidden:{findById:()=>chain(null)}},Types:{ObjectId:String}},
multer:Object.assign(()=>({single:()=>()=>{throw Error("unexpected upload")}}),{memoryStorage:()=>({})}),
'../middleware/authMiddleware':(req,res,next)=>req.user?next():res.sendStatus(401),
'../models/businessModel':{collection:{name:'shops'},findById:()=>chain(s),findOne:()=>chain(s),updateOne:async(q,u)=>Object.assign(s,u.$set)},
'../config/cloudinary':{url:()=>'',uploader:{destroy:async()=>({result:'ok'})}},
'../models/userModel':{exists:async()=>true},'../utils/contentPolicy':{findForbiddenInObjectAsync:async()=>null}};
new Function('require','module','fetch',SOURCE)(k=>mocks[k],{},async()=>({ok:true,headers:new Headers(),status:200,arrayBuffer:async()=>new ArrayBuffer(16)}));
function call(key,who,body={},role='user'){
 return new Promise((resolve,reject)=>{
 let status=200;const res={set(){return this},status(n){status=n;return this},json(data){resolve({status,data})},sendStatus(n){resolve({status:n})},end(){resolve({status})}};
 const req={headers:who?{authorization:'test'}:{},params:{id},query:{},body,user:who?{id:who,role}:null};let n=0;
 function next(){Promise.resolve(routes[key][n++](req,res,next)).catch(reject)}next();
 })
}
(async()=>{
assert.equal((await call('get/')).data.items.length,1);
assert.equal((await call('get/:id/media')).status,200);
assert.equal((await call('post/')).status,401);
assert.equal((await call('post/',owner)).status,403);
assert.equal((await call('delete/:id',user)).status,404);
assert.equal((await call('put/:id/reaction',user,{field:'saved',value:true})).data.saved,true);
assert.equal((await call('post/:id/report',user,{reason:'Spam'})).status,200);
assert.equal((await call('get/')).data.items.length,0);
assert.equal((await call('get/:id/media')).status,404);
assert.equal((await call('get/:id/media',owner)).status,404);
assert.equal((await call('get/:id/media',user,{},'admin')).status,200);
assert.equal((await call('post/:id/moderate',user,{action:'restore'})).status,403);
assert.equal((await call('post/:id/moderate',user,{action:'restore'},'admin')).status,200);
assert.equal((await call('get/:id/media')).status,200);
c.status='review';
assert.equal((await call('post/:id/moderate',user,{action:'block'},'admin')).status,200);
assert.equal(s.blocked,true);
c.status='live';assert.equal((await call('get/:id/media')).status,404);
c.status='review';await call('post/:id/moderate',user,{action:'delete'},'admin');assert.equal(c,null);
console.log('17 comprobaciones OK')
})()