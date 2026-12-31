'use strict';
const crypto=require('node:crypto');
const kinds=['address','authorization','safety'];
const day=86400000;
const maxBytes=750*1024;
function isImage(buffer,mime){
 if(!Buffer.isBuffer(buffer)||buffer.length<32||buffer.length>maxBytes)return false;
 if(mime==='image/jpeg')return buffer[0]===255&&buffer[1]===216&&buffer[2]===255&&buffer.at(-2)===255&&buffer.at(-1)===217;
 if(mime==='image/png')return buffer.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))&&buffer.subarray(-12).equals(Buffer.from('0000000049454e44ae426082','hex'));
 return false;
}
function publicFilter(now=new Date()){return {category:'hospedaje',active:true,blocked:false,verificationStatus:'approved',addressVerified:true,verifiedUntil:{$gt:now}};}
function canSubmit(status,proofs,now=new Date()){return ['draft','rejected'].includes(status||'draft')&&kinds.every(k=>proofs.some(p=>p.kind===k&&new Date(p.expiresAt)>now));}
function approvalValid(body,now=new Date()){
 const until=new Date(body?.verifiedUntil);
 return body?.address===true&&body?.authorization===true&&body?.safety===true&&typeof body.reference==='string'&&body.reference.trim().length>=15&&body.reference.length<=500&&until>now&&until.getTime()<=now.getTime()+180*day;
}
function key(){const secret=process.env.LODGING_EVIDENCE_SECRET||process.env.JWT_SECRET;if(!secret||secret.length<20)throw new Error('Falta clave de protección documental');return Buffer.from(crypto.hkdfSync('sha256',secret,'rosario-market-lodging','evidence-v1',32));}
function encrypt(buffer,scope){const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key(),iv);cipher.setAAD(Buffer.from(scope));return {data:Buffer.concat([cipher.update(buffer),cipher.final()]),iv,tag:cipher.getAuthTag()};}
function decrypt(doc,scope){const cipher=crypto.createDecipheriv('aes-256-gcm',key(),doc.iv);cipher.setAAD(Buffer.from(scope));cipher.setAuthTag(doc.tag);return Buffer.concat([cipher.update(doc.data),cipher.final()]);}
module.exports={kinds,day,maxBytes,isImage,publicFilter,canSubmit,approvalValid,encrypt,decrypt};
