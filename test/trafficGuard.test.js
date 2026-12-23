const test = require('node:test');
const assert = require('node:assert/strict');
const { budget, protect } = require('../trafficGuard');
test('burst, refill and bounded eviction', () => {
  let now = 0;
  const take = budget(2, () => now);
  assert.ok(take('a',1));
  assert.equal(take('a',1),false);
  now += 60000;
  assert.ok(take('a',1));
  take('b',1); take('c',1);
  assert.ok(take('a',1));
});
test('isolation, preflight, oversized requests and retry', () => {
  function hit(url, ip='192.0.2.1', method='POST', headers={}) {
    const res = {setHeader(k,v){ this[k]=v; },status(code){this.code=code;return this;},json(){return this;}};
    return protect({url,path:url,method,headers,socket:{remoteAddress:ip}},res,()=>({code:200}));
  }
  for(let i=0;i<30;i++) assert.equal(hit('/api/auth/login').code,200);
  const denied = hit('/API/auth/login');
  assert.equal(denied.code,429);
  assert.equal(denied['Retry-After'],'10');
  assert.equal(hit('/api/auth/login','192.0.2.2').code,200);
  assert.equal(hit('/api/auth/login',undefined,'OPTIONS').code,200);
  assert.equal(hit('/api/products').code,200);
  assert.equal(hit('/'.repeat(8193)).code,414);
  assert.equal(hit('/upload',undefined,'POST',{'content-type':'multipart/form-data','content-length':'40000000'}).code,413);
});