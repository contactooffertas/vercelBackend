// Keep model numbers and sizes exact. Only words of five letters or more
// qualify for a single typo, and only in the second pass.
const filler = new Set(('a al de del el la los las y o un una unos unas en con para por que donde puedo comprar venden busco estoy buscando necesito quiero conseguir hay cerca mi mio precio precios').split(' '));
const synonyms = [
  ['celular','telefono','smartphone'],['notebook','laptop'],['computadora','pc'],
  ['tv','televisor'],['cubierta','neumatico'],['comida','alimento'],
  ['plomero','plomeria'],['electricista','electricidad'],['enfermero','enfermera','enfermeria'],
  ['zapatilla','zapa'],['lavanderia','tintoreria']
];
function words(value) {
  return String(value || '').toLowerCase().replace(/ñ/g,'\u0001').normalize('NFD')
    .replace(/[\u0300-\u036f]/g,'').replace(/\u0001/g,'ñ').match(/[a-zñ0-9]+/g) || [];
}
function stem(s) {
  if (/\d/.test(s)) return s;
  if (s.length>5 && /[lrn]es$/.test(s)) return s.slice(0,-2);
  return s.length>4 && /[aeiou]s$/.test(s) ? s.slice(0,-1) : s;
}
function terms(q) {
  const tokens=words(q).filter(w=>!filler.has(w));
  return [...new Set(tokens.filter(w=>tokens.length===1 || w!=='rosario' || tokens[0]==='rosario').map(stem))];
}
function variants(w) {
  return synonyms.find(group=>group.includes(w)) || [w];
}
function near(a,b) {
  if(a.length<5 || /\d/.test(a+b) || Math.abs(a.length-b.length)>1) return false;
  if(a.length>b.length) [a,b]=[b,a];
  let i=0;
  while(i<a.length && a[i]===b[i]) i++;
  if(a.length!==b.length) return a.slice(i)===b.slice(i+1);
  return a.slice(i+1)===b.slice(i+1) ||
    (a[i]===b[i+1] && a[i+1]===b[i] && a.slice(i+2)===b.slice(i+2));
}
function rank(query, fields, fuzzy=false, suggest=false) {
  if(!query.length) return 0;
  const tokens=fields.map(field=>words(field).map(stem));
  let total=0;
  for(const term of query) {
    const alternatives=variants(term);
    let best=0;
    for(const [i,row] of tokens.entries()) {
      for(const token of row) {
        const points=term===token ? 12 : alternatives.includes(token) ? 9 :
          term.length>=(suggest?2:4) && !/\d/.test(term) && token.startsWith(term) ? 7 :
          fuzzy && near(term,token) ? 4 : 0;
        best=Math.max(best,points*(i===0?4:i===1?2:1));
      }
    }
    if(!best)return 0;
    total+=best;
  }
  return total+(tokens[0].join(' ')===query.join(' ')?100:0);
}
// Build only from normalized alphanumeric tokens, never raw regular expressions.
function filter(query, fields, fuzzy=false) {
  const accents={a:'[aá]',e:'[eé]',i:'[ií]',o:'[oó]',u:'[uúü]'};
  return {$and:query.map(term=>{
    const parts=[...variants(term)];
    if(fuzzy && term.length>=5 && !/\d/.test(term)){
      const n=Math.floor(term.length/2);
      parts.push(term.slice(0,n),term.slice(n+1));
    }
    const pattern=parts.map(t=>t.replace(/[aeiou]/g,c=>accents[c])).join('|');
    return {$or:fields.map(key=>({[key]:new RegExp(pattern,'i')}))};
  })};
}
module.exports={terms,rank,filter};
