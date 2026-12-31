const mongoose=require("mongoose");
const schema=new mongoose.Schema({
 lodging:{type:mongoose.Schema.Types.ObjectId,ref:"Lodging",required:true},
 reviewer:{type:mongoose.Schema.Types.ObjectId,ref:"User",required:true,select:false},
 comment:{type:String,maxlength:500,default:""},
 rating:{type:Number,min:1,max:5,required:true,validate:Number.isInteger},
 status:{type:String,enum:["pending","approved","rejected"],default:"pending"},
},{timestamps:true});
schema.index({lodging:1,reviewer:1},{unique:true});
schema.index({lodging:1,status:1});
module.exports=mongoose.model("LodgingReview",schema);

