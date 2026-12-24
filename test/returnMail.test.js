const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('solo para cuentas verificadas con consentimiento y 30 días, sin duplicar', async () => {
  const routes={}, messages=[];
  const row={_id:'test',enabled:true,claimedAt:null,version:'v1'};
  const user={email:'test@example.invalid'};
  const router={use(){},post(key,fn){routes[key]=fn},get(){}};
  let authorized=false;
  const mail={
    find(filter){
      assert.equal(filter.enabled,true);
      assert.equal(filter.claimedAt,null);
      assert.equal(filter.version,'v1');
      for (const key of ['consentAt','lastActive'])
        assert.ok(Math.abs(Date.now()-filter[key].$lte-30*86400000)<1000);
      return {sort:()=>({limit:()=>({lean:()=>[row]})})};
    },
    async findOneAndUpdate(q,change){
      if(row.claimedAt || !row.enabled || q.addressKey!==row.addressKey)return null;
      Object.assign(row,change.$set); return row;
    },
    async updateOne(q,change){Object.assign(row,change.$set)},
    async exists(){return row.enabled}
  };
  const mocks={
    express:{Router:()=>router},
    '../models/ReturnMail':mail,
    '../models/userModel':{findOne(q){assert.equal(q.verified,true);return {select:()=>({lean:()=>user})}},exists:()=>true},
    '../utils/returnJob':()=>authorized,
    '../middleware/authMiddleware':()=>{},
    '../utils/sendMail':async(...args)=>{messages.push(args);return {accepted:[user.email]}}
  };
  const code=fs.readFileSync(path.join(__dirname,'../routes/returnMail.js'),'utf8');
  const digest=new Function('require','process','module',code+'\nreturn digest;')(n=>mocks[n]||require(n),{env:{JWT_SECRET:'local-test'}},{});
  row.addressKey=digest(user.email);
  const run=()=>routes['/run']({headers:{}},{sendStatus:n=>n,json:v=>v});
  assert.equal(await run(),403);
  authorized=true;
  await Promise.all([run(),run()]);
  assert.equal(messages.length,1);
  assert.match(messages[0][4],/stop\/[a-f0-9]{64}$/);
  assert.equal(row.enabled,false);
  assert.ok(row.sentAt);
  assert.ok(!messages[0][3].includes('<img'));
});
