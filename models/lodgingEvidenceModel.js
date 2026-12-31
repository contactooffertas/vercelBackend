const mongoose=require('mongoose');
const {kinds}=require('../utils/lodgingVerification');
const schema=new mongoose.Schema({
 lodging:{type:mongoose.Schema.Types.ObjectId,required:true,index:true},
 owner:{type:mongoose.Schema.Types.ObjectId,required:true,index:true},
 revision:{type:String,required:true},
 kind:{type:String,enum:kinds,required:true},
 mime:{type:String,enum:['image/jpeg','image/png'],required:true},
 hash:{type:String,required:true},
 data:{type:Buffer,required:true,select:false},iv:{type:Buffer,required:true,select:false},tag:{type:Buffer,required:true,select:false},
 expiresAt:{type:Date,required:true}
},{timestamps:true});
schema.index({lodging:1,revision:1,kind:1},{unique:true});
schema.index({expiresAt:1},{expireAfterSeconds:0});
module.exports=mongoose.model('LodgingEvidence',schema);
