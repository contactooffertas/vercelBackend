const {test} = require("node:test");
const assert = require("node:assert/strict");
const {planGallery, galleryFields, publicIds} = require("../utils/productGallery");
const legacy={image:"a",imagePublicId:"id-a"};
const gallery={...legacy,images:["a","b","c"],imagePublicIds:["id-a","id-b","id-c"]};
test("one, two or three photos in selected order",()=>{
 for(let n=1;n<=3;n++){const files=Array(n).fill({});assert.equal(planGallery(null,{gallery:JSON.stringify(files.map((_,file)=>({file})))},files).length,n);}
});
test("legacy cover and new photo can be ordered",()=>assert.deepEqual(planGallery(legacy,{gallery:'[{"file":0},{"url":"a"}]'},[{}]),[{file:0},{url:"a",id:"id-a"}]));
test("delete and reorder existing photos without new upload",()=>assert.deepEqual(galleryFields(planGallery(gallery,{gallery:'[{"url":"c"},{"url":"b"}]'},[])),{image:"c",imagePublicId:"id-c",images:["c","b"],imagePublicIds:["id-c","id-b"]}));
test("reject unrelated, repeated, empty, excess images",()=>{
 for(const order of [[],[{url:"other"}],[{url:"a"},{url:"a"}],[{url:"a"},{url:"b"},{url:"c"},{file:0}]])assert.throws(()=>planGallery(gallery,{gallery:JSON.stringify(order)},[]),{status:400});
});
test("legacy client keeps secondary photos",()=>assert.deepEqual(planGallery(gallery,{},[{}]),[{file:0},{url:"b",id:"id-b"},{url:"c",id:"id-c"}]));
test("cleanup IDs are unique",()=>assert.deepEqual(publicIds(gallery),["id-a","id-b","id-c"]));
