'use strict';
const m=require('mongoose'),{Schema}=m, O=Schema.Types.ObjectId;
const point=new Schema({type:{type:String,enum:['Point'],required:true},coordinates:{type:[Number],required:true}},{_id:false});
const sealed=new Schema({data:Buffer,iv:Buffer,tag:Buffer},{_id:false});
const profile=new Schema({
 owner:{type:O,required:true,unique:true},publicId:{type:String,required:true,unique:true},displayName:String,vehicle:{type:String,enum:['motorcycle','bicycle']},vehicleDescription:String,phone:String,bio:{type:String,maxLength:240},
 dniHash:{type:String,required:true,unique:true,select:false},plateHash:{type:String,unique:true,sparse:true,select:false},identity:{type:sealed,select:false},
 status:{type:String,enum:['draft','pending','approved','rejected','banned','removed'],default:'draft'},reviewNote:String,submittedAt:Date,retiredAt:Date,reviewedAt:Date,approvedUntil:Date,reviewer:O,
 shareIdentity:Boolean,termsVersion:String,consentedAt:Date,paidUntil:Date,paymentReference:String,available:{type:Boolean,default:false},availabilityToken:{type:String,select:false},position:{type:point,default:undefined},lastSeen:Date,lastPreferredAt:Date,
 assignmentVersion:{type:Number,default:0}
},{timestamps:true});
profile.index({position:'2dsphere'});profile.index({status:1,paidUntil:1,lastSeen:1});
const evidence=new Schema({courier:{type:O,required:true},kind:String,mime:String,hash:String,data:Buffer,iv:Buffer,tag:Buffer,expiresAt:Date},{timestamps:true});
evidence.index({courier:1,kind:1},{unique:true});evidence.index({expiresAt:1},{expireAfterSeconds:0});
const job=new Schema({order:O,activeOrder:{type:O,default:undefined},activeRequester:{type:O,default:undefined},requester:{type:O,required:true},buyer:O,seller:O,business:O,businessName:String,
 state:{type:String,enum:['open','assigned','picked_up','delivery_reported','delivered','cancelled'],default:'open'},pickup:{type:sealed,select:false},destination:{type:sealed,select:false},pickupPoint:point,destinationArea:String,size:String,packageDescription:String,
 distanceKm:Number,durationMinutes:Number,quoteMethod:String,quoteVersion:Number,marketReference:Number,pricingEconomyFactor:Number,pricingMarketFactor:Number,estimate:Number,offeredAmount:Number,agreedAmount:Number,expiresAt:Date,candidates:[O],queue:[O],declined:[O],hiddenFor:{type:[O],default:undefined},offerUntil:Date,offerRadius:Number,offerRound:{type:Number,default:0},courier:O,courierOwner:O,activeCourier:{type:O,default:undefined},assignedAt:Date,pickedUpAt:Date,deliveryReportedAt:Date,deliveredAt:Date,
 routePlan:{type:sealed,select:false},routePlanAt:Date,routeAttemptAt:Date,tracking:{type:sealed,select:false},trackingAt:Date,nearPickupAt:Date,nearDeliveryAt:Date,senderReview:{rating:Number,comment:String,createdAt:Date},
 counteroffers:[{courier:O,amount:Number,createdAt:Date}],termsVersion:String,acceptedAt:Date,review:{rating:Number,comment:String,createdAt:Date},report:{reason:String,createdAt:Date,status:String,severity:{type:String,enum:['standard','serious']}}
},{timestamps:true});
job.index({pickupPoint:'2dsphere',state:1,expiresAt:1});job.index({activeOrder:1},{unique:true,sparse:true});job.index({activeRequester:1},{unique:true,sparse:true});job.index({activeCourier:1},{unique:true,sparse:true});job.index({candidates:1,state:1,expiresAt:1});job.index({state:1,offerUntil:1});job.index({requester:1,createdAt:-1});job.index({courierOwner:1,createdAt:-1});job.index({courier:1,'review.rating':1});job.index({requester:1,state:1,'senderReview.rating':1});job.index({state:1,quoteVersion:1,deliveredAt:-1});
const deliveryProof=new Schema({job:{type:O,required:true,unique:true},data:Buffer,iv:Buffer,tag:Buffer,expiresAt:Date},{timestamps:true});deliveryProof.index({expiresAt:1},{expireAfterSeconds:0});
const config=new Schema({_id:String,base:Number,perKm:Number,perMinute:Number,small:Number,medium:Number,large:Number,autoPricing:{type:Boolean,default:true},enabled:{type:Boolean,default:false}},{timestamps:true});
const pricingEvent=new Schema({at:Date,kind:String,period:String,before:Number,after:Number,observed:Number,applied:Number,target:Number,samples:Number},{_id:false});
const priceState=new Schema({_id:String,economyFactor:{type:Number,default:1},marketFactor:{type:Number,default:1},period:String,generalIndex:Number,transportIndex:Number,economyStatus:String,marketStatus:String,marketSamples:Number,marketBuyers:Number,marketCouriers:Number,lastCheckedAt:Date,nextCheckAt:Date,lastMarketCheckAt:Date,lease:String,leaseUntil:Date,history:{type:[pricingEvent],default:[]}},{timestamps:true});
const routeUsage=new Schema({_id:String,lastAt:Date,count:Number,expiresAt:Date});routeUsage.index({expiresAt:1},{expireAfterSeconds:0});
const payment=new Schema({courier:{type:O,required:true},reference:{type:String,required:true,unique:true},amount:Number,paidUntil:Date,admin:O},{timestamps:true});
const incident=new Schema({courier:{type:O,required:true,index:true},reporter:O,reason:{type:String,required:true},severity:{type:String,enum:['standard','serious'],required:true},status:{type:String,enum:['pending','reviewed'],default:'pending'},resolvedAt:Date,resolver:O},{timestamps:true});
incident.index({courier:1,status:1,severity:1});
module.exports={RouteUsage:m.model('CourierRouteUsage',routeUsage),DeliveryProof:m.model('CourierDeliveryProof',deliveryProof),Incident:m.model('CourierIncident',incident),Courier:m.model('CourierProfile',profile),Evidence:m.model('CourierEvidence',evidence),Job:m.model('CourierJob',job),Config:m.model('CourierConfig',config),PriceState:m.model('CourierPriceState',priceState),Payment:m.model('CourierPayment',payment)};
