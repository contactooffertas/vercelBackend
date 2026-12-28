const validId = value => typeof value === 'string' && /^[a-f0-9]{24}$/.test(value);
function check(ok, message, status = 400) {
  if (!ok) throw Object.assign(new Error(message), { publicStatus: status });
}
function clean(value, min, max) {
  const text = typeof value === 'string' ? value.trim() : '';
  check(text.length >= min && text.length <= max, 'Revisá la extensión del texto.');
  return text;
}
function amount(value) {
  if (value == null || value === '') return null;
  check(Number.isSafeInteger(value) && value > 0 && value <= 999999999, 'Ingresá un importe válido en pesos.');
  return value;
}
// Only inline JPEGs produced by the photo picker. Reject remote URLs, metadata
// segments, oversized dimensions and malformed marker lengths.
function wantedPhoto(value) {
  if (value == null || value === '') return null;
  const message = 'Foto inválida. Elegí otra imagen.';
  const prefix = 'data:image/jpeg;base64,';
  check(typeof value === 'string' && value.length <= 76000 && value.startsWith(prefix),message);
  const bytes = Buffer.from(value.slice(prefix.length),'base64');
  check(prefix + bytes.toString('base64') === value && bytes.length >= 32 &&
    bytes.readUInt16BE(0) === 0xffd8 && bytes.readUInt16BE(bytes.length-2) === 0xffd9,message);
  let frame = false;
  for (let i=2; i+4<bytes.length;) {
    const tag = bytes.readUInt16BE(i);
    const size = bytes.readUInt16BE(i+2);
    check(size>=2 && i+2+size < bytes.length-2,message);
    if (tag===0xffda) {
      check(frame && size>=8,message);
      return value;
    }
    check([0xffe0,0xffc0,0xffc2,0xffc4,0xffdb,0xffdd].includes(tag),message);
    if (tag===0xffc0 || tag===0xffc2) {
      check(!frame && size>=11,message);
      const h = bytes.readUInt16BE(i+5), w = bytes.readUInt16BE(i+7);
      check(h>0 && w>0 && h<=960 && w<=960,message);
      frame = true;
    }
    i+=size+2;
  }
  check(false,message);
}
function area({km = 0, lat, lng}) {
  if (km === 0) return {};
  check([1,3,5,10,25].includes(km) && Number.isFinite(lat) && Math.abs(lat) <= 90 &&
    Number.isFinite(lng) && Math.abs(lng) <= 180 && (lat || lng), 'Revisá tu ubicación y el radio.');
  return {location: {$geoWithin: {$centerSphere: [[lng, lat], km / 6371]}}};
}
function recipients(rows, buyer) {
  const result = new Map();
  for (const row of rows) {
    const id = String(row.owner);
    if (validId(id) && id !== buyer) result.set(id, row.name || row.displayName);
  }
  return result;
}
function view(doc, uid) {
  const mine = doc.buyer === uid;
  check(mine || doc.to.includes(uid), 'Aviso no disponible.', 404);
  const { _id, photo, title, description, label, budget, km, expires, created, updated, closed } = doc;
  const threads = Object.entries(doc.threads).filter(([id]) => mine || id === uid)
    .map(([id, messages]) => ({id, name:doc.names[id], messages}));
  return { ...(mine && doc.shareKey ? {shareKey:doc.shareKey} : {}), _id, photo, title, description, label, budget, km, expires, created, updated, closed, mine,
    open: !closed && doc.expires > new Date(), unread: doc.unread.includes(uid),
    count: mine ? doc.to.length : undefined, threads };
}
async function deleteClosed(box,id,uid) {
  check(validId(id) && validId(uid),'Aviso no disponible.',404);
  // Check ownership and closure in the same write, including for direct API calls.
  const result = await box.deleteOne({_id:id,buyer:uid,closed:true});
  check(result.deletedCount===1,'Solo podés borrar avisos propios que ya estén cerrados.',409);
}
module.exports = { deleteClosed, wantedPhoto, validId, check, clean, amount, area, recipients, view };
