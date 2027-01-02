function literal(value){
  return typeof value==='string'?value.trim().slice(0,100).replace(/[.*+?^${}()|[\]\\]/g,'\\$&'):'';
}
function params(input, fallback=20){
  const positive=(v,d,max)=>Number.isSafeInteger(Number(v))&&Number(v)>0?Math.min(Number(v),max):d;
  return {search:literal(input.search),limit:positive(input.limit,fallback,100),page:positive(input.page,1,100000)};
}
async function shops(Business,query,sort,skip,limit){
  return Business.find(query)
    .select('name city logo verified blocked blockedReason suspended virtualStore owner strikeCount cuotaSuscriptor fechaPago fechaFinaliza createdAt')
    .sort({...sort,_id:-1}).skip(skip).limit(limit)
    .populate({path:'owner',select:'name email role',skipInvalidIds:true}).lean();
}
async function decorate(rows,Featured,Product,now){
  if(!rows.length)return [];
  const ids=rows.map(b=>b._id);
  const [offers,counts]=await Promise.all([
    Featured.find({business:{$in:ids},active:true,endDate:{$gte:now}}).sort({endDate:1}).lean(),
    Product.aggregate([
      {$match:{businessId:{$in:ids},featuredPaid:true,featuredUntil:{$gte:now}}},
      {$group:{_id:'$businessId',count:{$sum:1}}}
    ])
  ]);
  const byShop=new Map(offers.map(f=>[String(f.business),f]));
  const totals=new Map(counts.map(c=>[String(c._id),c.count]));
  return rows.map(b=>({...b,featuredInfo:byShop.get(String(b._id))||null,featuredProductsCount:totals.get(String(b._id))||0}));
}
module.exports={params,literal,shops,decorate};
