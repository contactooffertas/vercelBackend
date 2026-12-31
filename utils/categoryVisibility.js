const Category=require("../models/categoryModel");
const {categoryQueryValues,normalizeCategory}=require("./categories");
async function inactiveValues(){
 const slugs=await Category.distinct("slug",{active:false});
 return [...new Set(slugs.flatMap(categoryQueryValues))];
}
const productGuard=values=>values.length?{category:{$nin:values}}:{};
const businessGuard=values=>values.length?{$or:[{categories:{$exists:false}},{categories:{$size:0}},{categories:{$elemMatch:{$nin:values}}}]}:{};
const and=(query,guard)=>Object.keys(guard).length?{$and:[query,guard]}:query;
const isVisible=(business,values)=>!business?.categories?.length||business.categories.some(c=>!values.includes(c)&&!values.includes(normalizeCategory(c)));
function cleanBusiness(b,values){if(!b)return b;return {...b,categories:(b.categories||[]).filter(c=>!values.includes(c)&&!values.includes(normalizeCategory(c)))};}
module.exports={inactiveValues,productGuard,businessGuard,and,isVisible,cleanBusiness};
