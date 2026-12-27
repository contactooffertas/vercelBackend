const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const issuer = 'https://token.actions.githubusercontent.com';
const audience = 'https://new-backend-lovat.vercel.app/api/tracking/interest/run';
let keys, until = 0;
module.exports = async function allowed(header) {
  if (!header || !header.startsWith('Bearer ') || header.length > 10000) return false;
  try {
    const token = header.slice(7);
    const parsed = jwt.decode(token, {complete:true});
    if (parsed?.header.alg !== 'RS256' || !parsed.header.kid) return false;
    if (!keys || Date.now() > until) {
      const response = await fetch(issuer+'/.well-known/jwks',{signal:AbortSignal.timeout(5000)});
      if (!response.ok) return false;
      keys = (await response.json()).keys;
      until = Date.now() + 300000;
    }
    const jwk = keys.find(k=>k.kid===parsed.header.kid && k.kty==='RSA');
    if (!jwk) return false;
    const claims = jwt.verify(token,crypto.createPublicKey({key:jwk,format:'jwk'}),
      {algorithms:['RS256'],issuer,audience,maxAge:'10m'});
    const repo = 'contactooffertas/vercelbackend';
    return claims.repository_id==='1169656975' && claims.repository.toLowerCase()===repo &&
      claims.ref==='refs/heads/main' && ['schedule','workflow_dispatch'].includes(claims.event_name) &&
      claims.workflow_ref.toLowerCase()===repo+'/.github/workflows/product-interest.yml@refs/heads/main';
  } catch {return false;}
};
