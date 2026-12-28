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
  const { _id, title, description, label, budget, km, expires, created, updated, closed } = doc;
  const threads = Object.entries(doc.threads).filter(([id]) => mine || id === uid)
    .map(([id, messages]) => ({id, name:doc.names[id], messages}));
  return { _id, title, description, label, budget, km, expires, created, updated, closed, mine,
    open: !closed && doc.expires > new Date(), unread: doc.unread.includes(uid),
    count: mine ? doc.to.length : undefined, threads };
}
module.exports = { validId, check, clean, amount, area, recipients, view };
