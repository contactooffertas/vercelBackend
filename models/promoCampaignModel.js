const mongoose=require('mongoose');
const {Schema}=mongoose;
const entry=new Schema({
  product:{type:Schema.Types.ObjectId,required:true},
  owner:{type:Schema.Types.ObjectId,required:true},
  business:{type:Schema.Types.ObjectId,required:true},
  name:String, image:String, reference:Number, discount:Number,promoPrice:Number,
  original:{price:Number,originalPrice:Number,discount:Number},
  soldOut:{type:Boolean,default:false}
},{_id:false});
const campaign=new Schema({
  type:{type:String,enum:['CYBER','BLACK'],required:true},
  status:{type:String,enum:['IDLE','RECRUITING','COUNTDOWN_24H','LIVE','ENDED'],default:'IDLE'},
  // Only one real and one isolated preview can be active at once.
  slot:{type:String,enum:['real','test']},
  test:{type:Boolean,default:false},
  createdBy:{type:Schema.Types.ObjectId,required:true},
  min_products_trigger:{type:Number,default:10,min:1,max:100},
  countdown_started_at:Date,live_starts_at:Date,ends_at:{type:Date,required:true},
  entries:[entry],
  participants:[{_id:false,business:Schema.Types.ObjectId,owner:Schema.Types.ObjectId,acceptedAt:Date,termsVersion:String}],
  pausedAt:Date,
  visuals:{
    normal:{type:String,enum:['capi-celebra','capi-black','capi-cyber','capi-reloj']},
    urgent:{type:String,enum:['capi-celebra','capi-black','capi-cyber','capi-reloj']},
    window:{type:String,enum:['start','end','both']}
  },
  archivedAt:Date,
  controls:[{_id:false,action:String,at:Date,by:Schema.Types.ObjectId}],
  notices:[{stage:String,cursor:Schema.Types.ObjectId,done:Boolean,leaseUntil:Date,leaseId:String}]
},{timestamps:true,collection:'promo_campaigns'});
campaign.index({slot:1},{unique:true,partialFilterExpression:{slot:{$exists:true}}});
module.exports=mongoose.model('PromoCampaign',campaign);

