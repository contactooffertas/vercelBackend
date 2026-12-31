'use strict';
// Bound public catalog requests; the existing affiliate selection screen asks for up to 1,000.
const MAX_CATALOG_LIMIT=1000;
const MAX_ROTATING_LIMIT=100;
function catalogLimit(value,fallback,max=MAX_CATALOG_LIMIT){
  const n=Number.parseInt(String(value??''),10);
  return Number.isFinite(n)&&n>0?Math.min(n,max):fallback;
}
function literalProductSearch(value){
  return String(value??'').slice(0,120).replace(/[.*+?^$${}()|[\]\\]/g,'\\$&');
}
// Internal moderation and historic prices are not needed by public product cards.
const PUBLIC_PRODUCT_SELECT='-priceHistory -adminNote -reviewNote -blockedReason';
const PUBLIC_PRODUCT_PROJECT={priceHistory:0,adminNote:0,reviewNote:0,blockedReason:0};
module.exports={MAX_CATALOG_LIMIT,MAX_ROTATING_LIMIT,catalogLimit,literalProductSearch,PUBLIC_PRODUCT_SELECT,PUBLIC_PRODUCT_PROJECT};
