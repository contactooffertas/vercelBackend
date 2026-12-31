'use strict';
const {nextState,publicStage}=require('./promoRules');
// Public reads do not need a transaction when neither state nor notice changes.
// Every due transition still re-reads and writes within the existing transaction.
function needsRefresh(c,now=Date.now()){
  if(!c)return false;
  const state=nextState(c,now,c.entries.length);
  const stage=publicStage({...c,status:state});
  return state!==c.status||Boolean(stage&&!(c.notices||[]).some(n=>n.stage===stage));
}
async function readPublicCampaign(find,refresh,clock=Date.now){
  const c=await find();
  return needsRefresh(c,clock())?refresh():c;
}
// These exact metadata routes do not return product prices. Keep the original
// transaction guard for all other reads and every write (including checkout).
const metadataPaths=new Set([
  '/api/search/categories','/api/business/contact-admin','/api/business/verified-identities',
  '/api/products/public-stats','/api/products/featured-businesses'
]);
function requiresPromoCheck(method,url){
  if(method!=='GET'&&method!=='HEAD')return true;
  const path=String(url||'').split('?')[0].toLowerCase().replace(/\/+$/,'');
  return !metadataPaths.has(path);
}
module.exports={needsRefresh,readPublicCampaign,requiresPromoCheck};
