const mongoose = require('mongoose');
const schema = new mongoose.Schema({
  _id: mongoose.Schema.Types.ObjectId, enabled: {type:Boolean, default:false},
  addressKey:{type:String,index:true}, challenge:String, requestedAt:Date, expires:Date, attempts:Number,
  consentAt:Date, version:String, lastActive:Date, stoppedAt:Date, stopKey:String,
  claimedAt:Date, sentAt:Date, failedAt:Date
});
schema.index({enabled:1,claimedAt:1,lastActive:1});
module.exports = mongoose.model('ReturnMail',schema);
