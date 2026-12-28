const standard = [
  'Electricista','Gasista','Plomero','Cerrajero','Refrigeración','Técnico','Albañil',
  'Pintor','Jardinero','Limpieza','Gerontólogo/a','Acompañante terapéutico',
  'Enfermero/a','Cuidador/a de adulto mayor','Cuidado de pacientes'
];
const normalize = value => value.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
  .replace(/[^a-z0-9]+/g,' ').trim();
function variants(label) {
  const base = normalize(label.replace(/\/a\b/g,''));
  const names = new Set([label,base]);
  if (base==='acompanante terapeutico') {
    for (const noun of ['acompanante','acompanantes'])
      for (const ending of ['o','os','a','as']) names.add(noun+' terapeutic'+ending);
  } else if (base==='cuidador de adulto mayor') {
    for(const noun of ['cuidador','cuidadora','cuidadores','cuidadoras'])
      for(const suffix of ['de adulto mayor','de adultos mayores']) names.add(noun+' '+suffix);
  } else if (base==='gerontologo'||base==='enfermero'||/^(plomero|cerrajero|tecnico|jardinero)$/.test(base)) {
    for(const stem of base==='gerontologo'?['gerontolog','gerentolog']:[base.slice(0,-1)])
      for(const ending of ['o','os','a','as']) names.add(stem+ending);
    if(base==='gerontologo') names.add('gerontologia');
    if(base==='enfermero') names.add('enfermeria');
  } else if (/ista$/.test(base)) names.add(base+'s');
  else if (base==='pintor'||base==='albanil') names.add(base+'es');
  return [...names];
}
function tradeOptions(trades) {
  const lookup = new Map(), result = [];
  for (const label of [...standard,...trades]) {
    if(typeof label!=='string'||!normalize(label)) continue;
    let option = lookup.get(normalize(label));
    if(!option) {
      option = {key:'s:'+label,label:'Oficio · '+label,aliases:standard.includes(label)?variants(label):[label]};
      result.push(option);
      for(const alias of option.aliases) lookup.set(normalize(alias),option);
    } else if (!option.aliases.includes(label)) option.aliases.push(label);
  }
  return result.sort((a,b)=>a.label.localeCompare(b.label,'es'));
}
module.exports = {tradeOptions};
