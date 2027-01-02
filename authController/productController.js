// authController/productController.js  linea 723 <meta name="description" content="${escapeHtml(description)}" />
 
const mongoose = require("mongoose");
const visibility=require("../utils/categoryVisibility");
const Product  = require("../models/productoModel");
const Business = require("../models/businessModel");
const Category = require("../models/categoryModel");
const { learnFromProduct } = require("../utils/searchService");
const Featured = require("../models/featuredModel");
const User     = require("../models/userModel");
const cloudinary = require("../config/cloudinary");
const fs = require("fs");
const {currentGallery, publicIds, planGallery, galleryFields} = require("../utils/productGallery");
async function prepareGallery(product, req, uploaded) {
  const files = req.files || (req.file ? [req.file] : []);
  const plan = planGallery(product, req.body, files);
  if (!plan) return null;
  const gallery = [];
  for (const item of plan) {
    if (item.file === undefined) { gallery.push(item); continue; }
    const result = await cloudinary.uploader.upload(files[item.file].path, { folder: "products" });
    uploaded.push(result.public_id);
    gallery.push({url:result.secure_url, id:result.public_id});
  }
  return galleryFields(gallery);
}
function cleanProductFiles(req) {
  for (const file of req.files || (req.file ? [req.file] : [])) removeTempFile(file.path);
}
const {sharedRead,publicMetadataHeaders}=require("../utils/sharedPublicRead");
const {catalogLimit,MAX_ROTATING_LIMIT,literalProductSearch,PUBLIC_PRODUCT_SELECT,PUBLIC_PRODUCT_PROJECT}=require("../utils/catalogBudget");

async function safeCloudinaryDestroy(publicId) {
  if (!publicId) return;
  try {
    await cloudinary.uploader.destroy(publicId, { invalidate: true });
  } catch (error) {
    console.error("Cloudinary product cleanup error:", error.message);
  }
}

function removeTempFile(path) {
  if (!path) return;
  try { if (fs.existsSync(path)) fs.unlinkSync(path); } catch (_) {}
}
const { findForbiddenInObject } = require("../utils/contentPolicy");
const { normalizeCategory, isValidCategory, categoryQueryValues } = require("../utils/categories");

const SUPERMARKET_CATEGORY = "supermercado";

function normalizedBusinessCategories(business) {
  return [...new Set((business?.categories || []).map(normalizeCategory).filter(Boolean))];
}

async function validateProductCategory(business, requestedCategory) {
  const category = normalizeCategory(requestedCategory);
  if (!category) {
    return { ok: false, message: "Seleccioná una categoría para el producto" };
  }

  await require("../utils/searchService").ensureCategories();
  if(!await Category.exists({slug:category,active:true})&&category!==SUPERMARKET_CATEGORY)return {ok:false,message:"La categoría del producto no está disponible"};
  if(category==="hospedaje")return {ok:false,message:"Publicá el alojamiento desde Mis hospedajes, sin carrito."};
  const businessCategories = normalizedBusinessCategories(business);
  if (businessCategories.includes(SUPERMARKET_CATEGORY)) {
    const activeCategory = await Category.exists({ slug: category, active: true });
    return activeCategory
      ? { ok: true, category }
      : { ok: false, message: "La categoría del producto no está disponible" };
  }

  if (!businessCategories.includes(category)) {
    return {
      ok: false,
      message: "La categoría del producto debe coincidir con el rubro de tu negocio",
    };
  }

  return { ok: true, category };
}

function getPushNotifier() {
  return require("../routes/pushRoute").notifyBusinessFollowers;
}

/* ── Helper: notificación en BD ───────────────────────────────────────────── */
async function createDBNotification(userId, title, message, type = "general", meta = {}) {
  try {
    let Notification;
    try { Notification = require("../models/notificationModel"); } catch (_) { return; }
    await Notification.create({ userId, type, title, message, meta, read: false });
  } catch (err) {
    console.error("[createDBNotification]", err.message);
  }
}

function calcularDistanciaKM(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

const BIZ_SELECT = "categories suspended name city logo blocked verified rating totalRatings followers phone location address featuredPaid featuredUntil cuotaSuscriptor";

function mapBusiness(p) {
  const { businessId, ...rest } = p;
  return { ...rest, business: businessId ?? null };
}

// ─────────────────────────────────────────────
// OFERTA FLASH — helpers
// ─────────────────────────────────────────────

const FLASH_MIN_HOURS = 1;
const FLASH_MAX_HOURS = 24;
const FLASH_MIN_DISCOUNT = 1;
const FLASH_MAX_DISCOUNT = 90;

function emptyFlashOffer() {
  return { active: false, discount: 0, startAt: null, endAt: null, durationHours: 0 };
}

function buildFlashOffer(hours, discount) {
  const h = Math.min(Math.max(parseFloat(hours), FLASH_MIN_HOURS), FLASH_MAX_HOURS);
  const d = Math.min(Math.max(parseFloat(discount), FLASH_MIN_DISCOUNT), FLASH_MAX_DISCOUNT);
  const now = new Date();
  return {
    active: true,
    discount: d,
    startAt: now,
    endAt: new Date(now.getTime() + h * 60 * 60 * 1000),
    durationHours: h,
  };
}

// Recalcula si la oferta flash sigue vigente SIN tocar la DB (para lecturas
// públicas de alto tráfico). Si ya venció, la devuelve como inactiva y con
// el descuento normal del producto, más "flashOfferSecondsLeft" para el
// frontend (countdown).
function normalizeProductMedia(p) {
  if (!p) return p;
  const legacyImage =
    p.image ||
    p.imageUrl ||
    p.photo ||
    p.thumbnail ||
    (Array.isArray(p.images) ? p.images.find(Boolean) : null);

  if (!legacyImage && p.imagePublicId) {
    try {
      p.image = cloudinary.url(p.imagePublicId, { secure: true });
    } catch {}
  } else if (legacyImage && !p.image) {
    p.image = legacyImage;
  }
  p.images = currentGallery(p).map(photo => photo.url);
  return p;
}

function normalizeFlashOffer(p) {
  p = normalizeProductMedia(p);
  const fo = p.flashOffer;
  if (!fo || !fo.active) {
    return { ...p, flashOffer: fo || emptyFlashOffer(), flashOfferSecondsLeft: 0 };
  }
  const now = Date.now();
  const end = fo.endAt ? new Date(fo.endAt).getTime() : NaN;
  if (isNaN(end) || end <= now) {
    return { ...p, flashOffer: { ...fo, active: false }, flashOfferSecondsLeft: 0 };
  }
  return { ...p, flashOfferSecondsLeft: Math.round((end - now) / 1000) };
}

function normalizeFlashOfferList(list) {
  return list.map(normalizeFlashOffer);
}

// ─────────────────────────────────────────────
// RUTAS PRIVADAS
// ─────────────────────────────────────────────

const changePause = require('../utils/productPause');
exports.setProductPause = async (req,res) => {
  try {
    const {status,...result}=await changePause(Product,Business,req.user.id,req.params.id,req.body?.paused);
    return res.status(status).json(result);
  } catch {
    return res.status(500).json({message:'No se pudo actualizar la publicación. Volvé a intentar.'});
  }
};

exports.getMyProducts = async (req, res) => {
  try {
    const business = await Business.findOne({ owner: req.user.id });
    if (!business) return res.json([]);

    // Housekeeping liviano: apagamos en la DB las ofertas flash ya vencidas
    // cada vez que el vendedor entra a ver su lista de productos.
    await Product.updateMany(
      {
        businessId: business._id,
        "flashOffer.active": true,
        "flashOffer.endAt": { $lte: new Date() },
      },
      { $set: { "flashOffer.active": false } }
    );

    const products = await Product.find({ businessId: business._id }).lean();
    res.json(normalizeFlashOfferList(products));
  } catch (err) {
    res.status(500).json({ message: "Error al obtener tus productos" });
  }
};

exports.createProduct = async (req, res) => {
  const uploaded = [];
  let productSaved = false;
  try {
    const business = await Business.findOne({ owner: req.user.id }).select("+adminRemovalAt");
    if (!business) return res.status(400).json({ message: "Crea tu negocio primero" });
    if (business.adminRemovalAt) return res.status(409).json({message:"El negocio está en proceso de baja."});
    const virtual = business.virtualStore === true && await require("../utils/adminCommerce").isAdminCommerceId(req.user.id);
    if (!virtual && !business.location?.coordinates?.length)
      return res.status(400).json({ message: "Tu negocio no tiene ubicación. Editá tu negocio y agregá una dirección." });

    const categoryValidation = await validateProductCategory(business, req.body.category);
    if (!categoryValidation.ok) {
      return res.status(400).json({ message: categoryValidation.message });
    }

    const media = await prepareGallery(null, req, uploaded);

    const {
      price, discount, stock, deliveryRadius, originalPrice,
      flashOfferHours, flashOfferDiscount, category,
      ...rest
    } = req.body;

    let flashOffer = emptyFlashOffer();
    const foHours = parseFloat(flashOfferHours);
    const foDiscount = parseFloat(flashOfferDiscount);
    if (foHours > 0 && foDiscount > 0) {
      flashOffer = buildFlashOffer(foHours, foDiscount);
    }

    if (!await Business.exists({_id:business._id,adminRemovalAt:null})) throw Object.assign(new Error("El negocio está en proceso de baja."),{status:409});
    const newProduct = await Product.create({
      name: rest.name, description: rest.description, paused:false,
      category:       categoryValidation.category,
      price:          parseFloat(price),
      originalPrice:  originalPrice ? parseFloat(originalPrice) : null,
      discount:       parseFloat(discount || 0),
      stock:          parseInt(stock || 10),
      deliveryRadius: virtual ? 0 : parseFloat(deliveryRadius || 0),
      flashOffer,
      user:           req.user.id,
      businessId:     business._id,
      ...media,
      location:       virtual ? null : { type: "Point", coordinates: business.location.coordinates },
      blocked:        false,
      blockedReason:  "",
    });
    productSaved = true;

    getPushNotifier()({
      businessId:      business._id.toString(),
      businessName:    business.name,
      productName:     newProduct.name,
      productId:       newProduct._id.toString(),
      productImageUrl: newProduct.image,
    }).catch(() => {});

    learnFromProduct({
      name: newProduct.name,
      description: newProduct.description,
      category: newProduct.category,
    }).catch(() => {});

    res.status(201).json(normalizeFlashOffer(newProduct.toObject()));
  } catch (err) {
    if (!productSaved) await Promise.all(uploaded.map(safeCloudinaryDestroy));
    res.status(err.status || 500).json({ message: err.status ? err.message : "Error creando producto", detail: err.message });
  } finally {
    cleanProductFiles(req);
  }
};

exports.updateProduct = async (req, res) => {
  const uploaded = [];
  let productSaved = false;
  try {
    const product = await Product.findById(req.params.id);
    if (!product) return res.status(404).json({ message: "Producto no encontrado" });

    const business = await Business.findOne({ owner: req.user.id }).select("+adminRemovalAt");
    if (!business || product.businessId?.toString() !== business._id.toString()) {
      return res.status(403).json({ message: "No tenés permiso para gestionar este producto" });
    }

    if (business.adminRemovalAt) return res.status(409).json({message:"El negocio está en proceso de baja."});
    if(product.promoReservation) return res.status(423).json({message:"Producto adherido a una campaña. Quitalo antes de editar; en vivo solo se permite marcar sin stock."});
    const requestedCategory = req.body.category ?? product.category;
    const categoryValidation = await validateProductCategory(business, requestedCategory);
    if (!categoryValidation.ok) {
      return res.status(400).json({ message: categoryValidation.message });
    }

    const previousPrice = require("../utils/promoRules").referencePrice(product);
    const previousIds = publicIds(product);
    const existingMedia = normalizeProductMedia(product.toObject());
    const media = await prepareGallery(existingMedia, req, uploaded);
    if (media) Object.assign(product, media);

    const {
      price, discount, stock, deliveryRadius, originalPrice,
      flashOfferHours, flashOfferDiscount, category,
      ...rest
    } = req.body;

    if (price !== undefined)          product.price          = parseFloat(price);
    if (originalPrice !== undefined)  product.originalPrice  = originalPrice ? parseFloat(originalPrice) : null;
    if (discount !== undefined)       product.discount       = parseFloat(discount);
    if (stock !== undefined)          product.stock          = parseInt(stock);
    if (deliveryRadius !== undefined) product.deliveryRadius = parseFloat(deliveryRadius);

    // Si mandan datos de oferta flash desde el form de edición, la seteamos.
    // flashOfferHours === "0" (o vacío) => se cancela la oferta.
    if (flashOfferHours !== undefined) {
      const foHours = parseFloat(flashOfferHours);
      const foDiscount = parseFloat(flashOfferDiscount);
      if (foHours > 0 && foDiscount > 0) {
        product.flashOffer = buildFlashOffer(foHours, foDiscount);
      } else {
        product.flashOffer = emptyFlashOffer();
      }
    }

    // Nunca permitir que el vendedor se desbloquee a sí mismo vía este endpoint
    if (rest.name !== undefined) product.name = rest.name;
    if (rest.description !== undefined) product.description = rest.description;
    product.category = categoryValidation.category;

    if (product.businessId) {
      const biz = await Business.findById(product.businessId).select("location virtualStore");
      if (biz?.virtualStore === true) { product.location = null; product.deliveryRadius = 0; }
      else if (biz?.location?.coordinates?.length)
        product.location = { type: "Point", coordinates: biz.location.coordinates };
    }

    const currentPrice=require("../utils/promoRules").referencePrice(product);
    if(Number.isFinite(previousPrice)&&previousPrice>0&&previousPrice!==currentPrice){
      const now=new Date();
      product.priceHistory=[...(product.priceHistory||[]).filter(x=>+new Date(x.at)>+now-30*86400000),{amount:previousPrice,at:now}].slice(-250);
    }
    await product.save();
    productSaved = true;
    if (media) await Promise.all(previousIds.filter(id => !publicIds(product).includes(id)).map(safeCloudinaryDestroy));
    res.json(normalizeFlashOffer(product.toObject()));
  } catch (err) {
    if (!productSaved) await Promise.all(uploaded.map(safeCloudinaryDestroy));
    res.status(err.status || 500).json({ message: err.status ? err.message : "Error actualizando producto", detail: err.message });
  } finally {
    cleanProductFiles(req);
  }
};

exports.deleteProduct = async (req, res) => {
  try {
    const product = await Product.findOneAndDelete({_id:req.params.id,user:req.user.id,promoReservation:{$exists:false}});
    if (!product) return res.status(404).json({ message: "Producto no encontrado" });
    await Promise.all(publicIds(product).map(safeCloudinaryDestroy));
    res.json({ message: "Producto eliminado" });
  } catch (err) {
    res.status(500).json({ message: "Error eliminando producto" });
  }
};

// ─────────────────────────────────────────────
// OFERTA FLASH — activar / cancelar rápido
// PATCH /api/products/:id/flash-offer
// Body activar:  { hours: 1-24, discount: 1-90 }
// Body cancelar: { active: false }
// ─────────────────────────────────────────────
exports.setFlashOffer = async (req, res) => {
  try {
    const { id } = req.params;
    const { hours, discount, active } = req.body;

    const product = await Product.findById(id);
    if (!product) return res.status(404).json({ message: "Producto no encontrado" });

    const business = await Business.findOne({ owner: req.user.id });
    if (!business || product.businessId?.toString() !== business._id.toString()) {
      return res.status(403).json({ message: "No tenés permiso para gestionar este producto" });
    }

    if(product.promoReservation) return res.status(423).json({message:"Producto protegido por campaña."});
    if (active === false) {
      product.flashOffer = emptyFlashOffer();
      await product.save();
      return res.json(normalizeFlashOffer(product.toObject()));
    }

    if (product.paused) return res.status(409).json({message:"Reactivá el producto antes de iniciar una oferta flash."});
    const hoursNum = parseFloat(hours);
    const discountNum = parseFloat(discount);

    if (!hoursNum || hoursNum < FLASH_MIN_HOURS || hoursNum > FLASH_MAX_HOURS) {
      return res.status(400).json({ message: `La duración debe ser entre ${FLASH_MIN_HOURS} y ${FLASH_MAX_HOURS} horas` });
    }
    if (!discountNum || discountNum < FLASH_MIN_DISCOUNT || discountNum > FLASH_MAX_DISCOUNT) {
      return res.status(400).json({ message: `El descuento debe ser entre ${FLASH_MIN_DISCOUNT}% y ${FLASH_MAX_DISCOUNT}%` });
    }

    product.flashOffer = buildFlashOffer(hoursNum, discountNum);
    await product.save();

    res.json(normalizeFlashOffer(product.toObject()));
  } catch (err) {
    res.status(500).json({ message: "Error configurando oferta flash", detail: err.message });
  }
};

// ─────────────────────────────────────────────
// ENVIAR PRODUCTO A REVISIÓN
// PATCH /api/products/:id/request-review
// ─────────────────────────────────────────────
exports.requestProductReview = async (req, res) => {
  try {
    const { id } = req.params;
    const { note = "" } = req.body;

    const product = await Product.findById(id).populate("businessId", "name owner");
    if (!product) return res.status(404).json({ message: "Producto no encontrado" });

    const business = await Business.findOne({ owner: req.user.id });
    if (!business || product.businessId?._id?.toString() !== business._id.toString()) {
      return res.status(403).json({ message: "No tenés permiso para gestionar este producto" });
    }

    if (!product.blocked) {
      return res.status(400).json({ message: "El producto no está bloqueado" });
    }

    if (product.blockType === "permanent") {
      return res.status(400).json({ message: "Este producto tiene un bloqueo permanente y no puede ser enviado a revisión" });
    }

    if (product.underReview) {
      return res.status(400).json({ message: "Este producto ya está bajo revisión" });
    }

    product.underReview = true;
    product.reviewNote  = note;
    await product.save();

    const io = req.app.get("io");
    if (io) {
      io.to("admins").emit("product_review_requested", {
        productId:    product._id,
        productName:  product.name,
        businessName: product.businessId?.name || "",
        sellerNote:   note,
        message:      `⚠️ El vendedor solicitó revisión para el producto "${product.name}"`,
      });
    }

    const admins = await User.find({ role: "admin" }).select("_id").lean();
    for (const admin of admins) {
      await createDBNotification(
        admin._id,
        "⚠️ Revisión de producto solicitada",
        `El vendedor solicitó revisión para "${product.name}". Nota: ${note || "Sin nota"}`,
        "product_review",
        { productId: product._id, businessName: product.businessId?.name }
      );
    }

    res.json({ message: "Producto enviado a revisión. El equipo lo revisará pronto.", product });
  } catch (err) {
    console.error("requestProductReview:", err);
    res.status(500).json({ message: "Error enviando a revisión", error: err.message });
  }
};

// ─────────────────────────────────────────────
// HELPERS DE FILTRADO
// ─────────────────────────────────────────────

function estaEnRango({ p, userLat, userLng, hasUserLocation, maxUserRadiusKM }) {
  // Sin ubicación no ocultamos productos; la distancia se aplica cuando hay
  // una posición real contra la cual calcularla.
  if (!hasUserLocation) return true;

  const refLat = p.location?.coordinates?.[1] ?? p.business?.location?.coordinates?.[1];
  const refLng = p.location?.coordinates?.[0] ?? p.business?.location?.coordinates?.[0];

  if (refLat == null || refLng == null) return !p.deliveryRadius || p.deliveryRadius === 0;

  const dist = calcularDistanciaKM(userLat, userLng, refLat, refLng);

  if (p.deliveryRadius && p.deliveryRadius > 0) return dist <= p.deliveryRadius;
  if (maxUserRadiusKM && maxUserRadiusKM > 0)   return dist <= maxUserRadiusKM;
  return true;
}

function interleaveProducts(featured, organic, featuredEvery = 4) {
  const result = [];
  let fi = 0;
  let oi = 0;

  while (oi < organic.length || fi < featured.length) {
    for (let i = 0; i < featuredEvery && oi < organic.length; i++, oi++) {
      result.push(organic[oi]);
    }
    if (fi < featured.length) {
      result.push(featured[fi++]);
    }
  }
  return result;
}

// ─────────────────────────────────────────────
// RUTAS PÚBLICAS
// ─────────────────────────────────────────────

exports.getFeaturedProducts = async (req, res) => {
  try {
    const { lat, lng, userRadius, userId, limit, category } = req.query;
    const now = new Date();
    const MAX_PER_BIZ    = 3;
    const FEATURED_EVERY = 4;

    const userLat = lat ? parseFloat(lat) : null;
    const userLng = lng ? parseFloat(lng) : null;
    const hasUserLocation = userLat !== null && userLng !== null && !isNaN(userLat) && !isNaN(userLng);
    const maxUserRadiusKM = userRadius ? parseInt(userRadius) / 1000 : null;
    const maxResults = catalogLimit(limit,40,MAX_ROTATING_LIMIT);

    const disabled=await visibility.inactiveValues();
    const categoryFilter = {category:{...(category?{$in:categoryQueryValues(category)}:{}),$nin:disabled}};

    const featuredIndividual = await Product.find({
        paused: { $ne: true },
      featuredPaid:  true,
      featuredUntil: { $gte: now },
      blocked:       { $ne: true },
      ...categoryFilter,
    })
      .select(PUBLIC_PRODUCT_SELECT).populate("businessId", BIZ_SELECT)
      .lean();

    const featuredIndividualIds = new Set(featuredIndividual.map(p => p._id.toString()));

    const featuredBizDocs = await Business.find({
      featuredPaid:  true,
      featuredUntil: { $gte: now },
      blocked:       { $ne: true },
    }).select("_id").lean();

    const featuredBizIds = featuredBizDocs.map(b => b._id);
    let featuredByBiz = [];

    if (featuredBizIds.length) {
      const allBizProducts = await Product.find({
        paused: { $ne: true },
        businessId: { $in: featuredBizIds },
        _id:        { $nin: [...featuredIndividualIds] },
        blocked:    { $ne: true },
        ...categoryFilter,
      })
        .select(PUBLIC_PRODUCT_SELECT).populate("businessId", BIZ_SELECT)
        .lean();

      const countPerBiz = {};
      featuredByBiz = allBizProducts.filter(p => {
        const bizId = p.businessId?._id?.toString();
        if (!bizId) return false;
        countPerBiz[bizId] = (countPerBiz[bizId] || 0) + 1;
        return countPerBiz[bizId] <= MAX_PER_BIZ;
      });
    }

    const allFeatured = [
      ...featuredIndividual.map(p => ({ ...mapBusiness(p), _featuredSource: "product" })),
      ...featuredByBiz.map(p =>     ({ ...mapBusiness(p), _featuredSource: "business" })),
    ]
      .filter(p => !p.business?.blocked && !p.business?.suspended && visibility.isVisible(p.business,disabled))
      .map(p => normalizeFlashOffer({
        ...p,
        _outOfRange: hasUserLocation && !estaEnRango({ p, userLat, userLng, hasUserLocation, maxUserRadiusKM }),
        _isFeatured: true,
      }));

    allFeatured.sort((a, b) => Number(a._outOfRange) - Number(b._outOfRange));

    const excludeIds = new Set([
      ...featuredIndividual.map(p => p._id.toString()),
      ...featuredByBiz.map(p => p._id.toString()),
    ]);

    let followedIds = new Set();
    if (userId) {
      try {
        const u = await User.findById(userId).select("followingBusinesses").lean();
        if (u?.followingBusinesses?.length)
          followedIds = new Set(u.followingBusinesses.map(id => id.toString()));
      } catch { /* silencioso */ }
    }

    let organicForMix = [];
    if (allFeatured.length > 0) {
      const organicRaw = await Product.find({
        paused: { $ne: true },
        _id:          { $nin: [...excludeIds] },
        featuredPaid: { $ne: true },
        blocked:      { $ne: true },
        ...categoryFilter,
      })
        .limit(maxResults * 3)
        .select(PUBLIC_PRODUCT_SELECT).populate("businessId", BIZ_SELECT)
        .lean();

      const organicMapped = organicRaw
        .map(mapBusiness)
        .filter(p => {
          if (p.business?.blocked || p.business?.suspended || !visibility.isVisible(p.business,disabled)) return false;
          const bizId = p.business?._id?.toString();
          if (bizId && followedIds.has(bizId)) return true;
          return estaEnRango({ p, userLat, userLng, hasUserLocation, maxUserRadiusKM });
        })
        .map(p => normalizeFlashOffer({ ...p, _isFeatured: false }));

      organicMapped.sort((a, b) => {
        const aF = followedIds.has(a.business?._id?.toString()) ? 1 : 0;
        const bF = followedIds.has(b.business?._id?.toString()) ? 1 : 0;
        if (aF !== bF) return bF - aF;
        return (b.business?.rating ?? 0) - (a.business?.rating ?? 0);
      });

      organicForMix = organicMapped;
    }

    const mixed = allFeatured.length > 0
      ? interleaveProducts(allFeatured, organicForMix, FEATURED_EVERY)
      : [];

    res.json({
      products: mixed.slice(0, maxResults),
      featuredCount: allFeatured.length,
      hasMoreOrganic: organicForMix.length > maxResults,
    });
  } catch (err) {
    console.error("getFeaturedProducts:", err);
    res.status(500).json({ message: err.message });
  }
};

function buildOrganicQuery(excludeIds, category, search, businessId) {
  const query = {
    paused: { $ne: true },
    blocked: { $ne: true },
  };
  if (excludeIds?.length) query._id = { $nin: excludeIds };
  if (category)   query.category   = { $in: categoryQueryValues(category) };
  if (search)     query.name       = { $regex: literalProductSearch(search), $options: "i" };
  if (businessId) query.businessId = businessId;
  return query;
}

exports.getPublicProducts = async (req, res) => {
  try {
    const { lat, lng, category, search, businessId, limit, userId, userRadius, excludeIds } = req.query;

    const parsedExclude = excludeIds ? JSON.parse(excludeIds) : [];
    const maxResults    = catalogLimit(limit,100);
    const query         = buildOrganicQuery(parsedExclude, category, search, businessId);

    const disabled=await visibility.inactiveValues();
    const raw      = await Product.find(visibility.and(query,visibility.productGuard(disabled))).limit(maxResults * 3).select(PUBLIC_PRODUCT_SELECT).populate("businessId", BIZ_SELECT).lean();
    const products = raw.map(mapBusiness);

    const userLat = lat ? parseFloat(lat) : null;
    const userLng = lng ? parseFloat(lng) : null;
    const hasUserLocation = userLat !== null && userLng !== null && !isNaN(userLat) && !isNaN(userLng);
    const maxUserRadiusKM = userRadius ? parseInt(userRadius) / 1000 : null;

    let followedIds = new Set();
    if (userId) {
      try {
        const u = await User.findById(userId).select("followingBusinesses").lean();
        if (u?.followingBusinesses?.length)
          followedIds = new Set(u.followingBusinesses.map(id => id.toString()));
      } catch { /* silencioso */ }
    }

    const filtered = products.filter(p => {
      if (p.business?.blocked || p.business?.suspended || !visibility.isVisible(p.business,disabled)) return false;
      const bizId = p.business?._id?.toString();
      if (bizId && followedIds.has(bizId)) return true;
      return estaEnRango({ p, userLat, userLng, hasUserLocation, maxUserRadiusKM });
    });

    filtered.sort((a, b) => {
      const aFoll = followedIds.has(a.business?._id?.toString()) ? 1 : 0;
      const bFoll = followedIds.has(b.business?._id?.toString()) ? 1 : 0;
      if (aFoll !== bFoll) return bFoll - aFoll;
      return (b.business?.rating ?? 0) - (a.business?.rating ?? 0);
    });

    res.json({ products: normalizeFlashOfferList(filtered).slice(0, maxResults) });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.getRandomProducts = async (req, res) => {
  try {
    const limit = catalogLimit(req.query.limit,20,MAX_ROTATING_LIMIT);
    const { lat, lng, userId, userRadius, excludeIds, category, search } = req.query;

    const parsedExclude = excludeIds ? JSON.parse(excludeIds) : [];
    const matchQuery    = buildOrganicQuery(parsedExclude, category, search);

    const disabled=await visibility.inactiveValues();
    const raw       = await Product.aggregate([{ $match: visibility.and(matchQuery,visibility.productGuard(disabled)) }, { $sample: { size: limit * 3 } }, { $project: PUBLIC_PRODUCT_PROJECT }]);
    const populated = await Product.populate(raw, { path: "businessId", select: BIZ_SELECT });
    const products  = populated.map(mapBusiness);

    const userLat = lat ? parseFloat(lat) : null;
    const userLng = lng ? parseFloat(lng) : null;
    const hasUserLocation = userLat !== null && userLng !== null && !isNaN(userLat) && !isNaN(userLng);
    const maxUserRadiusKM = userRadius ? parseInt(userRadius) / 1000 : null;

    let followedIds = new Set();
    if (userId) {
      try {
        const u = await User.findById(userId).select("followingBusinesses").lean();
        if (u?.followingBusinesses?.length)
          followedIds = new Set(u.followingBusinesses.map(id => id.toString()));
      } catch { /* silencioso */ }
    }

    const filtered = products.filter(p => {
      if (p.business?.blocked || p.business?.suspended || !visibility.isVisible(p.business,disabled)) return false;
      const bizId = p.business?._id?.toString();
      if (bizId && followedIds.has(bizId)) return true;
      return estaEnRango({ p, userLat, userLng, hasUserLocation, maxUserRadiusKM });
    });

    filtered.sort((a, b) => {
      const aFoll = followedIds.has(a.business?._id?.toString()) ? 1 : 0;
      const bFoll = followedIds.has(b.business?._id?.toString()) ? 1 : 0;
      if (aFoll !== bFoll) return bFoll - aFoll;
      return (b.business?.rating ?? 0) - (a.business?.rating ?? 0);
    });

    res.json({ products: normalizeFlashOfferList(filtered).slice(0, limit) });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.getFeaturedBusinesses = async (req, res) => {
  try {
    const now = new Date();
    const disabled=await visibility.inactiveValues();
    const featured = await Featured.find({ active: true, paid: true, endDate: { $gte: now } })
      .populate({
        path: "business",
        select: "categories suspended name city logo verified rating totalRatings followers description totalProducts location address blocked featuredPaid featuredUntil cuotaSuscriptor",
      })
      .lean();
    res.json(featured.filter(f => f.business && !f.business.blocked && !f.business.suspended && visibility.isVisible(f.business,disabled)));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

const publicStatsRead=sharedRead(async()=>{
  const [totalProducts,totalBusinesses]=await Promise.all([
    Product.countDocuments({paused:{$ne:true},blocked:{$ne:true}}),
    Business.countDocuments({blocked:{$ne:true}}),
  ]);
  return {totalProducts,totalBusinesses};
},{ttlMs:30000});
exports.getPublicStats = async (req, res) => {
  try {
    const stats=await publicStatsRead.get();
    publicMetadataHeaders(req,res);
    res.json(stats);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// ─────────────────────────────────────────────
// COMPARTIR PRODUCTO (Open Graph card + redirect)
// ─────────────────────────────────────────────
const FRONTEND_URL = process.env.FRONTEND_URL || "https://ofertas-lime-ten.vercel.app";
const BACKEND_URL  = process.env.BACKEND_URL  || "https://new-backend-lovat.vercel.app";

const BOT_UA_REGEX = /facebookexternalhit|Facebot|WhatsApp|Twitterbot|TelegramBot|Slackbot|LinkedInBot|Discordbot|Pinterest|vkShare|Google-InspectionTool|SkypeUriPreview|Applebot|redditbot|Snapchat|Instagram/i;

function escapeHtml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

// GET /p/:id
// GET /p/:id?ref=<affiliateCode>  ← cuando el link viene de un afiliado del
// Programa de Afiliados. El código de afiliado se propaga al redirect final
// (?ref=...) para que el frontend, al agregar el producto al carrito, sepa
// avisarle al backend qué afiliado generó la venta.
exports.getProductShareCard = async (req, res) => {
  const { id } = req.params;
  const ref = req.query.ref ? String(req.query.ref).trim() : "";

  try {
    if (!mongoose.Types.ObjectId.isValid(id)) {
      console.warn(`[getProductShareCard] id inválido recibido: "${id}"`);
      return res.redirect(302, FRONTEND_URL);
    }

    const disabled=await visibility.inactiveValues();
    const product = await Product.findOne(visibility.and({_id:id,paused:{$ne:true}},visibility.productGuard(disabled)))
      .populate("businessId", "name city logo verified categories blocked suspended")
      .lean();

    if (!product) {
      console.warn(`[getProductShareCard] producto no encontrado: ${id}`);
      return res.redirect(302, FRONTEND_URL);
    }
    if (product.blocked || product.businessId?.blocked || product.businessId?.suspended || !visibility.isVisible(product.businessId,disabled)) {
      console.warn(`[getProductShareCard] producto bloqueado: ${id}`);
      return res.redirect(302, FRONTEND_URL);
    }

    const business = product.businessId;
    const bizId = business?._id?.toString();

    if (!bizId) {
      console.warn(`[getProductShareCard] producto ${id} sin negocio asociado`);
    }

    const refQuery = ref ? `&ref=${encodeURIComponent(ref)}` : "";
    const targetUrl = bizId
      ? `${FRONTEND_URL}/negocio/${bizId}?p=${product._id}${refQuery}`
      : FRONTEND_URL;

    const userAgent = req.headers["user-agent"] || "";
    const isBot = BOT_UA_REGEX.test(userAgent);

    if (!isBot) {
      return res.redirect(302, targetUrl);
    }

    // Precio efectivo para la preview: si hay oferta flash vigente, mostramos
    // ese precio; si no, el normal con descuento normal (si tiene).
    const flash = product.flashOffer;
    const flashVigente = flash?.active && flash?.endAt && new Date(flash.endAt) > new Date();
    const discountForShare = flashVigente ? flash.discount : (product.discount || 0);
    const effectivePrice = discountForShare > 0
      ? product.price * (1 - discountForShare / 100)
      : product.price;

    const priceText = `$${Number(effectivePrice).toLocaleString("es-AR")}`;
    const title = flashVigente
      ? `⚡ Oferta flash: ${product.name} · ${priceText}`
      : `${product.name} · ${priceText}`;
    const description = product.description
      ? product.description.slice(0, 160)
      : `Descubrí "${product.name}" en ${business?.name || "Rosario Market"}${business?.city ? ` · ${business.city}` : ""}. ¡Aprovechá esta oferta!`;
    const image = product.image || "https://via.placeholder.com/600x400?text=Producto";
    const shareUrl = `${BACKEND_URL}/p/${product._id}${ref ? `?ref=${encodeURIComponent(ref)}` : ""}`;

    const html = `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>

<meta property="og:type" content="product" />
<meta property="og:title" content="${escapeHtml(title)}" />
<meta property="og:description" content="${escapeHtml(description)}" />
<meta property="og:image" content="${escapeHtml(image)}" />
<meta property="og:image:secure_url" content="${escapeHtml(image)}" />
<meta property="og:image:width" content="600" />
<meta property="og:image:height" content="400" />
<meta property="og:url" content="${escapeHtml(shareUrl)}" />
<meta property="og:site_name" content="Rosario Market" />
<meta property="product:price:amount" content="${effectivePrice}" />
<meta property="product:price:currency" content="ARS" />

<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="${escapeHtml(title)}" />
<meta name="twitter:description" content="${escapeHtml(description)}" />
<meta name="twitter:image" content="${escapeHtml(image)}" />

<link rel="canonical" href="${escapeHtml(targetUrl)}" />
<meta http-equiv="refresh" content="0; url=${escapeHtml(targetUrl)}" />
<script>window.location.replace(${JSON.stringify(targetUrl)});</script>
<style>
  *{box-sizing:border-box}
  body{font-family:system-ui,-apple-system,sans-serif;background:#0f0f10;color:#fff;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;text-align:center;padding:1.5rem}
  .card{max-width:320px}
  img{width:100%;max-width:240px;aspect-ratio:3/2;object-fit:cover;border-radius:14px;margin-bottom:1.25rem;box-shadow:0 8px 30px rgba(0,0,0,.5)}
  .name{font-size:1.05rem;font-weight:700;margin:0 0 0.35rem}
  .price{color:#f97316;font-weight:800;font-size:1.2rem;margin:0 0 1rem}
  .spinner{width:20px;height:20px;border:2.5px solid rgba(255,255,255,.25);border-top-color:#f97316;border-radius:50%;margin:0 auto 1rem;animation:spin .7s linear infinite}
  @keyframes spin{to{transform:rotate(360deg)}}
  a.fallback{color:#f97316;text-decoration:none;font-weight:600;font-size:0.85rem}
</style>
</head>
<body>
  <div class="card">
    <img src="${escapeHtml(image)}" alt="${escapeHtml(product.name)}" />
    <p class="name">${escapeHtml(product.name)}</p>
    <p class="price">${escapeHtml(priceText)}</p>
    <div class="spinner"></div>
    <a class="fallback" href="${escapeHtml(targetUrl)}">Si no sos redirigido, hacé clic acá</a>
  </div>
</body>
</html>`;

    res.set("Content-Type", "text/html; charset=utf-8");
    res.status(200).send(html);
  } catch (err) {
    console.error(`[getProductShareCard] error con id="${id}":`, err.message);
    res.redirect(302, FRONTEND_URL);
  }
};


