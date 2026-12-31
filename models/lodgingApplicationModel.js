const mongoose=require('mongoose');
const schema=new mongoose.Schema({
 lodging:{type:mongoose.Schema.Types.ObjectId,ref:'Lodging',required:true},
 applicant:{type:mongoose.Schema.Types.ObjectId,ref:'User',required:true,index:true},
 owner:{type:mongoose.Schema.Types.ObjectId,ref:'User',required:true,index:true},
 purpose:{type:String,enum:['study','work'],required:true},
 arrivalMonth:{type:String,required:true,match:/^\d{4}-(0[1-9]|1[0-2])$/},
 status:{type:String,enum:['pending','contacted','unavailable','withdrawn'],default:'pending'},
 acceptedAt:{type:Date,required:true},
 expiresAt:{type:Date,required:true}
},{timestamps:true});
schema.index({lodging:1,applicant:1},{unique:true});
schema.index({expiresAt:1},{expireAfterSeconds:0});
module.exports=mongoose.model('LodgingApplication',schema);
