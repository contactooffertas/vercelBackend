const { MARKET_CATEGORIES, normalizeCategory, categoryQueryValues } = require("../utils/categories");
const Business = require("../models/businessModel");
const User = require("../models/userModel");
const Product = require("../models/productoModel");
const Category = require("../models/categoryModel");
const { resolveIntent } = require("../utils/searchService");
const cloudinary = require("../config/cloudinary");
const fs = require("fs");
const { findForbiddenInObject } = require("../utils/contentPolicy");

const VALID_CATEGORIES = MARKET_CATEGORIES;
const SUPERMARKET_CATEGORY = "supermercado";

const GOOGLE_KEY = process.env.GOOGLE_MAPS_API_KEY;


console.log("✅ [businessController] Módulo cargado correctamente");
console.log("🔑 [businessController] GOOGLE_KEY presente:", !!GOOGLE_KEY);

/* ── HELPERS GOOGLE ──────────────────────────────────────────────────────────*/
async function googleAutocomplete(input, userLat, userLng) {
  try {
    const params = new URLSearchParams({
      input,
      key:        GOOGLE_KEY,
      language:   "es",
      components: "country:ar",
    });
    if (userLat && userLng) {
      params.append("location", `${userLat},${userLng}`);
      params.append("radius", "50000");
    }
    const url = `https://maps.googleapis.com/maps/api/place/autocomplete/json?${params}`;
    const res = await fetch(url);
    if (!res.ok) return [];
    const data = await res.json();
    if (data.status !== "OK" && data.status !== "ZERO_RESULTS") {
      console.error("Google Autocomplete error:", data.status, data.error_message);
      return [];
    }
    return (data.predictions || []).map((p) => ({
      label:       p.description,
      placeId:     p.place_id,
      description: p.description,
    }));
  } catch (e) {
    console.error("googleAutocomplete error:", e);
    return [];
  }
}

async function googlePlaceDetails(placeId) {
  try {
    const params = new URLSearchParams({
      place_id: placeId,
      key:      GOOGLE_KEY,
      language: "es",
      fields:   "formatted_address,geometry,name",
    });
    const url = `https://maps.googleapis.com/maps/api/place/details/json?${params}`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json();
    if (data.status !== "OK") {
      console.error("Google Place Details error:", data.status);
      return null;
    }
    const result = data.result;
    return {
      label:   result.formatted_address,
      lat:     result.geometry.location.lat,
      lng:     result.geometry.location.lng,
      address: result.formatted_address,
    };
  } catch (e) {
    console.error("googlePlaceDetails error:", e);
    return null;
  }
}

async function googleGeocode(address) {
  try {
    const params = new URLSearchParams({
      address:    address + ", Argentina",
      key:        GOOGLE_KEY,
      language:   "es",
      components: "country:AR",
    });
    const url = `https://maps.googleapis.com/maps/api/geocode/json?${params}`;
    const res = await fetch(url);
    if (!res.ok) return [];
    const data = await res.json();
    if (data.status !== "OK" && data.status !== "ZERO_RESULTS") {
      console.error("Google Geocoding error:", data.status, data.error_message);
      return [];
    }
    return (data.results || []).slice(0, 5).map((r) => ({
      label:   r.formatted_address,
      lat:     r.geometry.location.lat,
      lng:     r.geometry.location.lng,
      address: r.formatted_address,
    }));
  } catch (e) {
    console.error("googleGeocode error:", e);
    return [];
  }
}

/* ── GEOCODIFICACIÓN PREDICTIVA ──────────────────────────────────────────────*/
exports.geocodePredictive = async (req, res) => {
  console.log("📍 [geocodePredictive] Hit →", req.query);
  try {
    if (!GOOGLE_KEY) {
      console.error("❌ [geocodePredictive] GOOGLE_MAPS_API_KEY no configurada");
      return res.status(500).json({ error: "Geocoding no configurado." });
    }
    const { q, placeId, lat, lng } = req.query;
    if (placeId) {
      const details = await googlePlaceDetails(placeId);
      if (!details) return res.json([]);
      return res.json([details]);
    }
    if (!q || q.trim().length < 2) return res.json([]);
    const userLat = lat ? parseFloat(lat) : null;
    const userLng = lng ? parseFloat(lng) : null;
    const suggestions = await googleAutocomplete(q.trim(), userLat, userLng);
    if (suggestions.length > 0) return res.json(suggestions.slice(0, 6));
    const geocoded = await googleGeocode(q.trim());
    return res.json(geocoded.slice(0, 5));
  } catch (error) {
    console.error("❌ [geocodePredictive] Error:", error);
    res.json([]);
  }
};

/* ── UPSERT ──────────────────────────────────────────────────────────────────*/
exports.upsertBusiness = async (req, res) => {
  console.log("💾 [upsertBusiness] Hit → user:", req.user?.id, "| body:", req.body);
  try {
    // La identidad se comprueba antes de cargar imágenes o persistir cambios.
    const official = await isAdminCommerceId(req.user.id);
    let businessName;
    try { businessName = resolveBusinessName(req.body.name, official); }
    catch(error) {
      if (req.file?.path) fs.unlink(req.file.path,()=>{});
      return res.status(error.status || 400).json({message:error.message});
    }
    const current=await Business.findOne({owner:req.user.id}).sort({_id:1}).select("_id name identityOfficial owner +adminRemovalAt").lean();
    if(current?.adminRemovalAt) { if(req.file?.path)fs.unlink(req.file.path,()=>{}); return res.status(409).json({message:"El negocio está en proceso de baja."}); }
    const {claimName}=require("../utils/publicIdentity");
    const identityNameKey=await claimName({kind:"business",owner:req.user.id,current,name:businessName});
    let logoUrl, logoPublicId;
    if (official) {
      // Marca institucional fija: no subir ni destruir imágenes de Cloudinary.
      if (req.file?.path) fs.unlink(req.file.path,()=>{});
      logoUrl = OFFICIAL_LOGO;
    } else if (req.file) {
      const existing = await Business.findOne({ owner: req.user.id });
      if (existing?.logoPublicId) await cloudinary.uploader.destroy(existing.logoPublicId);
      const result = await cloudinary.uploader.upload(req.file.path, {
        folder: "businesses/logos",
        transformation: [{ width: 1200, height: 1200, crop: "limit", quality: "auto:good" }],
      });
      logoUrl      = result.secure_url;
      logoPublicId = result.public_id;
      fs.unlinkSync(req.file.path);
    }

    let categories = [];
    if (req.body.categories) {
      try { categories = JSON.parse(req.body.categories); }
      catch { categories = Array.isArray(req.body.categories) ? req.body.categories : [req.body.categories]; }
      await require("../utils/searchService").ensureCategories();
      const activeCategoryDocs = await Category.find({ active: true }).select("slug").lean();
      const validCategorySlugs = new Set([
        ...activeCategoryDocs.map((item) => item.slug),
        SUPERMARKET_CATEGORY,
      ]);
      categories = categories
        .map(normalizeCategory)
        .filter((value) => value !== "hospedaje" && validCategorySlugs.has(value))
        .filter((value, i, arr) => arr.indexOf(value) === i)
        .slice(0, 2);
      if (categories.includes(SUPERMARKET_CATEGORY)) categories = [SUPERMARKET_CATEGORY];
    }

    const phone = (req.body.phone || "").trim();
    if (!phone) {
      console.warn("⚠️ [upsertBusiness] Falta phone");
      return res.status(400).json({ message: "El número de celular es obligatorio." });
    }

    const lat     = parseFloat(req.body.lat);
    const lng     = parseFloat(req.body.lng);
    const address = (req.body.address || "").trim();

    if (!official && (!req.body.lat || !req.body.lng || isNaN(lat) || isNaN(lng))) {
      console.warn("⚠️ [upsertBusiness] Falta ubicación");
      return res.status(400).json({ message: "La ubicación del negocio es obligatoria." });
    }

    const location   = { type: "Point", coordinates: [lng, lat] };
    const updateData = {
      name: businessName, identityNameKey, description: req.body.description,
      city: req.body.city, phone, address, location, categories,
      ...(official ? OFFICIAL_VIRTUAL : {virtualStore:false}),
      owner: req.user.id,
      ...(official ? {logo:OFFICIAL_LOGO} : logoUrl ? {logo:logoUrl,logoPublicId} : {}),
    };

    // Existing certified listings cannot be renamed, including concurrent
    // requests that began before an admin approved their identity.
    const filter=current ? {_id:current._id,owner:req.user.id,name:current.name,adminRemovalAt:null,...(current.name!==businessName?{identityOfficial:{$ne:true}}:{})}
      : {_id:req.user.id,owner:req.user.id,identityOfficial:{$ne:true}};
    const business = await Business.findOneAndUpdate(filter, updateData, { new:true, upsert:!current, runValidators:true });
    if(!business)return res.status(409).json({message:"El negocio cambió durante la edición. Volvé a cargarlo."});
    console.log("✅ [upsertBusiness] Guardado → id:", business._id);

    if (official) {
      await User.findByIdAndUpdate(req.user.id, { businessId: business._id });
      await Product.updateMany({businessId:business._id},{$set:{location:null,deliveryRadius:0}});
    } else {
      await User.findByIdAndUpdate(req.user.id, { lat, lng, locationEnabled: true, businessId: business._id });
      await User.updateOne({_id:req.user.id,role:"user"},{$set:{role:"seller"}});
      await syncProductsLocation(business._id, lng, lat);
    }

    res.json(business);
  } catch (error) {
    console.error("❌ [upsertBusiness] Error:", error);
    if(req.file?.path)fs.unlink(req.file.path,()=>{});
    res.status(error.status||(error.code===11000?409:500)).json({ message:error.code===11000?"El negocio cambió durante la edición. Volvé a cargarlo.":error.message });
  }
};

async function syncProductsLocation(businessId, lng, lat) {
  try {
    await Product.updateMany(
      { businessId },
      { $set: { location: { type: "Point", coordinates: [lng, lat] } } }
    );
  } catch (err) {
    console.error("❌ [syncProductsLocation] Error:", err);
  }
}

/* ── GET MY BUSINESS ─────────────────────────────────────────────────────── */
exports.getMyBusiness = async (req, res) => {
  console.log("🏪 [getMyBusiness] Hit → user:", req.user?.id);
  try {
    const business = await Business.findOne({ owner: req.user.id });
    if (!business) {
      console.log("ℹ️ [getMyBusiness] No existe negocio para user:", req.user?.id);
      return res.status(404).json({ message: "No existe negocio" });
    }
    console.log("✅ [getMyBusiness] Encontrado → id:", business._id, "| name:", business.name);
    res.json(business);
  } catch (error) {
    console.error("❌ [getMyBusiness] Error:", error);
    res.status(500).json({ message: error.message });
  }
};

/* ── GET BY ID (público) ─────────────────────────────────────────────────── */
exports.getBusinessById = async (req, res) => {
  console.log("🔍 [getBusinessById] Hit → id:", req.params.id);
  try {
    const business = await Business.findById(req.params.id);
    const disabled=await require("../utils/categoryVisibility").inactiveValues();
    if (!business || !require("../utils/categoryVisibility").isVisible(business,disabled)) {
      console.log("ℹ️ [getBusinessById] No encontrado para id:", req.params.id);
      return res.status(404).json({ message: "Negocio no encontrado" });
    }
    console.log("✅ [getBusinessById] Encontrado →", business.name);
    res.set("Cache-Control","no-store");
    res.json(require("../utils/categoryVisibility").cleanBusiness(business.toObject(),disabled));
  } catch (error) {
    if (error.name === "CastError") return res.status(400).json({ message: "ID inválido" });
    console.error("❌ [getBusinessById] Error:", error);
    res.status(500).json({ message: error.message });
  }
};

/* ── FOLLOW ──────────────────────────────────────────────────────────────── */
exports.followBusiness = async (req, res) => {
  console.log("➕ [followBusiness] user:", req.user?.id, "→ biz:", req.params.id);
  try {
    const { id } = req.params;
    const userId = req.user.id;
    await Business.findByIdAndUpdate(id, { $addToSet: { followers: userId } });
    await User.findByIdAndUpdate(userId, { $addToSet: { followingBusinesses: id } });
    const business = await Business.findById(id).select("followers");
    res.json({ followersCount: business.followers.length });
  } catch (error) {
    console.error("❌ [followBusiness] Error:", error);
    res.status(500).json({ message: error.message });
  }
};

/* ── UNFOLLOW ────────────────────────────────────────────────────────────── */
exports.unfollowBusiness = async (req, res) => {
  console.log("➖ [unfollowBusiness] user:", req.user?.id, "→ biz:", req.params.id);
  try {
    const { id } = req.params;
    const userId = req.user.id;
    await Business.findByIdAndUpdate(id, { $pull: { followers: userId } });
    await User.findByIdAndUpdate(userId, { $pull: { followingBusinesses: id } });
    const business = await Business.findById(id).select("followers");
    res.json({ followersCount: business.followers.length });
  } catch (error) {
    console.error("❌ [unfollowBusiness] Error:", error);
    res.status(500).json({ message: error.message });
  }
};

/* ── FAVORITE ────────────────────────────────────────────────────────────── */
exports.favoriteBusiness = async (req, res) => {
  console.log("❤️ [favoriteBusiness] user:", req.user?.id, "→ biz:", req.params.id);
  try {
    await User.findByIdAndUpdate(req.user.id, { $addToSet: { favoriteBusinesses: req.params.id } });
    res.json({ saved: true });
  } catch (error) {
    console.error("❌ [favoriteBusiness] Error:", error);
    res.status(500).json({ message: error.message });
  }
};

/* ── UNFAVORITE ──────────────────────────────────────────────────────────── */
exports.unfavoriteBusiness = async (req, res) => {
  console.log("💔 [unfavoriteBusiness] user:", req.user?.id, "→ biz:", req.params.id);
  try {
    await User.findByIdAndUpdate(req.user.id, { $pull: { favoriteBusinesses: req.params.id } });
    res.json({ saved: false });
  } catch (error) {
    console.error("❌ [unfavoriteBusiness] Error:", error);
    res.status(500).json({ message: error.message });
  }
};

/* ── RATE ────────────────────────────────────────────────────────────────── */
exports.rateBusiness = async (req, res) => {
  console.log("⭐ [rateBusiness] user:", req.user?.id, "→ biz:", req.params.id, "| rating:", req.body.rating);
  try {
    const { rating } = req.body;
    if (!rating || rating < 1 || rating > 5)
      return res.status(400).json({ message: "Rating debe ser entre 1 y 5" });

    const userId     = req.user.id;
    const businessId = req.params.id;
    const user       = await User.findById(userId);
    const prevRating = user.ratedBusinesses.find((r) => r.businessId.toString() === businessId);
    const business   = await Business.findById(businessId);
    if (!business) return res.status(404).json({ message: "Negocio no encontrado" });

    if (prevRating) {
      const newSum = business.ratingSum - prevRating.rating + rating;
      const newAvg = newSum / business.totalRatings;
      await Business.findByIdAndUpdate(businessId, { ratingSum: newSum, rating: Math.round(newAvg * 10) / 10 });
      await User.updateOne(
        { _id: userId, "ratedBusinesses.businessId": businessId },
        { $set: { "ratedBusinesses.$.rating": rating } }
      );
    } else {
      const newTotal = business.totalRatings + 1;
      const newSum   = (business.ratingSum || 0) + rating;
      const newAvg   = newSum / newTotal;
      await Business.findByIdAndUpdate(businessId, { totalRatings: newTotal, ratingSum: newSum, rating: Math.round(newAvg * 10) / 10 });
      await User.findByIdAndUpdate(userId, { $push: { ratedBusinesses: { businessId, rating } } });
    }

    const updated = await Business.findById(businessId).select("rating totalRatings");
    res.json({ rating: updated.rating, totalRatings: updated.totalRatings });
  } catch (error) {
    console.error("❌ [rateBusiness] Error:", error);
    res.status(500).json({ message: error.message });
  }
};

/* ── SOCIAL STATUS ───────────────────────────────────────────────────────── */
exports.getBusinessSocialStatus = async (req, res) => {
  console.log("📊 [getBusinessSocialStatus] user:", req.user?.id, "→ biz:", req.params.id);
  try {
    const userId     = req.user.id;
    const businessId = req.params.id;
    const user       = await User.findById(userId).select("followingBusinesses favoriteBusinesses ratedBusinesses");
    const business   = await Business.findById(businessId).select("followers rating totalRatings");
    if (!user || !business) return res.status(404).json({ message: "No encontrado" });
    const ratedEntry = user.ratedBusinesses?.find((r) => r.businessId.toString() === businessId);
    res.json({
      following:      user.followingBusinesses.map((id) => id.toString()).includes(businessId),
      saved:          user.favoriteBusinesses.map((id) => id.toString()).includes(businessId),
      myRating:       ratedEntry?.rating || 0,
      followersCount: business.followers.length,
      rating:         business.rating,
      totalRatings:   business.totalRatings,
    });
  } catch (error) {
    console.error("❌ [getBusinessSocialStatus] Error:", error);
    res.status(500).json({ message: error.message });
  }
};

/* ── NEGOCIOS CERCANOS 
                                                exports.getNearbyBusinesses = async (req, res) => {
  try {
    await require("../config/db")();
    const lat    = parseFloat(req.query.lat);
    const lng    = parseFloat(req.query.lng);
    const radius = parseInt(req.query.radius) || 3000;
    if (isNaN(lat) || isNaN(lng)) {
      return res.status(400).json({ message: "Se requieren lat y lng válidos" });
    }
    const businesses = await Business.aggregate([
      {
        $geoNear: {
          near:          { type: "Point", coordinates: [lng, lat] },
          distanceField: "distanceMeters",
          maxDistance:   radius,
          spherical:     true,
          query:         { blocked: { $ne: true } },
        },
      },
      { $limit: 20 },
      {
        $project: {
          name: 1, description: 1, city: 1, logo: 1, rating: 1,
          totalRatings: 1, verified: 1, categories: 1, address: 1,
          phone: 1, followers: 1, distanceMeters: 1,
        },
      },
    ]);
    const result = businesses.map((b) => ({
      ...b,
      distanceLabel: b.distanceMeters < 1000
        ? `${Math.round(b.distanceMeters)} m`
        : `${(b.distanceMeters / 1000).toFixed(1)} km`,
    }));
    res.json(result);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};
───────────────────────────────────────────────────── */











/* ── NEGOCIOS CERCANOS ───────────────────────────────────────────────────── */
exports.getNearbyBusinesses = async (req, res) => {
  try {
    await require("../config/db")();

    const lat = parseFloat(req.query.lat);
    const lng = parseFloat(req.query.lng);
    const radius = parseInt(req.query.radius) || 3000;
    const category = String(req.query.category || "").trim();
    const search = String(req.query.search || "").trim();

    if (isNaN(lat) || isNaN(lng)) {
      return res.status(400).json({ message: "Se requieren lat y lng válidos" });
    }

    let relatedCategories = category ? categoryQueryValues(category) : [];
    let relatedBusinessIds = [];

    if (search) {
      const intent = await resolveIntent(search);
      relatedCategories = [...new Set([...relatedCategories, ...intent.categories.flatMap(categoryQueryValues)])];

      const escapedTerms = intent.terms
        .map((term) => term.replace(/[.*+?^$()|[\]\\]/g, "\\$&"))
        .filter(Boolean);

      if (escapedTerms.length) {
        const termRegex = new RegExp(escapedTerms.join("|"), "i");
        const products = await Product.find({
          paused: { $ne: true },
          blocked: { $ne: true },
          $or: [
            { name: termRegex },
            { description: termRegex },
            ...(relatedCategories.length ? [{ category: { $in: relatedCategories } }] : []),
          ],
        }).select("businessId").limit(200).lean();

        relatedBusinessIds = [...new Set(products.map((product) => product.businessId?.toString()).filter(Boolean))];
      }
    }

    const visibility=require("../utils/categoryVisibility");
    const disabled=await visibility.inactiveValues();
    if(category&&categoryQueryValues(category).some(c=>disabled.includes(c)))return res.json([]);
    const geoQuery = { blocked: { $ne: true },suspended:{$ne:true},virtualStore:{$ne:true} };

    if (relatedCategories.length || relatedBusinessIds.length) {
      geoQuery.$or = [];
      if (relatedCategories.length) geoQuery.$or.push({ categories: { $in: relatedCategories } });
      if (relatedBusinessIds.length) {
        const mongoose = require("mongoose");
        geoQuery.$or.push({
          _id: {
            $in: relatedBusinessIds
              .filter((id) => mongoose.Types.ObjectId.isValid(id))
              .map((id) => new mongoose.Types.ObjectId(id)),
          },
        });
      }
    }

    const businesses = await Business.aggregate([
      {
        $geoNear: {
          near: { type: "Point", coordinates: [lng, lat] },
          distanceField: "distanceMeters",
          maxDistance: radius,
          spherical: true,
          query: visibility.and(geoQuery,visibility.businessGuard(disabled)),
        },
      },
      { $limit: 60 },
      {
        $project: {
          name: 1,
          description: 1,
          city: 1,
          logo: 1,
          rating: 1,
          totalRatings: 1,
          verified: 1,
          categories: 1,
          address: 1,
          phone: 1,
          followers: 1,
          distanceMeters: 1,
          location: 1,
        },
      },
    ]);

    const result = businesses.map((business) => ({
      ...visibility.cleanBusiness(business,disabled),
      distanceLabel: business.distanceMeters < 1000
        ? Math.round(business.distanceMeters) + " m"
        : (business.distanceMeters / 1000).toFixed(1) + " km",
    }));

    res.json(result);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

/* ── HELPERS NOTIFICACIONES ─────────────────────────────────────────────── */
function getIO(req) { return req.app.get('io'); }

async function createDBNotification(userId, title, message, type = 'general', meta = {}) {
  try {
    const Notification = require('../models/notificationModel');
    await Notification.create({ userId, type, title, message, meta, read: false });
  } catch (e) {
    console.error("❌ [createDBNotification] Error:", e.message);
  }
}

/* ── APPEAL DEL NEGOCIO (vendedor) ──────────────────────────────────────── */
exports.submitBusinessAppeal = async (req, res) => {
  console.log("📢 [submitBusinessAppeal] Hit → biz:", req.params.id, "| user:", req.user?.id);
  try {
    const { id }         = req.params;
    const { appealNote } = req.body;
    const userId         = req.user.id;

    if (!appealNote?.trim()) {
      return res.status(400).json({ message: 'El mensaje de apelación es obligatorio' });
    }

    const biz = await Business.findById(id).populate('owner', '_id');
    if (!biz) return res.status(404).json({ message: 'Negocio no encontrado' });

    const ownerId = biz.owner?._id?.toString() || biz.owner?.toString();
    if (ownerId !== userId) {
      return res.status(403).json({ message: 'Solo el dueño puede apelar el bloqueo' });
    }
    if (!biz.blocked) {
      return res.status(400).json({ message: 'El negocio no está bloqueado' });
    }
    if (biz.appealStatus === 'pending') {
      return res.status(400).json({ message: 'Ya existe una apelación pendiente' });
    }

    biz.appealStatus      = 'pending';
    biz.appealNote        = appealNote.trim();
    biz.appealSubmittedAt = new Date();
    await biz.save();

    const io = getIO(req);
    if (io) {
      io.to('admins').emit('business_appeal_submitted', {
        businessId: biz._id, businessName: biz.name,
        message: `El negocio "${biz.name}" envió una apelación.`,
        appealNote: appealNote.trim(),
      });
    }

    console.log("✅ [submitBusinessAppeal] Apelación guardada → biz:", biz._id);
    res.json({ message: 'Apelación enviada correctamente', appealStatus: biz.appealStatus, appealNote: biz.appealNote });
  } catch (err) {
    console.error('❌ [submitBusinessAppeal] Error:', err);
    res.status(500).json({ message: 'Error al enviar la apelación' });
  }
};

/* ── ADMIN: LISTAR APELACIONES ───────────────────────────────────────────── */
exports.getBusinessAppeals = async (req, res) => {
  console.log("📋 [getBusinessAppeals] Hit");
  try {
    const businesses = await Business.find({ appealStatus: 'pending' })
      .populate('owner', 'name email')
      .sort({ appealSubmittedAt: 1 })
      .lean();
    console.log("✅ [getBusinessAppeals] Pendientes:", businesses.length);
    res.json({ businesses });
  } catch (err) {
    console.error('❌ [getBusinessAppeals] Error:', err);
    res.status(500).json({ message: 'Error al obtener apelaciones' });
  }
};

/* ── ADMIN: RESOLVER APELACIÓN ───────────────────────────────────────────── */
exports.resolveBusinessAppeal = async (req, res) => {
  console.log("⚖️ [resolveBusinessAppeal] Hit → biz:", req.params.id, "| action:", req.body.action);
  try {
    const { id }                     = req.params;
    const { action, adminNote = '' } = req.body;

    if (!['approve', 'reject'].includes(action)) {
      return res.status(400).json({ message: 'Acción inválida. Usá "approve" o "reject"' });
    }

    const biz = await Business.findById(id).populate('owner', '_id name email');
    if (!biz) return res.status(404).json({ message: 'Negocio no encontrado' });
    if (biz.appealStatus !== 'pending') {
      return res.status(400).json({ message: 'Este negocio no tiene una apelación pendiente' });
    }

    const ownerId = biz.owner?._id;
    const io      = getIO(req);

    if (action === 'approve') {
      biz.blocked          = false;
      biz.blockedReason    = undefined;
      biz.appealStatus     = 'reviewed';
      biz.appealResolvedAt = new Date();
      biz.appealAdminNote  = adminNote.trim() || undefined;
      await biz.save();

      if (io && ownerId) {
        const payload = { businessId: biz._id, businessName: biz.name, message: `✅ Tu negocio "${biz.name}" fue desbloqueado.`, adminNote: adminNote.trim() || null };
        io.to(`user_${ownerId.toString()}`).emit('business_appeal_approved', payload);
        io.to(`user:${ownerId.toString()}`).emit('business_appeal_approved', payload);
      }
      if (ownerId) {
        await createDBNotification(ownerId, '✅ Negocio desbloqueado', `Tu apelación para "${biz.name}" fue aprobada.`, 'business_unblocked', { businessId: biz._id, adminNote: adminNote.trim() });
      }
      console.log("✅ [resolveBusinessAppeal] Aprobada → biz:", biz._id);
      return res.json({ message: `Negocio "${biz.name}" desbloqueado`, business: { _id: biz._id, blocked: biz.blocked, appealStatus: biz.appealStatus } });
    }

    // reject
    biz.appealStatus     = 'rejected';
    biz.appealResolvedAt = new Date();
    biz.appealAdminNote  = adminNote.trim() || undefined;
    await biz.save();

    if (io && ownerId) {
      const payload = { businessId: biz._id, businessName: biz.name, message: `❌ Tu apelación para "${biz.name}" fue rechazada.`, adminNote: adminNote.trim() || null };
      io.to(`user_${ownerId.toString()}`).emit('business_appeal_rejected', payload);
      io.to(`user:${ownerId.toString()}`).emit('business_appeal_rejected', payload);
    }
    if (ownerId) {
      await createDBNotification(ownerId, '❌ Apelación rechazada', `Tu apelación para "${biz.name}" fue rechazada. ${adminNote ? 'Nota: ' + adminNote : ''}`, 'business_appeal_rejected', { businessId: biz._id, adminNote: adminNote.trim() });
    }
    console.log("✅ [resolveBusinessAppeal] Rechazada → biz:", biz._id);
    res.json({ message: `Apelación rechazada para "${biz.name}"`, business: { _id: biz._id, blocked: biz.blocked, appealStatus: biz.appealStatus } });
  } catch (err) {
    console.error('❌ [resolveBusinessAppeal] Error:', err);
    res.status(500).json({ message: 'Error al resolver la apelación' });
  }
};


const { isSafeHttpsUrl, paymentMode } = require("../utils/externalPayment");
const { isAdminCommerceId, OFFICIAL_NAME, OFFICIAL_LOGO, OFFICIAL_BRANDING, OFFICIAL_VIRTUAL, resolveBusinessName, getOfficialBusiness } = require("../utils/adminCommerce");

exports.getAdminCommerceCapability = async (req,res) => {
  try {
    const enabled = await isAdminCommerceId(req.user.id);
    const business = enabled ? await Business.findOne({owner:req.user.id}).sort({_id:1}).select("_id").lean() : null;
    if (business) await getOfficialBusiness();
    res.set("Cache-Control","no-store").json({enabled,businessId:business ? String(business._id) : null,officialName:enabled?OFFICIAL_NAME:null});
  } catch { res.status(503).json({message:"No se pudo comprobar la cuenta."}); }
};
exports.getAdminContactBusiness = async (_req,res) => {
  try {
    const business = await getOfficialBusiness();
    res.set("Cache-Control","no-store").json({businessId:business ? String(business._id) : null,officialName:OFFICIAL_NAME});
  } catch { res.status(503).json({message:"No se pudo comprobar el comercio."}); }
};

function mercadoPagoConfigured() {
  return Boolean(process.env.MP_CLIENT_ID && process.env.MP_CLIENT_SECRET && process.env.MP_REDIRECT_URI);
}

exports.getMyPaymentSettings = async (req, res) => {
  try {
    const business = await Business.findOne({ owner: req.user.id }).select("paymentMethods name mercadoPagoConnection.connectedAt").lean();
    if (!business) return res.status(404).json({ message: "No existe negocio" });
    res.json({
      businessId: business._id,
      businessName: business.name,
      paymentMethods: business.paymentMethods || {
        bna: { enabled: false, paymentLink: "" },
        santafe: { enabled: false, paymentLink: "" },
        mercadopago: { enabled: false, paymentLink: "" },
      },
      mercadoPago: {
        available: mercadoPagoConfigured(),
        connected: Boolean(business.mercadoPagoConnection?.connectedAt),
        connectedAt: business.mercadoPagoConnection?.connectedAt || null,
      },
    });
  } catch (error) {
    res.status(500).json({ message: "Error obteniendo métodos de cobro" });
  }
};

exports.updateMyPaymentSettings = async (req, res) => {
  try {
    const business = await Business.findOne({ owner: req.user.id });
    if (!business) return res.status(404).json({ message: "No existe negocio" });

    const incoming = req.body?.paymentMethods || {};
    const next = {
      bna: {
        enabled: Boolean(incoming.bna?.enabled),
        paymentLink: String(incoming.bna?.paymentLink || "").trim(),
      },
      santafe: {
        enabled: Boolean(incoming.santafe?.enabled),
        paymentLink: String(incoming.santafe?.paymentLink || "").trim(),
      },
      mercadopago: {
        enabled: Boolean(incoming.mercadopago?.enabled),
        paymentLink: String(incoming.mercadopago?.paymentLink || "").trim(),
      },
    };

    for (const [provider, config] of Object.entries(next)) {
      if ((config.paymentLink && !isSafeHttpsUrl(config.paymentLink)) || (config.enabled && !paymentMode(config, provider === "mercadopago" && Boolean(business.mercadoPagoConnection?.connectedAt)))) {
        return res.status(400).json({
          message: `Ingresá un link HTTPS válido para ${provider === "bna" ? "BNA +Pagos Nación" : provider === "santafe" ? "Banco Santa Fe / PlusPagos" : "Mercado Pago"}.`,
        });
      }
    }

    business.paymentMethods = next;
    await business.save();

    res.json({
      message: "Métodos de cobro actualizados",
      paymentMethods: business.paymentMethods,
    });
  } catch (error) {
    res.status(500).json({ message: "Error actualizando métodos de cobro" });
  }
};

exports.getPublicPaymentMethods = async (req, res) => {
  try {
    const business = await Business.findById(req.params.id).select("paymentMethods mercadoPagoConnection.connectedAt name blocked").lean();
    if (!business || business.blocked) return res.status(404).json({ message: "Negocio no encontrado" });

    const methods = business.paymentMethods || {};
    res.json({
      businessId: business._id,
      businessName: business.name,
      methods: {
        bna: {
          enabled: Boolean(paymentMode(methods.bna, false)),
          paymentLink: methods.bna?.enabled && isSafeHttpsUrl(methods.bna?.paymentLink) ? methods.bna.paymentLink : "",
        },
        santafe: {
          enabled: Boolean(paymentMode(methods.santafe, false)),
          paymentLink: methods.santafe?.enabled && isSafeHttpsUrl(methods.santafe?.paymentLink) ? methods.santafe.paymentLink : "",
        },
        mercadopago: {
          enabled: Boolean(paymentMode(methods.mercadopago, Boolean(business.mercadoPagoConnection?.connectedAt))),
          automatic: paymentMode(methods.mercadopago, Boolean(business.mercadoPagoConnection?.connectedAt)) === "automatic",
          paymentLink: methods.mercadopago?.enabled && isSafeHttpsUrl(methods.mercadopago?.paymentLink) ? methods.mercadopago.paymentLink : "",
        },
      },
    });
  } catch (error) {
    res.status(500).json({ message: "Error obteniendo métodos de cobro" });
  }
};

exports.startMercadoPagoConnection = async (req, res) => {
  try {
    if (!mercadoPagoConfigured()) {
      return res.status(503).json({ message: "Rosario Market todavía no activó las credenciales de Mercado Pago." });
    }
    const Business = require("../models/businessModel");
    const jwt = require("jsonwebtoken");
    const business = await Business.findOne({ owner: req.user.id }).select("_id").lean();
    if (!business) return res.status(404).json({ message: "Primero creá tu negocio." });
    const state = jwt.sign({ businessId: business._id.toString(), purpose: "mp-connect" }, process.env.JWT_SECRET, { expiresIn: "10m" });
    const params = new URLSearchParams({
      client_id: process.env.MP_CLIENT_ID,
      response_type: "code",
      platform_id: "mp",
      state,
      redirect_uri: process.env.MP_REDIRECT_URI,
    });
    res.json({ authorizationUrl: `https://auth.mercadopago.com.ar/authorization?${params.toString()}` });
  } catch (error) {
    res.status(500).json({ message: "No se pudo iniciar la conexión con Mercado Pago." });
  }
};

exports.finishMercadoPagoConnection = async (req, res) => {
  const frontend = process.env.FRONTEND_URL || "https://www.rosariomarket.com.ar";
  try {
    const jwt = require("jsonwebtoken");
    const Business = require("../models/businessModel");
    const { encrypt, exchangeToken } = require("../utils/mercadoPagoOAuth");
    const payload = jwt.verify(String(req.query.state || ""), process.env.JWT_SECRET);
    if (payload.purpose !== "mp-connect") throw new Error("Estado inválido");
    const token = await exchangeToken({
      client_id: process.env.MP_CLIENT_ID,
      client_secret: process.env.MP_CLIENT_SECRET,
      code: String(req.query.code || ""),
      grant_type: "authorization_code",
      redirect_uri: process.env.MP_REDIRECT_URI,
    });
    await Business.findByIdAndUpdate(payload.businessId, {
      $set: {
        "mercadoPagoConnection.userId": String(token.user_id || ""),
        "mercadoPagoConnection.accessToken": encrypt(token.access_token),
        "mercadoPagoConnection.refreshToken": encrypt(token.refresh_token || ""),
        "mercadoPagoConnection.expiresAt": new Date(Date.now() + Number(token.expires_in || 15552000) * 1000),
        "mercadoPagoConnection.connectedAt": new Date(),
        "paymentMethods.mercadopago.enabled": true,
      },
    });
    res.redirect(`${frontend}/ordenes?mp=connected`);
  } catch (error) {
    res.redirect(`${frontend}/ordenes?mp=error`);
  }
};

exports.disconnectMercadoPago = async (req, res) => {
  try {
    const Business = require("../models/businessModel");
    await Business.findOneAndUpdate({ owner: req.user.id }, {
      $set: {
        mercadoPagoConnection: { userId: "", accessToken: "", refreshToken: "", expiresAt: null, connectedAt: null },
      },
    });
    res.json({ success: true, message: "Mercado Pago desconectado" });
  } catch (error) {
    res.status(500).json({ message: "No se pudo desconectar Mercado Pago" });
  }
};

