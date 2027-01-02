// authController/chatController.js

const path       = require('path');
const fs         = require('fs');
const { Conversation, Message } = require('../models/chatModel');
const cloudinary = require('../config/cloudinary');
const { findForbiddenInObject } = require('../utils/contentPolicy');
const {getOfficialBusiness,OFFICIAL_NAME}=require('../utils/adminCommerce');
const {batchUnread}=require('../utils/chatUnreadBatch');

// ─── Helpers privados ─────────────────────────────────────────────────────────

function clearedAtFor(conv,userId) {
  // Old concurrent clear requests could leave duplicate entries; use the newest.
  let latest=null;
  for(const entry of conv.clearedAtBy || []) {
    if(String(entry.user)!==String(userId)||!entry.at)continue;
    const at=new Date(entry.at);
    if(Number.isFinite(at.getTime())&&(!latest||at>latest))latest=at;
  }
  return latest;
}

async function _unreadCount(convId, userId, clearedAt) {
  return Message.countDocuments({
    conversation: convId,
    readBy:       { $nin: [userId] },
    sender:       { $ne:  userId  },
    deletedBy:    { $nin: [userId] },
    ...(clearedAt ? {createdAt:{$gt:clearedAt}} : {}),
    $or: [{expiresAt:null},{expiresAt:{$gt:new Date()}}],
  });
}

function uploadChatImage(file) {
  if (!file?.buffer) throw new Error('La imagen no llegó correctamente');
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { folder: 'chat', resource_type: 'image' },
      (error, result) => error ? reject(error) : resolve(result),
    );
    stream.end(file.buffer);
  });
}

function legacyChatPublicId(imageUrl) {
  if (!imageUrl) return null;
  try {
    const pathname = new URL(imageUrl).pathname;
    const marker = '/upload/';
    const uploadIndex = pathname.indexOf(marker);
    if (uploadIndex < 0) return null;
    const afterUpload = pathname.slice(uploadIndex + marker.length);
    const withoutTransform = afterUpload.replace(/^(?:[^/]+\/)*v\d+\//, '');
    const publicId = decodeURIComponent(withoutTransform).replace(/\.[a-z0-9]+$/i, '');
    return publicId.startsWith('chat/') ? publicId : null;
  } catch {
    return null;
  }
}

async function destroyChatImage(publicId) {
  // Esta validación impide borrar productos, avatares o cualquier recurso que
  // no haya sido creado expresamente dentro de la carpeta del chat.
  if (!publicId || !String(publicId).startsWith('chat/')) return;
  await cloudinary.uploader.destroy(String(publicId), {
    resource_type: 'image',
    invalidate: true,
  });
}

async function _formatConv(conv, userId, officialBusiness = null, identities = new Map(), unreadCount) {
  const other = conv.participants.find(
    p => p._id.toString() !== userId.toString()
  );
  const lastSeenAt = conv.kind !== 'group' && !conv.isBlocked && !(conv.blockedUsers || []).length
    ? other?.chatLastSeenAt || null : null;
  // No publicar la presencia de todos los participantes ni de conversaciones bloqueadas.
  const publicParticipant = p => p ? {_id:p._id,name:p.name,avatar:p.avatar,logo:p.logo} : null;
  const clearedAt = clearedAtFor(conv,userId);
  const last = conv.lastMessage && (!clearedAt || new Date(conv.lastMessage.createdAt) > clearedAt)
    ? conv.lastMessage
    : null;
  const uc   = unreadCount ?? await _unreadCount(conv._id, userId, clearedAt);
  const official = conv.kind !== "group" && other && officialBusiness && String(other._id) === String(officialBusiness.owner);
  const officialContact = official ? {id:String(officialBusiness._id),name:OFFICIAL_NAME,logo:officialBusiness.logo||""} : null;

  const identityContact=conv.kind!=='group'&&!officialContact&&other?identities.get(String(other._id)):null;
  return {
    _id:          conv._id,
    participants: conv.participants.map(publicParticipant),
    other: publicParticipant(other),
    lastSeenAt,
    clearedAt,
    ...(officialContact?{officialContact}:{}),
    ...(identityContact?{identityContact}:{}),
    kind: conv.kind || 'direct',
    name: conv.kind === 'group' ? conv.name : (other?.name || ''),
    avatar: conv.kind === 'group' ? conv.avatar : (other?.avatar || other?.logo || ''),
    lastMessage: last
      ? { _id: last._id, text: last.text, image: last.image, createdAt: last.createdAt }
      : null,
    updatedAt:    conv.updatedAt,
    unreadCount:  uc,
    isBlocked:     conv.isBlocked     || false,
    blockedBy:     conv.blockedBy?.toString() || null,
    blockedAt:     conv.blockedAt     || null,
    blockReportId: conv.blockReportId?.toString() || null,
    blockedUsers:  (conv.blockedUsers || []).map(id => id.toString()),
    temporaryMode: conv.temporaryMode || { enabled: false, ttlHours: 24 },
  };
}

exports.updatePresence = async (req, res) => {
  try {
    const me = req.user?._id || req.user?.id;
    if (!me) return res.sendStatus(401);
    await require('../models/userModel').updateOne({_id: me}, {$max:{chatLastSeenAt:new Date()}}, {timestamps:false});
    res.sendStatus(204);
  } catch (err) {
    console.error('[chat] presence:', err.message);
    res.sendStatus(503);
  }
};

// ─── POST /api/chat/start ─────────────────────────────────────────────────────
exports.startConversation = async (req, res) => {
  try {
    const mongoose = require('mongoose');

    const me = req.user?._id || req.user?.id;
    if (!me) return res.status(401).json({ error: 'Usuario no autenticado correctamente' });

    let other = req.body.participantId;
    if (req.body.businessId) {
      if (!mongoose.Types.ObjectId.isValid(req.body.businessId)) return res.status(400).json({error:"Negocio inválido"});
      const shop = await require("../models/businessModel").findOne({_id:req.body.businessId,blocked:{$ne:true},suspended:{$ne:true}}).select("owner").lean();
      if (!shop || !await require("../utils/adminCommerce").isAdminCommerceId(shop.owner)) return res.status(404).json({error:"Contacto no disponible"});
      other = String(shop.owner);
    }
    if (other && typeof other === 'object') other = other._id;
    if (other) other = other.toString().trim();

    if (!other)
      return res.status(400).json({ error: 'participantId requerido' });
    if (!mongoose.Types.ObjectId.isValid(other))
      return res.status(400).json({ error: 'participantId inválido' });
    if (me.toString() === other)
      return res.status(400).json({ error: 'No podés chatear contigo mismo' });

    let conv = await Conversation.findOne({
      participants: { $all: [me, other], $size: 2 },
      deletedBy:    { $nin: [me] },
    })
      .populate('participants', 'name avatar logo +chatLastSeenAt')
      .populate({ path: 'lastMessage', select: 'text image createdAt' });

    if (!conv) {
      const created = await Conversation.create({ participants: [me, other] });
      conv = await Conversation.findById(created._id)
        .populate('participants', 'name avatar logo +chatLastSeenAt')
        .populate({ path: 'lastMessage', select: 'text image createdAt' });
    } else {
      await Conversation.updateOne({ _id: conv._id }, { $pull: { deletedBy: me } });
    }

    res.json(await _formatConv(conv, me, await getOfficialBusiness().catch(()=>null)));
  } catch (err) {
    console.error('[chat] startConversation ERROR:', err.message);
    res.status(500).json({ error: err.message || 'Error al iniciar conversación' });
  }
};

exports.createGroup = async (req, res) => {
  try {
    const me = req.user?._id || req.user?.id;
    const ids = [...new Set([String(me), ...(req.body.participantIds || []).map(String)])];
    if (!req.body.name?.trim() || ids.length < 3) return res.status(400).json({ error: 'El grupo necesita nombre y al menos 3 participantes' });
    const conv = await Conversation.create({ kind: 'group', name: req.body.name.trim(), participants: ids, admins: [me] });
    res.status(201).json(await Conversation.findById(conv._id).populate('participants', 'name avatar logo'));
  } catch (err) { res.status(500).json({ error: 'No se pudo crear el grupo' }); }
};

// ─── GET /api/chat/conversations ──────────────────────────────────────────────
exports.getConversations = async (req, res) => {
  try {
    const me = req.user?._id || req.user?.id;

    // Bell badges need unread conversations only, not identity lookups or full chat history.
    // Keep the same participant, deletion, expiry and clear-cutoff semantics as the full inbox.
    if (req.query?.unread === '1') {
      const scope = { participants: me, deletedBy: { $nin: [me] } };
      const rows = await Conversation.find(scope).select('_id clearedAtBy').lean();
      const userId = new (require('mongoose').Types.ObjectId)(String(me));
      const counts = await batchUnread(Message, rows, userId, clearedAtFor);
      const ids = rows.filter(c => (counts.get(String(c._id)) || 0) > 0).map(c => c._id);
      const result = ids.length ? await Conversation.find({...scope, _id: {$in:ids}})
        .select('participants lastMessage updatedAt clearedAtBy kind name')
        .populate('participants','name')
        .populate({path:'lastMessage',select:'text createdAt'})
        .sort({updatedAt:-1}).lean() : [];
      res.set('Cache-Control','private, no-store');
      return res.json(result.map(c => {
        const other = c.participants.find(p => String(p._id) !== String(me));
        const cutoff = clearedAtFor(c,me);
        const last = c.lastMessage && (!cutoff || new Date(c.lastMessage.createdAt)>cutoff) ? c.lastMessage : null;
        return {_id:c._id,other:other?{name:other.name}:null,lastMessage:last,updatedAt:c.updatedAt,unreadCount:counts.get(String(c._id))||0};
      }));
    }

    const convs = await Conversation.find({
      participants: me,
      deletedBy:    { $nin: [me] },
    })
      .populate('participants', 'name avatar logo +chatLastSeenAt')
      .populate({ path: 'lastMessage', select: 'text image createdAt' })
      .sort({ updatedAt: -1 });

    if(!convs.length)return res.json([]);
    const official = await getOfficialBusiness().catch(()=>null);
    const owners=[...new Set(convs.filter(c=>c.kind!=='group').flatMap(c=>c.participants.map(p=>String(p._id)).filter(id=>id!==String(me)&&/^[a-f0-9]{24}$/i.test(id))))];
    let identities=new Map();
    if(owners.length)try{identities=await require('../utils/publicIdentity').certifiedForOwners(owners);}catch(err){console.warn('[chat identity]',err.message);}
    const userId=new (require('mongoose').Types.ObjectId)(String(me));
    const counts=await batchUnread(Message,convs,userId,clearedAtFor);
    const result = await Promise.all(convs.map(c => _formatConv(c, me, official,identities,counts.get(String(c._id))??0)));
    res.json(result);
  } catch (err) {
    console.error('[chat] getConversations:', err);
    res.status(500).json({ error: 'Error al obtener conversaciones' });
  }
};

// Native recovery: only undelivered, unread messages for this authenticated
// participant, never historical messages the participant already cleared.
exports.getPendingDelivery = async (req,res) => {
  try {
    const me=req.user?._id || req.user?.id;
    if(!me)return res.sendStatus(401);
    const since=new Date(Date.now()-7*86400000);
    const convs=await Conversation.find({participants:me,deletedBy:{$nin:[me]},isBlocked:{$ne:true},'blockedUsers.0':{$exists:false}})
      .select('_id kind name clearedAtBy').lean();
    if(!convs.length)return res.json({messages:[],badgeCount:0,unreadMessageIds:[]});
    const byId=new Map(convs.map(c=>[String(c._id),c]));
    const scopes=convs.map(c=>{
      const cleared=clearedAtFor(c,me);
      return {conversation:c._id,createdAt:{$gt:cleared&&cleared>since?cleared:since}};
    });
    const filter={$and:[{$or:scopes},{$or:[{expiresAt:null},{expiresAt:{$gt:new Date()}}]}],sender:{$ne:me},deletedBy:{$nin:[me]},readBy:{$nin:[me]},deliveredBy:{$nin:[me]}};
    const messages=await Message.find(filter).populate('sender','name').sort({createdAt:1,_id:1}).limit(50).lean();
    const {deliveredBy:pendingOnly,...unreadFilter}=filter;
    // Badge includes older unread messages; recovery window only limits alerts.
    const totalScopes=convs.map(c=>{const cleared=clearedAtFor(c,me);return {conversation:c._id,...(cleared?{createdAt:{$gt:cleared}}:{})}});
    const totalFilter={...unreadFilter,$and:[{$or:totalScopes},filter.$and[1]]};
    const count=await Message.countDocuments(totalFilter);
    const unreadIds=req.nativeDevice?await Message.find(totalFilter).select('_id').sort({createdAt:-1}).limit(500).lean():null;
    res.set('Cache-Control','no-store');
    res.json({badgeCount:count,...(unreadIds?{unreadMessageIds:unreadIds.map(m=>String(m._id))}:{}),messages:messages.map(m=>{
      const c=byId.get(String(m.conversation));
      const sender=m.sender?.name||'Rosario Market';
      return {type:c?.kind==='group'?'group_message':'chat_message',title:c?.kind==='group'?String(c.name||'Grupo')+' · '+sender:'Mensaje de '+sender,body:Array.from(m.text||'Te enviaron una imagen').slice(0,280).join(''),conversationId:String(m.conversation),messageId:String(m._id),recipient:String(me),url:'/chatpage?conversationId='+m.conversation,badgeCount:Math.max(1,count),...(req.nativeDevice?require('../utils/chatDeliveryProof').issue(req.nativeDevice._id,me,m._id):{})};
    })});
  }catch(err){console.error('[chat pending delivery]',err.message);res.status(500).json({error:'No se pudo sincronizar mensajes pendientes'});}
};

// ─── GET /api/chat/conversations/:id/messages ─────────────────────────────────
exports.getMessages = async (req, res) => {
  try {
    const mongoose = require('mongoose');
    const me     = req.user?._id || req.user?.id;
    const convId = req.params.id;
    const limit  = Math.max(1,Math.min(parseInt(req.query.limit) || 50, 100));
    const skip   = Math.max(0,parseInt(req.query.skip) || 0);

    if (!me) return res.status(401).json({ error: 'No autenticado' });
    if (!mongoose.Types.ObjectId.isValid(convId))
      return res.status(400).json({ error: 'ID de conversación inválido' });

    const conv = await Conversation.findOne({ _id: convId, participants: me });
    if (!conv) return res.status(404).json({ error: 'Conversación no encontrada' });

    const clearedAt = clearedAtFor(conv,me);
    const msgs = await Message.find({
      conversation: convId,
      deletedBy:    { $nin: [me] },
      ...(clearedAt ? { createdAt: { $gt: clearedAt } } : {}),
      $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }],
    })
      .populate('sender', 'name avatar logo')
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit);

    res.json({
      messages:      msgs.reverse(),
      clearedAt,
      isBlocked:     conv.isBlocked     || false,
      blockedBy:     conv.blockedBy?.toString() || null,
      blockedAt:     conv.blockedAt     || null,
      blockReportId: conv.blockReportId?.toString() || null,
      blockedUsers:  (conv.blockedUsers || []).map(id => id.toString()),
      temporaryMode: conv.temporaryMode || { enabled: false, ttlHours: 24 },
    });
  } catch (err) {
    console.error('[chat] getMessages ERROR:', err.message);
    res.status(500).json({ error: err.message || 'Error al obtener mensajes' });
  }
};

// ─── POST /api/chat/messages ──────────────────────────────────────────────────
exports.sendMessage = async (req, res) => {
  try {
    const me     = req.user?._id || req.user?.id;
    const { conversationId, text, replyTo, replyAs, inlineNonce, clientNonce } = req.body;
    let directId;
    if (inlineNonce !== undefined || replyAs !== undefined) {
      if (replyAs !== String(me) || !/^[a-f0-9-]{36}$/.test(inlineNonce) ||
          typeof text !== 'string' || text.length > 600 || req.file)
        return res.status(403).json({error:'Revisá la sesión y la respuesta.'});
      directId = require('node:crypto').createHash('sha256')
        .update(JSON.stringify([String(me),conversationId,inlineNonce])).digest('hex').slice(0,24);
    }

    if (clientNonce !== undefined) {
      if (directId || !/^[a-f0-9-]{36}$/i.test(clientNonce))
        return res.status(400).json({error:'Identificador de envío inválido'});
      directId = require('node:crypto').createHash('sha256')
        .update(JSON.stringify(['web',String(me),conversationId,clientNonce])).digest('hex').slice(0,24);
    }
    if (!conversationId) return res.status(400).json({ error: 'conversationId requerido' });
    if (!text?.trim() && !req.file) return res.status(400).json({ error: 'Enviá texto o imagen' });

    const conv = await Conversation.findOne({ _id: conversationId, participants: me });
    if (!conv) return res.status(404).json({ error: 'Conversación no encontrada' });

    if (conv.isBlocked || (conv.blockedUsers || []).length) {
      if (req.file?.path && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
      return res.status(403).json({
        error:      conv.isBlocked ? 'Esta conversación está bloqueada por un reporte' : 'No se pueden enviar mensajes porque un usuario bloqueó este chat',
        isBlocked:  true,
        blockedBy:  conv.blockedBy?.toString() || null,
        iAmBlocker: me.toString() === conv.blockedBy?.toString(),
      });
    }

    const existingMessage = () => Message.findOne({_id:directId,sender:me,conversation:conversationId}).populate('sender','name avatar logo');
    if (directId) {
      const existing = await existingMessage();
      if (existing) return res.json(existing);
    }
    // ── Subir imagen a Cloudinary ─────────────────────────────────────────
    let imageUrl = null;
    let imagePublicId = null;
    if (req.file) {
      try {
        const result = await uploadChatImage(req.file);
        imageUrl = result.secure_url;
        imagePublicId = result.public_id;
      } catch (uploadErr) {
        console.error('[chat] Cloudinary error:', uploadErr.message);
        return res.status(500).json({ error: 'Error al subir la imagen' });
      }
    }

    let replySnapshot = undefined;
    if (replyTo) {
      const quoted = await Message.findOne({ _id: replyTo, conversation: conversationId })
        .populate('sender', 'name');
      if (!quoted) return res.status(400).json({ error: 'El mensaje citado no existe' });
      replySnapshot = {
        messageId: quoted._id,
        text: quoted.text || '',
        image: quoted.image || null,
        senderName: quoted.sender?.name || 'Mensaje',
      };
    }

    let msg;
    try { msg = await Message.create({
      ...(directId ? {_id:directId} : {}),
      conversation: conversationId,
      sender:       me,
      text:         text?.trim() || '',
      image:        imageUrl,
      imagePublicId,
      replyTo:      replyTo || null,
      replySnapshot,
      expiresAt: conv.temporaryMode?.enabled
        ? new Date(Date.now() + Math.max(1, Math.min(168, conv.temporaryMode.ttlHours || 24)) * 60 * 60 * 1000)
        : null,
      deliveredBy:  [me],
      readBy:       [me],
    }); } catch (err) {
      if (directId && err.code === 11000) {
        const existing = await existingMessage();
        if (existing) {
          if (imagePublicId) await destroyChatImage(imagePublicId).catch(()=>{});
          return res.json(existing);
        }
      }
      throw err;
    }

    await Conversation.findByIdAndUpdate(conversationId, {
      lastMessage: msg._id,
      updatedAt:   msg.createdAt,
      $pull: { deletedBy: { $in: conv.participants } },
    });

    const populated = await Message.findById(msg._id)
      .populate('sender', 'name avatar logo');

    // ── FIX CRÍTICO: emitir a sala personal de cada participante ──────────
    // pid es un ObjectId de Mongoose → hay que convertir a string con .toString()
    // sin esto, `user_${pid}` genera "user_[object Object]" y nadie recibe nada
    const io = req.app.get('io');
    if (io) {
      conv.participants.forEach(pid => {
        const pidStr = pid.toString();  // ← THE FIX
        console.log(`[chat] → new_message a user_${pidStr}`);
        io.to(`user_${pidStr}`).emit('new_message', populated);
      });
    } else {
      console.error('[chat] ⚠️ io no disponible — Socket.IO no inicializado correctamente');
    }

    const recipients = conv.participants.map(String).filter(id => id !== String(me));
    const notifyUsers = require('../utils/chatPush').notifyChatUsers;
    // Each recipient gets their real total of unread chat messages. Android
    // uses this value for the launcher badge (1, 2, 3...) just like a messenger.
    const dispatchNotifications = Promise.allSettled(recipients.map(async recipientId => {
      const badgeCount = await Conversation.distinct('_id',{participants:recipientId,deletedBy:{$ne:recipientId}})
        .then(ids=>Message.countDocuments({
        conversation: {$in:ids},
        sender: { $ne: recipientId },
        readBy: { $nin: [recipientId] },
        deletedBy: { $nin: [recipientId] },
        $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }],
      })).catch(()=>1);
      return notifyUsers([recipientId], {
        title: conv.kind === 'group' ? `${conv.name || 'Grupo'} · ${populated.sender?.name || 'Mensaje'}` : `Mensaje de ${populated.sender?.name || 'Rosario Market'}`,
        body: populated.text || 'Te enviaron una imagen',
        url: `/chatpage?conversationId=${conversationId}`,
        tag: `chat-${conversationId}`,
        type: conv.kind === 'group' ? 'group_message' : 'chat_message',
        icon: populated.sender?.avatar || populated.sender?.logo,
        conversationId: String(conversationId),
        messageId: String(populated._id),
        badgeCount: Math.max(1, badgeCount),
      });
    })).then(notifications => {
      if (notifications.some(r=>r.status==='rejected' || !r.value?.totalDelivered))
        console.warn('[chat] Push no confirmado para uno o más destinatarios', String(msg._id));
    });

    // Keep the push job alive after responding on Vercel. A slow push provider
    // must not delay or turn a successfully saved chat message into an error.
    // On other runtimes (or without the request context), await as before.
    let scheduled = false;
    if (typeof process !== 'undefined' && process.env.VERCEL === '1') {
      try {
        require('@vercel/functions').waitUntil(dispatchNotifications);
        scheduled = true;
      } catch (err) { console.warn('[chat] waitUntil unavailable; awaiting push', err.message); }
    }
    if (!scheduled) await dispatchNotifications;
    res.status(201).json(populated);
  } catch (err) {
    if (req.file?.path && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    console.error('[chat] sendMessage:', err);
    res.status(500).json({ error: 'Error al enviar mensaje' });
  }
};

exports.reactToMessage = async (req, res) => {
  try {
    const me = req.user?._id || req.user?.id; const emoji = req.body.emoji;
    if (!['👍','❤️','😂','😮','😢','🙏','✅'].includes(emoji)) return res.status(400).json({ error: 'Reacción inválida' });
    const msg = await Message.findById(req.params.id);
    if (!msg) return res.status(404).json({ error: 'Mensaje no encontrado' });
    const conv = await Conversation.findOne({ _id: msg.conversation, participants: me });
    if (!conv) return res.status(403).json({ error: 'Sin acceso' });
    if (conv.isBlocked || (conv.blockedUsers || []).length) return res.status(403).json({error:'Esta conversación está bloqueada'});
    if ((msg.expiresAt && new Date(msg.expiresAt)<=new Date()) || (msg.deletedBy||[]).some(id=>String(id)===String(me))) return res.sendStatus(404);
    const previous=(msg.reactions||[]).find(r=>String(r.user)===String(me));
    if(previous?.emoji===emoji)return res.json({reactions:msg.reactions});
    msg.reactions = (msg.reactions || []).filter(r => String(r.user) !== String(me));
    msg.reactions.push({ user: me, emoji }); await msg.save();
    // Notify the author of the message, not every member of the group.
    const recipient=String(msg.sender?._id||msg.sender||'');
    if(recipient && recipient!==String(me) && conv.participants.some(id=>String(id)===recipient) && !(msg.deletedBy||[]).some(id=>String(id)===recipient)) {
      try {
        const actor=await require('../models/userModel').findById(me).select('name avatar').lean();
        await require('../utils/chatPush').notifyChatUsers([recipient], {
          title: conv.kind==='group' ? conv.name||'Nueva reacción' : 'Nueva reacción',
          body: `${actor?.name||'Alguien'} reaccionó ${emoji}`,
          url:`/chatpage?conversationId=${conv._id}`,
          conversationId:String(conv._id),tag:`reaction-${msg._id}-${me}`,type:'reaction',
        });
      } catch(err) { console.warn('[chat reaction push]',err.code||err.name); }
    }
    res.json({ reactions: msg.reactions });
  } catch (err) { res.status(500).json({ error: 'No se pudo guardar la reacción' }); }
};

// ─── PATCH /api/chat/messages/:id ────────────────────────────────────────────
exports.editMessage = async (req, res) => {
  try {
    const me = req.user?._id || req.user?.id;
    const text = String(req.body.text || '').trim();
    if (!text) return res.status(400).json({ error: 'El mensaje no puede quedar vacío' });
    if (await findForbiddenInObject({ text })) return res.status(400).json({ error: 'El mensaje contiene términos no permitidos' });

    const msg = await Message.findOne({ _id: req.params.id, sender: me });
    if (!msg) return res.status(404).json({ error: 'Mensaje no encontrado' });
    const conv = await Conversation.findOne({ _id: msg.conversation, participants: me });
    if (!conv) return res.status(404).json({ error: 'Conversación no encontrada' });
    if (conv.isBlocked) return res.status(403).json({ error: 'Esta conversación está bloqueada' });

    msg.text = text;
    msg.editedAt = new Date();
    await msg.save();
    const populated = await Message.findById(msg._id).populate('sender', 'name avatar logo');
    const io = req.app.get('io');
    conv.participants.forEach(pid => io?.to(`user_${pid.toString()}`).emit('message_edited', populated));
    res.json(populated);
  } catch (err) {
    console.error('[chat] editMessage:', err);
    res.status(500).json({ error: 'Error al editar mensaje' });
  }
};

// ─── POST /api/chat/messages/:id/delivered ───────────────────────────────────
// A recipient can acknowledge receipt from an authenticated browser/app, or
// from a signed one-message FCM proof even if the web session has expired.
async function persistDelivery(req,res,me,id){
  const msg=await Message.findById(id);
  if(!msg)return res.status(404).json({error:'Mensaje no encontrado'});
  const conv=await Conversation.findOne({_id:msg.conversation,participants:me});
  if(!conv)return res.status(403).json({error:'Sin acceso'});
  if(String(msg.sender)!==String(me)){
    const update=await Message.updateOne({_id:msg._id,deliveredBy:{$ne:me}},{$addToSet:{deliveredBy:me}});
    if(update?.modifiedCount){
      const io=req.app.get('io');
      conv.participants.forEach(pid=>io?.to(`user_${String(pid)}`).emit('message_delivered',{
        messageId:String(msg._id),conversationId:String(msg.conversation),userId:String(me)
      }));
    }
  }
  return res.json({ok:true});
}
exports.markDelivered=async(req,res)=>{
  try{
    return await persistDelivery(req,res,req.user?._id||req.user?.id,req.params.id);
  }catch(err){console.error('[chat delivered]',err.message);res.status(500).json({error:'No se pudo confirmar la entrega'});}
};
exports.confirmPushDelivery=async(req,res)=>{
  try{
    const proof=req.body||{};
    if(!require('../utils/chatDeliveryProof').verify(proof))return res.sendStatus(403);
    const active=await require('../models/fcmDeviceModel').exists({_id:proof.deviceId,user:proof.recipient,active:true});
    if(!active)return res.sendStatus(403);
    return await persistDelivery(req,res,proof.recipient,proof.messageId);
  }catch(err){console.error('[chat push delivery]',err.message);res.sendStatus(500);}
};

// ─── POST /api/chat/conversations/:id/read ───────────────────────────────────
exports.confirmWebDelivery=async(req,res)=>{
  try{
    const p=req.body||{};
    if(!require('../utils/webDeliveryProof').verify(p))return res.sendStatus(403);
    const dedicated=await require('../utils/chatBrowserRegistration').collection().findOne({_id:p.endpoint});
    const active=dedicated?String(dedicated.user)===p.recipient:
      await require('../models/pushsuscriptionmodel').exists({'subscription.endpoint':p.endpoint,user:p.recipient});
    if(!active)return res.sendStatus(403);
    return await persistDelivery(req,res,p.recipient,p.messageId);
  }catch(err){console.error('[web push delivery]',err.message);res.sendStatus(500);}
};
exports.markAsRead = async (req, res) => {
  try {
    const me     = req.user?._id || req.user?.id;
    const convId = req.params.id;

    const conv = await Conversation.findOne({ _id: convId, participants: me });
    if (!conv) return res.status(404).json({ error: 'Conversación no encontrada' });

    // New clients confirm the exact messages rendered, never a later message
    // that arrived between the history request and the read acknowledgement.
    const ids=req.body?.messageIds;
    if(ids!==undefined&&(!Array.isArray(ids)||ids.length>100||ids.some(id=>typeof id!=='string'||!/^[a-f0-9]{24}$/i.test(id))))return res.sendStatus(400);
    const cleared=clearedAtFor(conv,me);
    await Message.updateMany(
      { conversation: convId, sender:{$ne:me}, readBy: { $nin: [me] },deletedBy:{$nin:[me]},
        ...(cleared?{createdAt:{$gt:cleared}}:{}),...(ids?{_id:{$in:ids}}:{}),
        $or:[{expiresAt:null},{expiresAt:{$gt:new Date()}}] },
      { $addToSet: { readBy: me, deliveredBy: me } }
    );

    const io = req.app.get('io');
    if (io) {
      conv.participants.forEach(pid => {
        io.to(`user_${pid.toString()}`).emit('messages_read', { conversationId: convId, readerId:String(me),...(ids?{messageIds:ids}:{}) });
      });
    }

    res.json({ ok: true });
  } catch (err) {
    console.error('[chat] markAsRead:', err);
    res.status(500).json({ error: 'Error al marcar como leído' });
  }
};

// ─── DELETE /api/chat/conversations/:id ──────────────────────────────────────
exports.deleteConversation = async (req, res) => {
  try {
    const me     = req.user?._id || req.user?.id;
    const convId = req.params.id;

    const conv = await Conversation.findOne({ _id: convId, participants: me });
    if (!conv) return res.status(404).json({ error: 'Conversación no encontrada' });

    await Conversation.updateOne({ _id: convId }, { $addToSet: { deletedBy: me } });
    res.json({ ok: true });
  } catch (err) {
    console.error('[chat] deleteConversation:', err);
    res.status(500).json({ error: 'Error al borrar conversación' });
  }
};

// ─── DELETE /api/chat/messages/:id ───────────────────────────────────────────
exports.deleteMessage = async (req, res) => {
  try {
    const me  = req.user?._id || req.user?.id;
    const msg = await Message.findOne({ _id: req.params.id, sender: me });
    if (!msg) return res.status(404).json({ error: 'Mensaje no encontrado' });

    const chatImagePublicId = msg.imagePublicId || legacyChatPublicId(msg.image);
    if (chatImagePublicId) {
      try {
        await destroyChatImage(chatImagePublicId);
      } catch (cloudinaryError) {
        console.error('[chat] No se pudo borrar imagen de Cloudinary:', cloudinaryError.message);
        return res.status(502).json({ error: 'No se pudo eliminar la imagen adjunta; el mensaje se conservó para evitar archivos huérfanos' });
      }
    }

    await Message.deleteOne({ _id: msg._id });
    const newest = await Message.findOne({ conversation: msg.conversation }).sort({ createdAt: -1 });
    await Conversation.findByIdAndUpdate(msg.conversation, {
      lastMessage: newest?._id || null,
      ...(newest ? { updatedAt: newest.createdAt } : {}),
    });

    const io = req.app.get('io');
    if (io) {
      const conv = await Conversation.findById(msg.conversation);
      conv?.participants.forEach(pid => {
        io.to(`user_${pid.toString()}`).emit('message_deleted', {
          messageId:      msg._id,
          conversationId: msg.conversation,
        });
      });
    }

    res.json({ ok: true });
  } catch (err) {
    console.error('[chat] deleteMessage:', err);
    res.status(500).json({ error: 'Error al borrar mensaje' });
  }
};

// ─── PATCH /api/chat/conversations/:id/unblock  (solo admin) ─────────────────
exports.unblockConversation = async (req, res) => {
  try {
    const User  = require('../models/userModel');
    const admin = await User.findById(req.user?._id || req.user?.id);
    if (admin?.role !== 'admin')
      return res.status(403).json({ error: 'Solo admins pueden desbloquear conversaciones' });

    const conv = await Conversation.findByIdAndUpdate(
      req.params.id,
      { $set: { isBlocked: false, blockedBy: null, blockedAt: null, blockReportId: null } },
      { new: true }
    );
    if (!conv) return res.status(404).json({ error: 'Conversación no encontrada' });

    const io = req.app.get('io');
    if (io) {
      conv.participants.forEach(pid => {
        io.to(`user_${pid.toString()}`).emit('conversation_unblocked', {
          conversationId: conv._id.toString(),
          reason:         'El administrador desbloqueó esta conversación.',
        });
      });
    }

    res.json({ ok: true, conversationId: conv._id });
  } catch (err) {
    console.error('[chat] unblockConversation:', err);
    res.status(500).json({ error: 'Error al desbloquear conversación' });
  }
};

// ─── DELETE /api/chat/conversations/:id/messages — vaciar solo para mí ──────
exports.clearConversation = async (req, res) => {
  try {
    const mongoose=require('mongoose');
    const me = req.user?._id || req.user?.id;
    if(!me || !mongoose.Types.ObjectId.isValid(me))return res.sendStatus(401);
    if(!mongoose.Types.ObjectId.isValid(req.params.id))return res.status(400).json({error:'Conversación inválida'});
    const userId=String(me);
    // A single atomic update keeps other participants' history intact. Use the
    // database clock so simultaneous clear requests cannot leave a missing cutoff.
    const conv=await Conversation.findOneAndUpdate(
      {_id:req.params.id,participants:me},
      [{$set:{clearedAtBy:{$concatArrays:[
        {$filter:{input:{$ifNull:['$clearedAtBy',[]]},as:'entry',cond:{$ne:[{$toString:'$$entry.user'},userId]}}},
        [{user:new mongoose.Types.ObjectId(userId),at:'$$NOW'}]
      ]}}}],
      {returnDocument:"after",updatePipeline:true,timestamps:false}
    );
    if(!conv)return res.status(404).json({error:'Conversación no encontrada'});
    const clearedAt=clearedAtFor(conv,me);
    if(!clearedAt)throw new Error('No se registró el vaciado');
    // Only historical messages may be marked for this user. A message arriving
    // after the cutoff must not be marked as read or hidden by this operation.
    // The persisted cutoff is authoritative even if this secondary update fails.
    try{
      await Message.updateMany(
        {conversation:conv._id,createdAt:{$lte:clearedAt},sender:{$ne:me},readBy:{$nin:[me]}},
        {$addToSet:{readBy:me}}
      );
    }catch(err){console.warn('[chat] clear unread cleanup:',err.message)}
    res.json({ok:true,clearedAt});
  }catch(err){
    console.error('[chat] clearConversation:',err);
    res.status(500).json({error:'No se pudo vaciar el chat. Intentá nuevamente.'});
  }
};

// ─── PATCH /api/chat/conversations/:id/block — bloqueo personal reversible ─
exports.toggleUserBlock = async (req, res) => {
  try {
    const me = req.user?._id || req.user?.id;
    const conv = await Conversation.findOne({ _id: req.params.id, participants: me });
    if (!conv) return res.status(404).json({ error: 'Conversación no encontrada' });
    const currentlyBlocked = (conv.blockedUsers || []).some(id => id.toString() === me.toString());
    await Conversation.updateOne(
      { _id: conv._id },
      currentlyBlocked ? { $pull: { blockedUsers: me } } : { $addToSet: { blockedUsers: me } }
    );
    res.json({ ok: true, blocked: !currentlyBlocked, blockedByMe: !currentlyBlocked });
  } catch (err) {
    console.error('[chat] toggleUserBlock:', err);
    res.status(500).json({ error: 'Error al cambiar el bloqueo' });
  }
};

// ─── PATCH /api/chat/conversations/:id/temporary ────────────────────────────
exports.setTemporaryMode = async (req, res) => {
  try {
    const me = req.user?._id || req.user?.id;
    const conv = await Conversation.findOne({ _id: req.params.id, participants: me });
    if (!conv) return res.status(404).json({ error: 'Conversación no encontrada' });
    const enabled = Boolean(req.body.enabled);
    const ttlHours = [1, 24, 168].includes(Number(req.body.ttlHours)) ? Number(req.body.ttlHours) : 24;
    const temporaryMode = { enabled, ttlHours, enabledBy: enabled ? me : null, updatedAt: new Date() };
    await Conversation.updateOne({ _id: conv._id }, { $set: { temporaryMode } });
    res.json({ ok: true, temporaryMode });
  } catch (err) {
    console.error('[chat] setTemporaryMode:', err);
    res.status(500).json({ error: 'Error al configurar mensajes temporales' });
  }
};

