const ignore = new Set(('busco buscando necesito quiero comprar encontrar estoy para con sin por que del los las una unas unos dos tres hay tiene tienen tenes donde algun alguna alguien cerca rosario precio hoy nuevo nueva usado usada').split(' '));

function terms(text) {
  const words = String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'')
    .toLowerCase().match(/[a-z0-9]+/g) || [];
  return new Set(words.filter(w => !ignore.has(w) && (w.length >= 3 || /\d/.test(w)))
    .map(w => w.length > 4 ? w.replace(/s$/,'') : w));
}

function related(doc, profiles, products) {
  const query = terms(doc.title);
  const details = terms(doc.description);
  function score(name) {
    let points = 0;
    for (const word of terms(name)) {
      const weight = /^\d+$/.test(word) ? 1 : 4;
      points += query.has(word) ? weight * 3 : details.has(word) ? weight : 0;
    }
    return points;
  }
  const matches = new Map();
  for (const item of products) {
    const key = String(item.businessId);
    const points = score(item.name);
    if (points > (matches.get(key)?.points || 0))
      matches.set(key,{points,product:{id:String(item._id),name:item.name}});
  }
  const audience = new Set(doc.to);
  return profiles.filter(p => audience.has(String(p.owner)) && String(p.owner)!==doc.buyer)
    .map(p=>{
      const id = String(p._id);
      const match = matches.get(id);
      const name = p.displayName || p.name;
      return {id,name,service:doc.service,product:match?.product,
        relevance:(match?.points || 0)*100 + score(name+' '+(p.headline || ''))};
    })
    .sort((a,b)=>b.relevance-a.relevance || a.name.localeCompare(b.name,'es'))
    .slice(0,6).map(({relevance,...card})=>card);
}
module.exports = {related};
