'use strict';
// One bounded cache per explicitly public read. No user data, timers or unbounded keys.
// Concurrent reads share one loader; failures are not cached. Invalidation does not
// let an older in-flight read overwrite a new generation.
function sharedRead(loader,{ttlMs=15000,clock=Date.now}={}) {
  let generation=0, cached=false, value, expiresAt=0, pending=null;
  function get(){
    const now=clock();
    if(cached&&now<expiresAt)return Promise.resolve(value);
    if(pending)return pending;
    const revision=generation;
    const task=Promise.resolve().then(loader).then(result=>{
      if(revision===generation){value=result;cached=true;expiresAt=clock()+ttlMs;}
      return result;
    }).finally(()=>{if(pending===task)pending=null;});
    pending=task;
    return task;
  }
  function invalidate(){generation++;cached=false;value=undefined;expiresAt=0;pending=null;}
  return {get,invalidate};
}
// Only use for a response identical for every visitor. No authenticated, personalized,
// coordinate-dependent, checkout, inventory, messaging or delivery data.
function publicMetadataHeaders(req,res){
  if(req.headers.authorization||req.headers.cookie||Object.keys(req.query||{}).length){
    res.set('Cache-Control','private, no-store');
  }else{
    res.set('Cache-Control','public, max-age=15, s-maxage=30');
  }
}
module.exports={sharedRead,publicMetadataHeaders};
