// routes/chatRoute.js
const express = require('express');
const router  = express.Router();
const multer  = require('multer');

const auth = require('../middleware/authMiddleware');
const {
  startConversation,
  updatePresence,
  getConversations,
  getPendingDelivery,
  getMessages,
  sendMessage,
  markAsRead,
  markDelivered,
  confirmPushDelivery,
  confirmWebDelivery,
  deleteConversation,
  deleteMessage,
  editMessage,
  clearConversation,
  toggleUserBlock,
  setTemporaryMode,
  unblockConversation,    // nuevo — solo admin
  createGroup,
  reactToMessage,
} = require('../authController/chatController');

const upload = multer({
  // Vercel solo garantiza almacenamiento efímero en /tmp. Mantener el archivo
  // en memoria permite enviarlo directamente a Cloudinary sin tocar disco.
  storage: multer.memoryStorage(),
  limits:     { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_, file, cb) => {
    if (file.mimetype.startsWith('image/')) cb(null, true);
    else cb(new Error('Solo se permiten imágenes'));
  },
});

const browserRegistration=require('../utils/chatBrowserRegistration');
router.post('/browser-push',auth,browserRegistration.register);
router.delete('/browser-push',auth,browserRegistration.unregister);
router.post('/presence', auth, updatePresence);
// The proof is signed per device/message and grants no account access.
router.post('/push-delivery', confirmPushDelivery);
router.post('/web-delivery', confirmWebDelivery);
router.post('/start',                           auth, startConversation);
router.post('/groups',                          auth, createGroup);
router.get('/pending-delivery', auth, getPendingDelivery);
router.get('/native-pending-delivery', require('../utils/nativeDeviceAccess').authenticate, getPendingDelivery);
// A device can opt into system-rendered FCM notifications even when its web JWT has expired.
// The existing scoped device grant is required; no account-wide settings are changed.
router.post('/native-notification-mode', require('../utils/nativeDeviceAccess').authenticate, async (req,res) => {
  try {
    const nativeAccess = require('../utils/nativeDeviceAccess');
    const filter = {_id:req.nativeDevice._id,...nativeAccess.deviceFilter(req.get('X-RM-Device-Key'),req.user.id)};
    const result = await require('../models/fcmDeviceModel').updateOne(filter,{$set:{inlineReply:false}});
    return res.sendStatus(result.matchedCount ? 204 : 401);
  } catch (_) { return res.sendStatus(500); }
});
router.get('/conversations',                    auth, getConversations);
router.get('/conversations/:id/messages',       auth, getMessages);
router.post('/conversations/:id/read',          auth, markAsRead);
router.post('/messages/:id/delivered',           auth, markDelivered);
router.delete('/conversations/:id',             auth, deleteConversation);
router.delete('/conversations/:id/messages',    auth, clearConversation);
router.patch('/conversations/:id/block',        auth, toggleUserBlock);
router.patch('/conversations/:id/temporary',    auth, setTemporaryMode);
router.patch('/conversations/:id/unblock',      auth, unblockConversation);  // admin only
router.post('/messages', auth, upload.single('image'), sendMessage);
router.patch('/messages/:id',                   auth, editMessage);
router.delete('/messages/:id',                  auth, deleteMessage);
router.post('/messages/:id/reactions',          auth, reactToMessage);

module.exports = router;
