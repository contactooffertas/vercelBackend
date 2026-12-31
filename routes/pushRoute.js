// routes/pushRoute.js
const express = require("express");
const router = express.Router();
const auth = require("../middleware/authMiddleware");
const webpush = require("web-push");
const PushSub = require("../models/pushsuscriptionmodel");
const User = require("../models/userModel");
const FcmDevice = require('../models/fcmDeviceModel');
const nativeAccess=require('../utils/nativeDeviceAccess');

function firebaseMessaging() {
  try {
    const { cert, getApps, initializeApp } = require('firebase-admin/app');
    const { getMessaging } = require('firebase-admin/messaging');
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (!raw) {
      firebaseMessaging.lastError = 'FIREBASE_SERVICE_ACCOUNT_JSON is missing';
      return null;
    }

    const credentials = JSON.parse(raw);
    if (typeof credentials.private_key === 'string') {
      credentials.private_key = credentials.private_key.replace(/\\n/g, '\n');
    }

    const app = getApps()[0] || initializeApp({
      credential: cert(credentials),
      projectId: credentials.project_id || 'rosariomarket-fdd7d',
    });
    firebaseMessaging.lastError = null;
    return getMessaging(app);
  } catch (err) {
    firebaseMessaging.lastError = err?.message || err?.code || String(err);
    console.error('[FCM init]', firebaseMessaging.lastError);
    return null;
  }
}
firebaseMessaging.lastError = null;

// ── Configurar VAPID (generá las keys con: npx web-push generate-vapid-keys) ──
webpush.setVapidDetails(
  `mailto:ala282016@gmail.com`,
  "BLR8fiu0VNED_-qHI0rOQn_UPEtJptD4wiYJXuBQxgBhFFRf_SvU54F95IBaBG86V-cv3wwZ4l_NlLD236io1rw",
  "aGmJeLDh7nI-_FnpDVVhrx2Yk8xDa80unM1b1t__MB8",
);

// Diagnostic contains no credential material. It verifies that the deployed
// backend and the Android app point to the same Firebase project.
router.get("/fcm/diagnostics", (_req, res) => {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!raw) {
    return res.status(503).json({
      configured: false,
      expectedProjectId: "rosariomarket-fdd7d",
      error: "FIREBASE_SERVICE_ACCOUNT_JSON is missing",
    });
  }
  try {
    const credentials = JSON.parse(raw);
    const projectId = credentials.project_id || "";
    const messaging = firebaseMessaging();
    return res.status(messaging ? 200 : 503).json({
      configured: Boolean(messaging),
      projectId,
      expectedProjectId: "rosariomarket-fdd7d",
      projectMatches: projectId === "rosariomarket-fdd7d",
      hasClientEmail: Boolean(credentials.client_email),
      hasPrivateKey: Boolean(credentials.private_key),
      privateKeyLooksValid: typeof credentials.private_key === "string"
        && credentials.private_key.includes("BEGIN PRIVATE KEY"),
      initializationError: firebaseMessaging.lastError,
    });
  } catch (error) {
    return res.status(503).json({
      configured: false,
      expectedProjectId: "rosariomarket-fdd7d",
      error: "FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON",
    });
  }
});

// ─── POST /api/push/subscribe ─────────────────────────────────────────────
// El browser llama esto cuando el user acepta notificaciones
router.post("/subscribe", auth, async (req, res) => {
  try {
    const { subscription } = req.body;
    if (
      !subscription?.endpoint ||
      !subscription?.keys?.p256dh ||
      !subscription?.keys?.auth
    ) {
      return res.status(400).json({ message: "Suscripción inválida" });
    }

    // Upsert: si ya existe el endpoint lo actualiza, si no lo crea
    await PushSub.findOneAndUpdate(
      { "subscription.endpoint": subscription.endpoint },
      { user: req.user.id, subscription },
      { upsert: true, new: true },
    );

    res.json({ message: "Suscripción guardada" });
  } catch (err) {
    console.error("Error /push/subscribe:", err);
    res.status(500).json({ message: "Error guardando suscripción" });
  }
});

// ─── DELETE /api/push/unsubscribe ─────────────────────────────────────────
router.delete("/unsubscribe", auth, async (req, res) => {
  try {
    const { endpoint } = req.body;
    await PushSub.deleteOne({
      "subscription.endpoint": endpoint,
      user: req.user.id,
    });
    res.json({ message: "Suscripción eliminada" });
  } catch (err) {
    res.status(500).json({ message: "Error eliminando suscripción" });
  }
});

router.post('/fcm/receipt', auth, async (req,res)=>{
  const {token,receipt} = req.body || {};
  if (typeof token!=='string' || typeof receipt!=='string' || !/^[a-f0-9]{32}$/.test(receipt)) return res.sendStatus(400);
  await FcmDevice.updateOne({token,user:req.user.id,active:true,pushReceipt:true},
    {$push:{receipts:{$each:[receipt],$slice:-64}}});
  res.sendStatus(204);
});

router.post('/fcm/register', auth, async (req, res) => {
  try {
    const token = String(req.body.token || '').trim();
    if (token.length < 80 || token.length > 4096) return res.sendStatus(400);
    const key=req.body.recoveryKey;
    if(key!==undefined&&!nativeAccess.validKey(key))return res.sendStatus(400);
    const fields={user:req.user.id, platform:'android',inlineReply:req.body.inlineReply===true,
      pushReceipt:req.body.pushReceipt===true,active:true,lastSeenAt:new Date()};
    if(key) {
      fields.recoveryKeyHash=nativeAccess.keyHash(key);
      fields.recoveryExpiresAt=new Date(Date.now()+nativeAccess.MAX_AGE);
    }
    const update={$set:fields,...(!key?{$unset:{recoveryKeyHash:1,recoveryExpiresAt:1}}:{})};
    await FcmDevice.findOneAndUpdate({token},update,{upsert:true,new:true});
    if(key) await FcmDevice.deleteMany({user:req.user.id,recoveryKeyHash:fields.recoveryKeyHash,token:{$ne:token}});
    res.json({ok:true});
  }catch(err){console.error('[fcm register]',err.message);res.sendStatus(500);}
});

// Renewal only rotates a token on the authenticated device's own registration.
router.post('/fcm/native-renew',nativeAccess.authenticate,async(req,res)=>{
  try{
    const token=String(req.body.token||'').trim();
    if(token.length<80||token.length>4096)return res.sendStatus(400);
    const owner=await FcmDevice.findOne({token}).select('_id').lean();
    if(owner&&String(owner._id)!==String(req.nativeDevice._id))return res.sendStatus(409);
    const filter={_id:req.nativeDevice._id,...nativeAccess.deviceFilter(req.get('X-RM-Device-Key'),req.user.id)};
    const result=await FcmDevice.updateOne(filter,{$set:{token,lastSeenAt:new Date()}});
    return res.sendStatus(result.matchedCount?204:401);
  }catch(err){return res.sendStatus(err.code===11000?409:500);}
});
router.delete('/fcm/native-unregister',nativeAccess.authenticate,async(req,res)=>{
  try{
    await FcmDevice.deleteOne({_id:req.nativeDevice._id,...nativeAccess.deviceFilter(req.get('X-RM-Device-Key'),req.user.id)});
    res.sendStatus(204);
  }catch(err){res.sendStatus(500);}
});
router.delete('/fcm/unregister', auth, async (req, res) => {
  const token = String(req.body.token || '').trim();
  await FcmDevice.deleteOne({ token, user: req.user.id }); res.json({ ok: true });
});

// ─── PUT /api/push/location ───────────────────────────────────────────────
// Guarda la ubicación del usuario en su documento de User
router.put("/location", auth, async (req, res) => {
  try {
    const { lat, lng } = req.body;
    if (lat == null || lng == null) {
      return res.status(400).json({ message: "lat y lng son requeridos" });
    }

    await User.findByIdAndUpdate(req.user.id, {
      lat: parseFloat(lat),
      lng: parseFloat(lng),
      locationEnabled: true,
    });

    res.json({ message: "Ubicación guardada", lat, lng });
  } catch (err) {
    console.error("Error /push/location:", err);
    res.status(500).json({ message: "Error guardando ubicación" });
  }
});

// ─── Función exportada para enviar push a seguidores de un negocio ────────
// La llama productController cuando se crea un producto nuevo
async function notifyBusinessFollowers({
  businessId,
  businessName,
  productName,
  productId,
  productImageUrl,
}) {
  try {
    // Buscar todos los usuarios que siguen este negocio
    const followers = await User.find({
      followingBusinesses: businessId,
    })
      .select("_id")
      .lean();

    if (!followers.length) return;

    await notifyUsers(followers.map(f=>String(f._id)),{
      title: `🔥 Nueva oferta en ${businessName}`,
      body: `${productName} ya está disponible. Tocá para verla.`,
      url: `/negocio/${businessId}`, image:productImageUrl,
      tag: `producto-${productId || businessId}`, type:'product'
    });
  } catch (err) {
    console.error("[Push] Error notifyBusinessFollowers:", err);
  }
}

async function optedRecipients(ids) {
  const disabled=await require('mongoose').connection.db.collection('product_interest')
    .find({_id:{$in:ids},bundle:false},{projection:{_id:1}}).toArray();
  const skip=new Set(disabled.map(x=>x._id));
  return ids.filter(id=>!skip.has(id));
}
async function notifyUsers(userIds, data) {
  const recipients=[...new Set((userIds || []).map(String).filter(Boolean))];
  const ids = data.transactional===true ? recipients : await optedRecipients(recipients);
  if (!ids.length) return { webDelivered: 0, fcmDelivered: 0, totalDelivered: 0 };
  const subs = await PushSub.find({ user: { $in: ids } }).lean();
  const payload = JSON.stringify({
    title: data.title || 'Rosario Market', body: data.body || '', url: data.url || '/',
    icon: data.icon || 'https://www.rosariomarket.com.ar/assets/offerton-192.png',
    badge: 'https://www.rosariomarket.com.ar/assets/offerton-192.png',
    tag: data.tag || 'rm-message', renotify: true, vibrate: [180, 80, 180],
    image:data.image,
    badgeCount: Number(data.badgeCount || 1), type: data.type || 'general',
  });
  const webResults = Promise.allSettled(subs.map(async doc => {
    try { await webpush.sendNotification(doc.subscription, payload); return true; }
    catch (err) {
      if ([404, 410].includes(err.statusCode)) await PushSub.deleteOne({ _id: doc._id });
      return false;
    }
  }));
  let fcmDelivered = 0;
  const messaging = firebaseMessaging();
  if (messaging) {
    const devices = await FcmDevice.find({ user: { $in: ids }, active: true }).lean();
    const fcmResults = await Promise.allSettled(devices.map(async device => {
      try {
        const reply = data.reply && String(device.user)===data.reply.recipient ? data.reply : null;
        const chat = ['chat_message','group_message'].includes(data.type) && !!data.conversationId;
        // Let Android display non-interactive alerts without starting our process.
        const native = device.inlineReply === true && (chat || !!reply || !!device.recoveryExpiresAt);
        const body = Array.from(native && reply ? reply.preview : String(data.body || 'Tenés una notificación nueva')).slice(0,280).join('');
        const title = Array.from(String(data.title || 'Rosario Market')).slice(0,90).join('');
        const receipt = native && device.pushReceipt ? require('node:crypto').randomBytes(16).toString('hex') : '';
        const packet = {
          token: device.token,
          notification: native ? undefined : {
            title,
            body,
            ...(data.image ? { imageUrl: String(data.image) } : {}),
          },
          data: {
            title,
            body,
            ...(receipt ? {receipt} : {}),
            recipient:String(device.user),
            ...(native && reply ? {wantedId:reply.wantedId,seller:reply.seller,recipient:reply.recipient} : {}),
            url: String(data.url || '/'),
            icon: '',
            image: '',
            conversationId: String(data.conversationId || ''),
            messageId: String(data.messageId || ''),
            badgeCount: String(data.badgeCount || 1),
            type: String(data.type || 'general'),
            tag: String(data.messageId || data.tag || ('rm-' + Date.now())),
          },
          android: {
            priority: 'high',
            ttl: 86400000,
            notification: native ? undefined : {
              channelId: 'rm_notifications_v398',
              icon: 'ic_rm_notification',
              sound: 'default',
              visibility: (reply || chat) ? 'private' : 'public',
              notificationCount: Math.max(1, Number(data.badgeCount || 1)),
              tag: String(data.messageId || data.tag || ('rm-' + Date.now())),
              defaultVibrateTimings: true,
            },
          },
        };
        await messaging.send(packet);
        // Acceptance by Firebase is not a delivery acknowledgement.
        return true;
      } catch (err) {
        console.error('[FCM send]', {
          code: err.code || 'unknown',
          message: err.message,
          user: String(device.user),
        });
        if (['messaging/registration-token-not-registered','messaging/invalid-registration-token'].includes(err.code)) await FcmDevice.deleteOne({ _id: device._id });
        return false;
      }
    }));
    fcmDelivered = fcmResults.filter(result => result.status === 'fulfilled' && result.value === true).length;
  }
  const webDelivered=(await webResults).filter(r=>r.status==="fulfilled" && r.value===true).length;
  return { webDelivered, fcmDelivered, totalDelivered: webDelivered + fcmDelivered };
}

module.exports = { router, notifyBusinessFollowers, notifyUsers };


