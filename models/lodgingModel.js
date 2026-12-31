const mongoose=require("mongoose");
const {fold}=require("../utils/lodgingInstitutions");
const point = new mongoose.Schema({type:{type:String,enum:["Point"],default:"Point"},coordinates:{type:[Number],required:true,validate:{validator:v=>Array.isArray(v)&&v.length===2&&v.every(Number.isFinite)&&Math.abs(v[0])<=180&&Math.abs(v[1])<=90&&!(v[0]===0&&v[1]===0),message:"Ubicación inválida"}}},{_id:false});
const price=new mongoose.Schema({amount:{type:Number,min:1,max:1e10,required:true},unit:{type:String,enum:["month","night"],required:true},currency:{type:String,enum:["ARS"],default:"ARS"}},{_id:false});
const schema=new mongoose.Schema({
 businessId:{type:mongoose.Schema.Types.ObjectId,ref:"Business",default:null,index:true},
 owner:{type:mongoose.Schema.Types.ObjectId,ref:"User",required:true,index:true,select:false},
 category:{type:String,default:"hospedaje",required:true,index:true},
 subtype:{type:String,required:true,maxlength:100},
 name:{type:String,required:true,trim:true,maxlength:120},
 neighborhood:{type:String,trim:true,maxlength:100,default:""},
 street:{type:String,maxlength:100},streetNumber:{type:String,maxlength:7},locality:{type:String,maxlength:50},
 photosVerified:{type:Boolean,default:false},
 address:{type:String,required:true,trim:true,maxlength:180},
 description:{type:String,trim:true,maxlength:1500,default:""},
 image:{type:String,default:"",maxlength:1000},
 location:{type:point,required:true},
 price:{type:price,default:null},
 isStudentFriendly:{type:Boolean,default:false},
 flexible:{type:Boolean,default:false},
 verificationStatus:{type:String,enum:["draft","pending","approved","rejected"],default:"draft"},
 reviewVersion:{type:String,default:()=>require("node:crypto").randomUUID()},
 reviewSubmittedAt:Date, reviewedAt:Date, verifiedUntil:Date,
 reviewer:{type:mongoose.Schema.Types.ObjectId,select:false},
 reviewReference:{type:String,select:false,maxlength:500},
 reviewHashes:{type:[String],select:false},
 reviewNote:{type:String,maxlength:500},
 addressVerified:{type:Boolean,default:false},
 active:{type:Boolean,default:true},
 blocked:{type:Boolean,default:false},
 searchText:{type:String,select:false},
},{timestamps:true,optimisticConcurrency:true});
schema.pre("validate",function(){this.searchText=fold([this.name,this.neighborhood,this.address,this.description,this.subtype].join(" "));});
schema.index({location:"2dsphere"});
schema.index({category:1,active:1,blocked:1,subtype:1});
module.exports=mongoose.model("Lodging",schema);

