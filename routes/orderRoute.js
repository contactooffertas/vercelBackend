const notifyOrder = require('../utils/orderNotice');
const express  = require("express");
const router   = express.Router();
const auth     = require("../middleware/authMiddleware");
const Order    = require("../models/orderModel");
const Business = require("../models/businessModel");
const { isSafeHttpsUrl, paymentMode } = require("../utils/externalPayment");
const { validAccessToken } = require("../utils/mercadoPagoOAuth");
const { needsDeliveryReview, mayRequestDeliveryReview } = require("../utils/orderLifecycle");

function Product() {
  return require("mongoose").model("Product");
}

router.post("/", auth, async (req, res) => {
  try {
    const Prod = Product();
    const { items: requested, businessId, businessName, businessPhone } = req.body;
    if(!Array.isArray(requested)||!requested.length||requested.some(i=>!Number.isSafeInteger(i.quantity)||i.quantity<1))
      return res.status(400).json({message:"Pedido inválido."});
    const items=[];
    let total=0;
    for(const i of requested){
      const p=await Prod.findById(i.product).lean();
      if(!p||p.blocked||p.paused||String(p.businessId)!==String(businessId))return res.status(409).json({message:"Producto no disponible."});
      const flash=p.flashOffer?.active && +new Date(p.flashOffer.endAt)>Date.now();
      const price=Math.round((flash?(p.originalPrice||p.price)*(1-p.flashOffer.discount/100):p.price*(1-(p.discount||0)/100))*100)/100;
      if(!Number.isFinite(price)||price<0)return res.status(409).json({message:"Precio inválido."});
      items.push({...i,name:p.name,price});
      total+=price*i.quantity;
    }

    // ── PASO 1: Verificar y descontar stock de forma atómica ──────────────
    const reserved = [];
    for (const item of items) {
      const updated = await Prod.findOneAndUpdate(
        {
          _id:   item.product,
          paused: { $ne:true },
          stock: { $gte: item.quantity },
        },
        { $inc: { stock: -item.quantity } },
        { new: true }
      );

      if (!updated) {
        for(const previous of reserved) await Prod.findByIdAndUpdate(previous.product,{$inc:{stock:previous.quantity}});
        return res.status(400).json({
          message: `Producto pausado o stock insuficiente para "${item.name}". Verificá la cantidad disponible e intentá de nuevo.`,
        });
      }
      reserved.push(item);
    }

    // ── PASO 2: Crear la orden (stock ya reservado) ───────────────────────
    const order = await Order.create({
      user:          req.user.id,
      items,
      businessId,
      businessName,
      businessPhone,
      total,
      status:        "pending",
    });

    await notifyOrder(order,"created");
    // ── PASO 3: Notificar al vendedor via socket ──────────────────────────
    const io = req.app.get("io");
    if (io && businessId) {
      const biz = await Business.findById(businessId).select("owner").lean();
      if (biz) {
        io.to(`user_${biz.owner}`).emit("newOrder", { orderId: order._id });
      }
    }

    res.status(201).json({ message: "Orden creada con éxito", order });
  } catch (err) {
    console.error("Error POST /orders:", err);
    res.status(500).json({ message: "Error al crear la orden" });
  }
});

// ─── GET /api/orders/my ───────────────────────────────────────────────────
router.get("/my", auth, async (req, res) => {
  try {
    if (req.query?.notices === "1") {
      const rows = await Order.find({user:req.user.id,hiddenPurchases:{$ne:req.user.id},buyerStatusSeenAt:null,
        $or:[{status:{$in:["confirmed","shipped","delivered","returned"]}},{"payment.status":"rejected"}]})
        .select("status businessName buyerStatusSeenAt payment.status payment.refundStatus")
        .sort({createdAt:-1}).lean();
      return res.set("Cache-Control","private, no-store").json(rows);
    }
    const orders = await Order.find({ user: req.user.id, hiddenPurchases: { $ne: req.user.id } })
      .sort({ createdAt: -1 })
      .lean();

    const formatted = orders.map(o => ({
      _id:           o._id,
      date:          o.date || o.createdAt,
      total:         o.total,
      status:        o.status,
      deliveryMode: o.deliveryMode || null,
      businessName:  o.businessName  || "",
      businessPhone: o.businessPhone || "",
      businessId:    o.businessId    || null,
      buyerRating:   o.buyerRating   || null,
      sellerRating:  o.sellerRating  || null,
      shippedAt: o.shippedAt || null,
      needsDeliveryReview: needsDeliveryReview(o) || Boolean(o.deliveryReviewRequestedAt),
      deliveryReviewRequestedAt: o.deliveryReviewRequestedAt || null,
      deliveryReviewReason: o.deliveryReviewReason || "",
      payment:       o.payment       || null,
      buyerStatusSeenAt: o.buyerStatusSeenAt || null,
      items: o.items.map(i => ({
        productId: i.product,
        name:      i.name,
        quantity:  i.quantity,
        price:     i.price,
      })),
    }));

    res.json(formatted);
  } catch (err) {
    console.error("Error /orders/my:", err);
    res.status(500).json({ message: "Error al obtener pedidos" });
  }
});

// ─── GET /api/orders/seller ───────────────────────────────────────────────
router.get("/seller", auth, async (req, res) => {
  try {
    const Prod     = Product();
    const business = await Business.findOne({ owner: req.user.id }).lean();

    const myProducts = business
      ? await Prod.find({ businessId: business._id }).select("_id").lean()
      : [];
    const myProductIds = myProducts.map(p => p._id.toString());

    if (req.query?.notices === "1") {
      if(!business)return res.set("Cache-Control","private, no-store").json([]);
      const rows=await Order.find({hiddenSales:{$ne:req.user.id},sellerSeenAt:null,$and:[
        {$or:[{businessId:business._id},{businessId:null,"items.product":{$in:myProductIds}}]},
        {$or:[{status:{$in:["pending","delivered","returned"]}},{"payment.status":"verifying"},{"payment.refundStatus":"requested"},{deliveryReviewRequestedAt:{$ne:null}}]}
      ]}).select("status businessName sellerSeenAt payment.status payment.refundStatus deliveryReviewRequestedAt user")
        .populate("user","name").sort({createdAt:-1}).lean();
      return res.set("Cache-Control","private, no-store").json(rows.map(({user,...order})=>({...order,buyer:{name:user?.name||"Comprador"}})));
    }

    let orders = [];
    if (business) {
      orders = await Order.find({ hiddenSales: { $ne: req.user.id },
        $or: [
          { businessId: business._id },
          { businessId: null, "items.product": { $in: myProductIds } },
        ],
      })
        .populate("user", "name email avatar buyerRating buyerTotalRatings")
        .sort({ createdAt: -1 })
        .lean();
    } else {
      orders = await Order.find({ hiddenSales: { $ne: req.user.id }, "items.product": { $in: myProductIds } })
        .populate("user", "name email avatar buyerRating buyerTotalRatings")
        .sort({ createdAt: -1 })
        .lean();
    }

    const seen   = new Set();
    const unique = orders.filter(o => {
      const id = o._id.toString();
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });

    const formatted = unique.map(o => ({
      _id:           o._id,
      date:          o.date || o.createdAt,
      total:         o.total,
      status:        o.status,
      deliveryMode: o.deliveryMode || null,
      businessName:  o.businessName  || "",
      businessPhone: o.businessPhone || "",
      buyerRating:   o.buyerRating   || null,
      sellerRating:  o.sellerRating  || null,
      shippedAt: o.shippedAt || null,
      needsDeliveryReview: needsDeliveryReview(o) || Boolean(o.deliveryReviewRequestedAt),
      deliveryReviewRequestedAt: o.deliveryReviewRequestedAt || null,
      deliveryReviewReason: o.deliveryReviewReason || "",
      payment:       o.payment       || null,
      sellerSeenAt:  o.sellerSeenAt  || null,
      buyer: {
        _id:               o.user?._id,
        name:              o.user?.name  || "Comprador",
        email:             o.user?.email || "",
        avatar:            o.user?.avatar || "",
        buyerRating:       o.user?.buyerRating       || 0,
        buyerTotalRatings: o.user?.buyerTotalRatings || 0,
      },
      items: o.items
        .filter(i => myProductIds.includes(i.product?.toString()))
        .map(i => ({
          productId: i.product,
          name:      i.name,
          quantity:  i.quantity,
          price:     i.price,
        })),
    }));

    res.json(formatted);
  } catch (err) {
    console.error("Error /orders/seller:", err);
    res.status(500).json({ message: "Error al obtener pedidos del vendedor" });
  }
});

// ─── PAGOS EXTERNOS: BNA / BANCO SANTA FE / MERCADO PAGO ───────────────
// Rosario Market no procesa tarjetas ni guarda credenciales bancarias.
// El regreso del comprador solo pasa el pago a "verifying". El vendedor
// confirma después de verificar la acreditación en su proveedor.

router.post("/:id/payment/start", auth, async (req, res) => {
  try {
    const { provider } = req.body;
    if (!["bna", "santafe", "mercadopago"].includes(provider)) {
      return res.status(400).json({ message: "Medio de pago inválido" });
    }

    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ message: "Orden no encontrada" });
    if (order.user.toString() !== req.user.id) {
      return res.status(403).json({ message: "No autorizado" });
    }

    if (!["pending","confirmed"].includes(order.status) || ["verifying","paid","refunded"].includes(order.payment?.status)) return res.status(409).json({message:"Este pedido ya no admite iniciar otro pago."});
    if (order.payment?.status === "pending" && order.payment?.method !== "direct") {
      if (order.payment.method === provider && isSafeHttpsUrl(order.payment.providerUrl)) return res.json({redirectUrl:order.payment.providerUrl,amount:order.total,paymentStatus:"pending"});
      return res.status(409).json({message:"Ya hay un pago pendiente. Verificá el estado antes de iniciar otro."});
    }
    const business = await Business.findById(order.businessId)
      .select("blocked suspended paymentMethods name mercadoPagoConnection.connectedAt +mercadoPagoConnection.accessToken +mercadoPagoConnection.refreshToken mercadoPagoConnection.expiresAt");
    if (!business || business.blocked || business.suspended) return res.status(404).json({ message: "Negocio no encontrado" });

    const config = business.paymentMethods?.[provider];
    const mode = paymentMode(config, provider === "mercadopago" && Boolean(business.mercadoPagoConnection?.connectedAt));
    const automaticMercadoPago = mode === "automatic";
    if (!mode) {
      return res.status(400).json({ message: "Este negocio no tiene habilitado ese medio de pago." });
    }

    const description = order.items
      .map(item => `${item.quantity}x ${item.name}`)
      .join(", ")
      .slice(0, 240);

    let redirectUrl = config.paymentLink;
    let preferenceId = "";
    if (automaticMercadoPago) {
      const accessToken = await validAccessToken(business);
      const returnUrl = `https://www.rosariomarket.com.ar/pago/retorno?orderId=${order._id}&provider=mercadopago`;
      const preferenceResponse = await fetch("https://api.mercadopago.com/checkout/preferences", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          "X-Idempotency-Key": `rosario-market-${order._id}`,
        },
        body: JSON.stringify({
          items: order.items.map(item => ({
            id: item.product?.toString() || order._id.toString(),
            title: item.name,
            description: `${item.quantity}x ${item.name}`,
            quantity: Number(item.quantity),
            currency_id: "ARS",
            unit_price: Number(item.price),
          })),
          external_reference: order._id.toString(),
          statement_descriptor: "ROSARIO MARKET",
          back_urls: { success: returnUrl, pending: returnUrl, failure: returnUrl },
          auto_return: "approved",
        }),
      });
      const preference = await preferenceResponse.json();
      if (!preferenceResponse.ok || !preference.init_point) {
        console.error("Mercado Pago preference error:", preference);
        return res.status(502).json({ message: "Mercado Pago no pudo preparar este cobro. El vendedor puede usar su link manual." });
      }
      redirectUrl = preference.init_point;
      preferenceId = preference.id || "";
    }

    if (!isSafeHttpsUrl(redirectUrl)) return res.status(400).json({message:"El enlace de pago no es válido."});
    order.payment.method = provider;
    order.payment.status = "pending";
    order.payment.providerUrl = redirectUrl;
    order.payment.providerPreferenceId = preferenceId;
    order.payment.amount = Number(order.total);
    order.payment.description = description;
    order.payment.externalReference = order._id.toString();
    order.payment.initiatedAt = new Date();
    order.payment.returnedAt = null;
    order.payment.confirmedAt = null;
    order.payment.confirmedBy = null;
    await order.save();

    res.json({
      orderId: order._id,
      provider,
      redirectUrl,
      returnUrl: `https://www.rosariomarket.com.ar/pago/retorno?orderId=${order._id}&provider=${provider}`,
      paymentStatus: order.payment.status,
      amount: order.total,
      description,
      message: "Pago iniciado. Al volver, quedará en verificación hasta confirmar la acreditación.",
    });
  } catch (err) {
    console.error("Error /payment/start:", err);
    res.status(500).json({ message: "Error iniciando el pago" });
  }
});

router.patch("/:id/payment/returned", auth, async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ message: "Orden no encontrada" });
    if (order.user.toString() !== req.user.id) {
      return res.status(403).json({ message: "No autorizado" });
    }
    if (!["bna", "santafe", "mercadopago"].includes(order.payment?.method)) {
      return res.status(400).json({ message: "La orden no tiene un pago externo iniciado." });
    }
    if (order.payment.status === "paid") {
      return res.json({ message: "El pago ya está confirmado.", payment: order.payment });
    }

    if(order.payment.status==="verifying") return res.json({payment:order.payment});
    if (order.payment.status !== "pending" || !["pending","confirmed"].includes(order.status)) return res.status(409).json({message:"No hay un pago pendiente para informar."});
    order.payment.status = "verifying";
    order.payment.returnedAt = new Date();
    order.sellerSeenAt = null;
    await order.save();
    await notifyOrder(order,"verifying");

    const business = await Business.findById(order.businessId).select("owner").lean();
    const io = req.app.get("io");
    if (io && business?.owner) {
      io.to(`user_${business.owner}`).emit("paymentVerificationRequested", { orderId: order._id });
    }

    res.json({
      message: "Recibimos tu aviso de pago. El vendedor debe confirmar la acreditación antes del envío.",
      payment: order.payment,
    });
  } catch (err) {
    console.error("Error /payment/returned:", err);
    res.status(500).json({ message: "Error registrando el regreso del pago" });
  }
});

router.patch("/:id/payment/confirm", auth, async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ message: "Orden no encontrada" });

    const business = await Business.findOne({ owner: req.user.id }).lean();
    if (!business || order.businessId?.toString() !== business._id.toString()) {
      return res.status(403).json({ message: "No autorizado" });
    }
    if (!["pending", "verifying"].includes(order.payment?.status)) {
      return res.status(400).json({ message: "El pago no está pendiente de confirmación." });
    }

    order.payment.status = "paid";
    order.payment.confirmedAt = new Date();
    order.payment.confirmedBy = req.user.id;
    if (order.status === "pending") order.status = "confirmed";
    order.buyerStatusSeenAt = null;
    await order.save();
    await notifyOrder(order,"paid");

    const io = req.app.get("io");
    if (io) io.to(`user_${order.user}`).emit("paymentConfirmed", { orderId: order._id });

    res.json({
      message: "Pago confirmado. El pedido ya puede prepararse y despacharse.",
      order,
    });
  } catch (err) {
    console.error("Error /payment/confirm:", err);
    res.status(500).json({ message: "Error confirmando el pago" });
  }
});

router.patch("/:id/payment/reject", auth, async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ message: "Orden no encontrada" });

    const business = await Business.findOne({ owner: req.user.id }).lean();
    if (!business || order.businessId?.toString() !== business._id.toString()) {
      return res.status(403).json({ message: "No autorizado" });
    }

    order.payment.status = "rejected";
    order.buyerStatusSeenAt = null;
    await order.save();
    await notifyOrder(order,"rejected");

    res.json({ message: "Pago marcado como no acreditado.", order });
  } catch (err) {
    res.status(500).json({ message: "Error actualizando el pago" });
  }
});

router.patch("/:id/payment/refund-request", auth, async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ message: "Orden no encontrada" });
    if (order.user.toString() !== req.user.id) {
      return res.status(403).json({ message: "No autorizado" });
    }
    if (order.payment?.status !== "paid") {
      return res.status(400).json({ message: "Solo podés solicitar devolución de un pago confirmado." });
    }

    order.payment.refundStatus = "requested";
    order.payment.refundRequestedAt = new Date();
    order.sellerSeenAt = null;
    await order.save();
    await notifyOrder(order,"refund");

    res.json({
      message: "Solicitud registrada. La devolución monetaria se procesa en el mismo proveedor de pago.",
      payment: order.payment,
    });
  } catch (err) {
    res.status(500).json({ message: "Error solicitando devolución" });
  }
});

router.patch("/:id/payment/refunded", auth, async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ message: "Orden no encontrada" });

    const business = await Business.findOne({ owner: req.user.id }).lean();
    if (!business || order.businessId?.toString() !== business._id.toString()) {
      return res.status(403).json({ message: "No autorizado" });
    }

    order.payment.status = "refunded";
    order.payment.refundStatus = "refunded";
    order.payment.refundedAt = new Date();
    order.buyerStatusSeenAt = null;
    await order.save();
    await notifyOrder(order,"refunded");

    res.json({
      message: "Devolución marcada como realizada. El reintegro debe haberse ejecutado en el proveedor.",
      order,
    });
  } catch (err) {
    res.status(500).json({ message: "Error registrando la devolución" });
  }
});

// ─── PATCH /api/orders/:id/ship ───────────────────────────────────────────
// Stock no se toca — ya fue descontado al crear la orden.
router.patch("/:id/accept", auth, async (req,res)=>{
  try{
    const business=await Business.findOne({owner:req.user.id}).select("_id").lean();
    if(!business)return res.sendStatus(403);
    const order=await Order.findOneAndUpdate(
      {_id:req.params.id,businessId:business._id,status:"pending"},
      {$set:{status:"confirmed",buyerStatusSeenAt:null,sellerSeenAt:new Date()}},
      {new:true}
    );
    if(!order)return res.status(409).json({message:"El pedido ya cambió o no pertenece a tu negocio."});
    const pushAccepted=await notifyOrder(order,"accepted");
    res.json({order,pushAccepted});
  }catch{res.status(500).json({message:"No se pudo aceptar el pedido."})}
});

router.patch("/:id/ship", auth, async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ message: "Orden no encontrada" });

    const business = await Business.findOne({ owner: req.user.id }).select("_id name").lean();
    const ownsOrder = business && (
      order.businessId?.toString() === business._id.toString() ||
      (!order.businessId && order.businessName === business.name)
    );
    if (!ownsOrder) {
      return res.status(403).json({ message: "No estás autorizado para despachar este pedido." });
    }
    if (!["pending", "confirmed"].includes(order.status)) {
      return res.status(400).json({ message: "Este pedido ya fue despachado o finalizado." });
    }

    if (order.payment?.method && order.payment.method !== "direct" && order.payment.status !== "paid") {
      return res.status(400).json({
        message: "No podés despachar este pedido hasta que el pago esté confirmado.",
        code: "PAYMENT_NOT_CONFIRMED",
      });
    }

    order.status = "shipped";
    order.shippedAt = new Date();
    order.buyerStatusSeenAt = null;
    await order.save();
    const pushAccepted = await notifyOrder(order,"shipped");

    const io = req.app.get("io");
    if (io) io.to(`user_${order.user}`).emit("orderShipped", { orderId: order._id });

    res.json({ message: "Pedido marcado como enviado", pushAccepted, order });
  } catch (err) {
    console.error("Error /ship:", err);
    res.status(500).json({ message: "Error al despachar pedido" });
  }
});

// El vendedor abrió su bandeja: los pedidos dejan de contarse como nuevos.
router.patch("/seller/read", auth, async (req, res) => {
  try {
    const business = await Business.findOne({ owner: req.user.id }).select("_id name").lean();
    if (!business) return res.json({ success: true, modifiedCount: 0 });
    const result = await Order.updateMany(
      { $or: [{ businessId: business._id }, { businessId: null, "items.product": { $in: await Product().find({businessId: business._id}).distinct("_id") } }], hiddenSales: { $ne: req.user.id }, sellerSeenAt: null },
      { $set: { sellerSeenAt: new Date() } }
    );
    res.json({ success: true, modifiedCount: result.modifiedCount || 0 });
  } catch (err) {
    res.status(500).json({ message: "No se pudieron marcar los pedidos como leídos" });
  }
});

// El comprador abrió Mis compras: limpia avisos de cambios de estado.
router.patch("/my/read", auth, async (req, res) => {
  try {
    const result = await Order.updateMany(
      { user: req.user.id, hiddenPurchases: { $ne: req.user.id },  $or: [{ status: { $in: ["confirmed", "shipped", "delivered", "returned"] } }, { "payment.status": "rejected" }], buyerStatusSeenAt: null },
      { $set: { buyerStatusSeenAt: new Date() } }
    );
    res.json({ success: true, modifiedCount: result.modifiedCount || 0 });
  } catch (err) {
    res.status(500).json({ message: "No se pudieron marcar los avisos como leídos" });
  }
});

// ─── PATCH /api/orders/:id/keep ───────────────────────────────────────────
// Comprador confirma recepción → delivered. Stock no se toca (venta definitiva).
// NUEVO: notifica al vendedor via socket.
router.patch("/:id/keep", auth, async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ message: "Orden no encontrada" });

    if (order.user.toString() !== req.user.id)
      return res.status(403).json({ message: "No autorizado" });

    if (order.status !== "shipped")
      return res.status(400).json({ message: "Solo podés confirmar un pedido despachado." });

    order.status = "delivered";
    order.deliveredAt = new Date();
    order.deliveryReviewRequestedAt = null;
    order.sellerSeenAt = null;
    await order.save();
    await notifyOrder(order,"delivered");

    // ── Notificar al vendedor que el pedido fue recibido ──────────────────
    const io = req.app.get("io");
    if (io && order.businessId) {
      const biz = await Business.findById(order.businessId).select("owner").lean();
      if (biz) {
        io.to(`user_${biz.owner}`).emit("orderDelivered", { orderId: order._id });
      }
    }

    res.json({ message: "Pedido finalizado como entregado", order });
  } catch (err) {
    console.error("Error /keep:", err);
    res.status(500).json({ message: "Error al actualizar pedido" });
  }
});

// ─── PATCH /api/orders/:id/return ────────────────────────────────────────
// Comprador devuelve → returned. Se restaura el stock de cada item.
router.patch("/:id/return", auth, async (req, res) => {
  try {
    const Prod  = Product();
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ message: "Orden no encontrada" });

    if (order.user.toString() !== req.user.id)
      return res.status(403).json({ message: "No autorizado" });

    if (order.status !== "shipped")
      return res.status(400).json({ message: "Solo podés devolver un pedido despachado." });
    order.status = "returned";
    order.sellerSeenAt = null;
    await order.save();


    for (const item of order.items) {
      if (item.product) {
        await Prod.findByIdAndUpdate(item.product, { $inc: { stock: item.quantity } });
      }
    }

    await notifyOrder(order,"returned");
    res.json({ message: "Devolución procesada y stock restituido", order });
  } catch (err) {
    console.error("Error /return:", err);
    res.status(500).json({ message: "Error al procesar devolución" });
  }
});

// Cualquiera de las partes puede señalar una entrega sin confirmar.
// El pedido sigue abierto hasta que el comprador o administración verifique la entrega.
router.patch("/:id/request-delivery-review", auth, async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ message: "Orden no encontrada" });
    const business = await Business.findOne({ owner: req.user.id }).select("_id owner").lean();
    if (!mayRequestDeliveryReview(order, req.user.id, business?._id))
      return res.status(403).json({ message: "No podés revisar este pedido" });
    if (String(order.user) !== String(req.user.id) && !needsDeliveryReview(order))
      return res.status(400).json({ message: "Podés solicitar revisión 72 horas después del despacho" });
    if (!order.deliveryReviewRequestedAt) {
      order.deliveryReviewRequestedAt = new Date();
      order.deliveryReviewRequestedBy = req.user.id;
      order.deliveryReviewReason = String(order.user) === String(req.user.id)
        ? "El comprador aún no recibió el pedido"
        : "El negocio solicita confirmar si el pedido fue recibido";
      await order.save();
      const isBuyer = String(order.user) === String(req.user.id);
      const recipient = isBuyer
        ? (await Business.findById(order.businessId).select('owner').lean())?.owner
        : order.user;
      if (recipient) {
        try {
          await require('./pushRoute').notifyUsers([recipient], {
            title: 'Revisar entrega de un pedido',
            body: isBuyer ? 'El comprador indicó que todavía no recibió el pedido.' : 'Confirmá si recibiste el pedido. Tu respuesta permite cerrar la venta.',
            url: isBuyer ? '/ordenes' : '/panel?tab=purchases', type: 'order', tag: `delivery-review-${order._id}`,
          });
        } catch (notificationError) {
          console.error('No se pudo avisar la revisión de entrega:', notificationError);
        }
      }
    }
    res.json({ message: "Entrega señalada para revisión", deliveryReviewRequestedAt: order.deliveryReviewRequestedAt });
  } catch (err) {
    res.status(500).json({ message: "No se pudo solicitar la revisión" });
  }
});

// ─── DELETE /api/orders/:id ───────────────────────────────────────────────
router.delete("/:id", auth, async (req, res) => {
  try {
    const uid = String(req.user.id || req.user._id);
    const side = req.query.side;
    if (!/^[a-f0-9]{24}$/i.test(req.params.id) || (side !== undefined && !["buyer","seller"].includes(side)))
      return res.status(400).json({ message: "Pedido inválido." });
    const order = await Order.findById(req.params.id).lean();
    if (!order) return res.status(404).json({ message: "Pedido no encontrado." });
    const purchase = side === "buyer" || (side === undefined && String(order.user) === uid);
    let allowed = String(order.user) === uid;
    if (!purchase) {
      const business = await Business.findOne({ owner: uid }).select("_id").lean();
      allowed = Boolean(business && (order.businessId
        ? String(order.businessId) === String(business._id)
        : await Product().exists({ businessId: business._id, _id: { $in: order.items.map(item => item.product).filter(Boolean) } })));
    }
    if (!allowed) return res.status(403).json({ message: "No tenés acceso a este pedido." });
    const field = purchase ? "hiddenPurchases" : "hiddenSales";
    const result = await Order.updateOne({
      _id: order._id, status: { $in: ["delivered", "returned"] },
      "payment.refundStatus": { $ne: "requested" },
      "payment.status": { $nin: ["pending", "verifying"] }
    }, { $addToSet: { [field]: uid } });
    if (!result.matchedCount) return res.status(409).json({ message: "Esperá a que finalicen el pedido y cualquier pago o reintegro pendiente." });
    return res.json({ message: "Se quitó el pedido de tu historial." });
  } catch {
    return res.status(500).json({ message: "No se pudo actualizar el historial." });
  }
});

// ─── POST /api/orders/:id/rate-seller ────────────────────────────────────
router.post("/:id/rate-seller", auth, async (req, res) => {
  try {
    const { rating, comment = "" } = req.body;
    if (!rating || rating < 1 || rating > 5)
      return res.status(400).json({ message: "Rating debe ser entre 1 y 5" });

    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ message: "Orden no encontrada" });

    if (order.user.toString() !== req.user.id)
      return res.status(403).json({ message: "No autorizado" });

    if (order.status !== "delivered")
      return res.status(400).json({ message: "Solo podés calificar órdenes entregadas" });

    if (order.sellerRating?.rating)
      return res.status(400).json({ message: "Ya calificaste este pedido" });

    order.sellerRating = { rating, comment, ratedAt: new Date() };
    await order.save();

    res.json({ message: "Calificación enviada al negocio", sellerRating: order.sellerRating });
  } catch (err) {
    console.error("Error /rate-seller:", err);
    res.status(500).json({ message: "Error al calificar" });
  }
});

// ─── POST /api/orders/:id/rate-buyer ─────────────────────────────────────
router.post("/:id/rate-buyer", auth, async (req, res) => {
  try {
    const { rating, comment = "" } = req.body;
    if (!rating || rating < 1 || rating > 5)
      return res.status(400).json({ message: "Rating debe ser entre 1 y 5" });

    const order = await Order.findById(req.params.id).lean();
    if (!order) return res.status(404).json({ message: "Orden no encontrada" });

    if (order.status !== "delivered")
      return res.status(400).json({ message: "Solo podés calificar órdenes entregadas" });

    const business = await Business.findOne({ owner: req.user.id }).lean();
    if (!business) return res.status(403).json({ message: "No sos vendedor" });

    const isSeller =
      order.businessId?.toString() === business._id.toString() ||
      (!order.businessId && order.businessName === business.name);
    if (!isSeller) return res.status(403).json({ message: "No autorizado" });

    if (order.buyerRating?.rating)
      return res.status(400).json({ message: "Ya calificaste a este comprador" });

    await Order.findByIdAndUpdate(req.params.id, {
      buyerRating: { rating, comment, ratedAt: new Date() },
    });

    res.json({ message: "Calificación enviada al comprador" });
  } catch (err) {
    console.error("Error /rate-buyer:", err);
    res.status(500).json({ message: "Error al calificar" });
  }
});

module.exports = router;


