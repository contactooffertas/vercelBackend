const mongoose = require("mongoose");
const orderItemSchema = new mongoose.Schema({
  product:  { type: mongoose.Schema.Types.ObjectId, ref: "Product" },
  name:     String,
  price:    Number,
  quantity: Number,
});
const orderSchema = new mongoose.Schema({
  hiddenPurchases: { type: [mongoose.Schema.Types.ObjectId], default: undefined },
  hiddenSales: { type: [mongoose.Schema.Types.ObjectId], default: undefined },
  user:   { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  items:  [orderItemSchema],
  total:  { type: Number, required: true },
  status: {
    type:    String,
    enum:    ["pending", "confirmed", "shipped", "delivered", "returned"],
    default: "pending",
  },
  deliveryMode: {type:String,enum:["local_pickup","courier"],default:undefined},
  businessName:  { type: String, default: "" },
  businessPhone: { type: String, default: "" },
  businessId:    { type: mongoose.Schema.Types.ObjectId, ref: "Business" },
  date: { type: Date, default: Date.now },
  sellerSeenAt: { type: Date, default: null },
  buyerStatusSeenAt: { type: Date, default: null },
  shippedAt: { type: Date, default: null },
  deliveredAt: { type: Date, default: null },
  adminCompletedAt: { type: Date, default: null },
  adminCompletionNote: { type: String, default: "", maxlength: 500 },
  deliveryReviewRequestedAt: { type: Date, default: null },
  deliveryReviewRequestedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  deliveryReviewReason: { type: String, default: "", maxlength: 250 },
  payment: {
    method: {
      type: String,
      enum: ["direct", "bna", "santafe", "mercadopago"],
      default: "direct",
    },
    status: {
      type: String,
      enum: ["unpaid", "pending", "verifying", "paid", "rejected", "refunded"],
      default: "unpaid",
    },
    providerUrl: { type: String, default: "" },
    providerPreferenceId: { type: String, default: "" },
    amount: { type: Number, default: 0 },
    description: { type: String, default: "" },
    externalReference: { type: String, default: "" },
    initiatedAt: { type: Date, default: null },
    returnedAt: { type: Date, default: null },
    confirmedAt: { type: Date, default: null },
    confirmedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    refundStatus: {
      type: String,
      enum: ["none", "requested", "refunded"],
      default: "none",
    },
    refundRequestedAt: { type: Date, default: null },
    refundedAt: { type: Date, default: null },
  },
  // ── Calificaciones ────────────────────────────────────────────────────
  buyerRating: {
    rating:    { type: Number, min: 1, max: 5, default: null },
    comment:   { type: String, default: "" },
    ratedAt:   { type: Date, default: null },
  },
  sellerRating: {
    rating:    { type: Number, min: 1, max: 5, default: null },
    comment:   { type: String, default: "" },
    ratedAt:   { type: Date, default: null },
  },
}, { timestamps: true });
module.exports = mongoose.model("Order", orderSchema);

