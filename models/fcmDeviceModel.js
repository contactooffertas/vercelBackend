const mongoose = require('mongoose');

const fcmDeviceSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  token: { type: String, required: true, unique: true },
  platform: { type: String, enum: ['android','ios'], default: 'android' },
  pushReceipt: { type: Boolean, default: false },
  receipts: { type: [String], default: [] },
  inlineReply: { type: Boolean, default: false },
  active: { type: Boolean, default: true },
  recoveryKeyHash: { type: String, index: true, select: false },
  recoveryExpiresAt: { type: Date },
  lastDiagnosticAt: {type: Date},
  lastChatPushAt: {type: Date},
  lastChatPushMode: {type: String, enum:['native','system']},
  lastChatPushState: {type: String, enum:['accepted','rejected']},
  lastChatPushCode: {type: String},
  lastSeenAt: { type: Date, default: Date.now },
}, { timestamps: true });

module.exports = mongoose.model('FcmDevice', fcmDeviceSchema);

