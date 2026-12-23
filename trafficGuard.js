'use strict';
const { isIP } = require('node:net');

// Local to one worker. Fixed memory, bounded work per request, no timers.
function budget(capacity = 16384, clock = Date.now) {
  const entries = new Map();
  return (key, burst, perMinute = burst) => {
    const now = clock();
    let item = entries.get(key);
    if (!item) {
      if (entries.size >= capacity) entries.delete(entries.keys().next().value);
      item = { left: burst, at: now };
      entries.set(key, item);
    }
    item.left = Math.min(burst, item.left + Math.max(0, now - item.at) * perMinute / 60000);
    item.at = now;
    if (item.left < 1) return false;
    item.left--;
    return true;
  };
}
const take = budget();
function client(req) {
  const h = req.headers;
  const addr = process.env.VERCEL === '1' ? h['x-vercel-forwarded-for'] || h['x-forwarded-for']
    : process.env.RENDER === 'true' ? h['x-forwarded-for'] : '';
  const ip = String(addr || '').split(',').pop().trim();
  return isIP(ip) ? ip : req.socket.remoteAddress || 'local';
}
function protect(req, res, next) {
  const ip = client(req);
  const stop = code => {
    res.setHeader('Cache-Control', 'private, no-store');
    if (code === 429) res.setHeader('Retry-After', '10');
    return res.status(code).json({ message: code === 429 ? 'Demasiadas solicitudes. Esperá 10 segundos.' : 'Solicitud demasiado grande.' });
  };
  if (req.url.length > 8192) return stop(414);
  if (!take('all:' + ip, 360, 720)) return stop(429);
  if (req.method === 'OPTIONS') return next();
  const path = req.path.replace(/\/+/g, '/').toLowerCase();
  const write = !['GET','HEAD'].includes(req.method);
  if (write && !take('write:' + ip, 100, 180)) return stop(429);
  if (write && /^\/api\/auth(\/|$)/.test(path) && !take('auth:' + ip, 30, 24)) return stop(429);
  if (/^\/api\/(search|health)(\/|$)/.test(path) && !take('query:' + ip, 80, 120)) return stop(429);
  if (/^multipart\//i.test(req.headers['content-type'] || '')) {
    if (Number(req.headers['content-length']) > 32 * 1024 * 1024) return stop(413);
    if (!take('upload:' + ip, 24, 30)) return stop(429);
  }
  return next();
}
module.exports = { budget, take, client, protect };
