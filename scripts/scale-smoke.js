'use strict';
// Isolated HTTP load smoke test. No credentials, no Vercel/Atlas traffic.
// It exercises the exact production public-read helper against a synthetic
// 25ms read, not the real server or database. Results are not capacity claims.
const http=require('node:http');
const {performance}=require('node:perf_hooks');
const assert=require('node:assert/strict');
const {sharedRead}=require('../utils/sharedPublicRead');
const {batchUnread}=require('../utils/chatUnreadBatch');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function run(n){
 let reads=0;
 const cache=sharedRead(async()=>{reads++;await delay(25);return {categories:['Electronica','Mascotas']};},{ttlMs:60000});
 const server=http.createServer(async(req,res)=>{
  try{const data=await cache.get();res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(data));}
  catch{res.writeHead(500);res.end();}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const agent=new http.Agent({keepAlive:true,maxSockets:n});
 const started=performance.now();
 try{
  const results=await Promise.all(Array.from({length:n},()=>new Promise((resolve,reject)=>{
   const at=performance.now();
   const req=http.get({hostname:'127.0.0.1',port:server.address().port,path:'/categories',agent},res=>{
     let data='';res.setEncoding('utf8');res.on('data',chunk=>data+=chunk);
     res.on('end',()=>resolve({ok:res.statusCode===200&&JSON.parse(data).categories.length===2,ms:performance.now()-at}));
   });req.setTimeout(10000,()=>req.destroy(Error('timeout')));req.on('error',reject);
  })));
  const latencies=results.map(r=>r.ms).sort((a,b)=>a-b);
  let batchCalls=0;
  const model={aggregate:async()=>{batchCalls++;return [];}};
  await batchUnread(model,Array.from({length:n},(_,i)=>({_id:String(i)})),'synthetic-user',()=>null);
  const row={simultaneousRequests:n,successful:results.filter(r=>r.ok).length,metadataLoads:reads,elapsedMs:Math.round(performance.now()-started),p95Ms:Math.round(latencies[Math.ceil(n*.95)-1]),inboxConversations:n,unreadQueries:batchCalls};
  assert.equal(row.successful,n);assert.equal(reads,1);assert.equal(batchCalls,Math.ceil(n/100));console.log(JSON.stringify(row));
 }finally{agent.destroy();await new Promise(resolve=>server.close(resolve));}
}
(async()=>{for(const n of [100,500,1000])await run(n);})().catch(error=>{console.error(error);process.exitCode=1;});
