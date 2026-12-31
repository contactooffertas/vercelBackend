const Product=require('../models/productoModel');
const Business=require('../models/businessModel');
const Service=require('../models/serviceProviderModel');
const {terms,rank,filter}=require('./catalogMatch');

const shopFields='name city logo verified rating totalRatings categories location blocked suspended address';
const allowed={blocked:{$ne:true},suspended:{$ne:true}};
async function lookup(q, suggest=false) {
  const v=require('./categoryVisibility');const disabled=await v.inactiveValues();
  const query=terms(q);
  const empty={products:[],businesses:[],services:[],approximate:false};
  if(!query.length || query.length>16)return empty;
  const cap=suggest?80:600;
  async function find(fuzzy) {
    const [shops,profiles,items]=await Promise.all([
      Business.find(v.and({...allowed,...filter(query,['name','categories','city','address'],fuzzy)},v.businessGuard(disabled)))
        .select(shopFields).limit(cap).lean().maxTimeMS(1600),
      Service.find({active:true,blocked:false,...filter(query,['displayName','trades','headline'],fuzzy)})
        .select('displayName trades headline').limit(cap).lean().maxTimeMS(1600),
      Product.find({paused:{$ne:true},blocked:{$ne:true},underReview:{$ne:true},stock:{$gt:0},
        ...filter(query,['name','category','description'],fuzzy),...v.productGuard(disabled)})
        .select('-adminNote -reviewNote -blockedReason -priceHistory')
        .limit(cap).populate('businessId',shopFields).lean().maxTimeMS(1600)
    ]);
    const ranked=(list,fields)=>list.map(item=>({...item,relevance:rank(query,fields(item),fuzzy,suggest)}))
      .filter(item=>item.relevance).sort((a,b)=>b.relevance-a.relevance);
    // Also allow queries combining a storefront name with a product.
    if (!suggest && !fuzzy && query.length>1) {
      const fragments=filter(query,['name']).$and;
      const possible=await Business.find(v.and({...allowed,$or:fragments},v.businessGuard(disabled)))
        .select('name').limit(100).lean().maxTimeMS(1000);
      const clauses=possible.flatMap(shop=>{
        const remaining=query.filter(t=>!rank([t],[shop.name]));
        if(!remaining.length || remaining.length===query.length)return [];
        return [{businessId:shop._id,...filter(remaining,['name','description','category'])}];
      });
      if(clauses.length){
        const extra=await Product.find({paused:{$ne:true},blocked:{$ne:true},underReview:{$ne:true},stock:{$gt:0},$or:clauses,...v.productGuard(disabled)})
          .select('-adminNote -reviewNote -blockedReason -priceHistory').limit(100)
          .populate('businessId',shopFields).lean().maxTimeMS(1200);
        const seen=new Set(items.map(p=>String(p._id)));
        items.push(...extra.filter(p=>!seen.has(String(p._id))));
      }
    }
    const products=ranked(items.filter(p=>p.businessId && !p.businessId.blocked && !p.businessId.suspended&&v.isVisible(p.businessId,disabled)).map(p=>({...p,businessId:v.cleanBusiness(p.businessId,disabled)})),
      p=>[p.name,p.category,p.description,p.businessId.name]);
    const businesses=ranked(shops.map(b=>v.cleanBusiness(b,disabled)),b=>[b.name,b.categories,b.city,b.address]);
    const services=ranked(profiles,p=>[p.displayName,p.trades,p.headline]);
    return {products,businesses,services,approximate:fuzzy};
  }
  const result=await find(false);
  if(suggest || result.products.length || result.services.length || result.businesses.length ||
     !query.some(w=>w.length>=5 && !/\d/.test(w)))return result;
  const similar=await find(true);
  return similar.products.length || similar.businesses.length || similar.services.length ? similar : empty;
}
module.exports=lookup;
