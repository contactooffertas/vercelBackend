// A device credential only authorizes native delivery recovery, geofence lists,
// token renewal and revocation. Never use this middleware for general account APIs.
const {createHash}=require('node:crypto');
const validKey = key => typeof key==='string' && /^[a-f0-9]{64}$/.test(key);
const keyHash = key => createHash('sha256').update(key).digest('hex');
const MAX_AGE = 90*24*60*60*1000;
function deviceFilter(key,recipient,now=Date.now()) {
  if(!validKey(key)||typeof recipient!=='string'||!/^[a-f0-9]{24}$/i.test(recipient))return null;
  return {recoveryKeyHash:keyHash(key),user:recipient,active:true,recoveryExpiresAt:{$gt:new Date(now)}};
}
async function authenticate(req,res,next) {
  try {
    const filter=deviceFilter(req.get('X-RM-Device-Key'),req.get('X-RM-Recipient'));
    if(!filter)return res.sendStatus(401);
    const device=await require('../models/fcmDeviceModel').findOne(filter).lean();
    if(!device)return res.sendStatus(401);
    // Deleted accounts cannot continue using a device grant.
    if(!await require('../models/userModel').exists({_id:device.user}))return res.sendStatus(401);
    req.user={id:String(device.user)};
    req.nativeDevice=device;
    return next();
  } catch(err) { console.error('[native device access]',err.message);return res.sendStatus(500); }
}
module.exports={validKey,keyHash,MAX_AGE,deviceFilter,authenticate};
