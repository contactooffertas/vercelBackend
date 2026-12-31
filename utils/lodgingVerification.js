'use strict';
const crypto=require('node:crypto');
const documentKinds=['address','authorization','safety'];
const photoKinds=['front','room','common'];
const kinds=[...documentKinds,...photoKinds];
const day=86400000;
const maxBytes=750*1024;
function isImage(buffer,mime){
 if(!Buffer.isBuffer(buffer)||buffer.length<32||buffer.length>maxBytes)return false;
 if(mime==='image/jpeg')return buffer[0]===255&&buffer[1]===216&&buffer[2]===255&&buffer.at(-2)===255&&buffer.at(-1)===217;
 if(mime==='image/png')return buffer.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))&&buffer.subarray(-12).equals(Buffer.from('0000000049454e44ae426082','hex'));
 return false;
}
function publicFilter(now=new Date()){return {category:'hospedaje',active:true,blocked:false,verificationStatus:'approved',addressVerified:true,photosVerified:true,verifiedUntil:{$gt:now}};}
function canSubmit(status,proofs,now=new Date()){const valid=proofs.filter(p=>new Date(p.expiresAt)>now);const photos=photoKinds.map(k=>valid.find(p=>p.kind===k));return ['draft','rejected'].includes(status||'draft')&&kinds.every(k=>valid.some(p=>p.kind===k))&&photos.every(p=>typeof p?.hash==='string')&&new Set(photos.map(p=>p.hash)).size===3;}
function approvalValid(body,now=new Date()){
 const until=new Date(body?.verifiedUntil);
 return body?.address===true&&body?.authorization===true&&body?.safety===true&&body?.photos===true&&typeof body.reference==='string'&&body.reference.trim().length>=15&&body.reference.length<=500&&until>now&&until.getTime()<=now.getTime()+180*day;
}
function key(){const secret=process.env.LODGING_EVIDENCE_SECRET||process.env.JWT_SECRET;if(!secret||secret.length<20)throw new Error('Falta clave de protección documental');return Buffer.from(crypto.hkdfSync('sha256',secret,'rosario-market-lodging','evidence-v1',32));}
function encrypt(buffer,scope){const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key(),iv);cipher.setAAD(Buffer.from(scope));return {data:Buffer.concat([cipher.update(buffer),cipher.final()]),iv,tag:cipher.getAuthTag()};}
function decrypt(doc,scope){const cipher=crypto.createDecipheriv('aes-256-gcm',key(),doc.iv);cipher.setAAD(Buffer.from(scope));cipher.setAuthTag(doc.tag);return Buffer.concat([cipher.update(doc.data),cipher.final()]);}
// Accept a numbered street, separately specified locality, and no unit/personal details.
function exactAddress(street,number,locality){
 if(typeof street!=='string'||typeof number!=='string'||typeof locality!=='string')return null;
 street=street.trim();number=number.trim();locality=locality.trim();
 if(street.length<3||street.length>100||!/[\p{L}]/u.test(street)||!/^\d{1,6}[a-zA-Z]?$/.test(number)||Number.parseInt(number,10)<1||locality.length<2||locality.length>50||!/[\p{L}]/u.test(locality))return null;
 return {street,number,locality,address:street+' '+number+', '+locality+', Santa Fe, Argentina'};
}
// Public photos are JPEG; drop EXIF, GPS, comments and application metadata.
// Also require reasonable dimensions, an image frame and a scan.
function normalizePhoto(buffer,mime){
 if(mime!=='image/jpeg'||!isImage(buffer,mime))return null;
 const parts=[buffer.subarray(0,2)];let p=2,frame=false,scan=false;
 while(p<buffer.length-2){
  if(buffer[p]!==255)return null;
  const start=p;while(buffer[p]===255)p++;
  const marker=buffer[p++];if(marker===0xd9||marker===0||marker===0xd8||marker===0x01||marker>=0xd0&&marker<=0xd7||p+2>buffer.length)return null;
  const len=buffer.readUInt16BE(p);if(len<2||p+len>buffer.length-2)return null;
  if([0xc0,0xc1,0xc2].includes(marker)){
   if(len<8||frame)return null;
   const h=buffer.readUInt16BE(p+3),w=buffer.readUInt16BE(p+5);if(w<240||h<180||w>2400||h>2400||w*h>4000000)return null;frame=true;
  }
  if(marker===0xda){
   if(!frame)return null;scan=true;parts.push(buffer.subarray(start,p+len));p+=len;
   const scanStart=p;
   while(p<buffer.length-2){if(buffer[p]!==255){p++;continue;}let q=p+1;while(q<buffer.length&&buffer[q]===255)q++;if(buffer[q]===0||buffer[q]>=0xd0&&buffer[q]<=0xd7){p=q+1;continue;}break;}
   parts.push(buffer.subarray(scanStart,p));continue;
  }
  if(!(marker>=0xe0&&marker<=0xef)&&marker!==0xfe)parts.push(buffer.subarray(start,p+len));p+=len;
 }
 if(!frame||!scan||p!==buffer.length-2)return null;
 parts.push(buffer.subarray(-2));return Buffer.concat(parts);
}
module.exports={documentKinds,photoKinds,exactAddress,normalizePhoto,kinds,day,maxBytes,isImage,publicFilter,canSubmit,approvalValid,encrypt,decrypt};
