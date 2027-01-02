// routes/productRoute.js
const express = require("express");
const router  = express.Router();
const auth    = require("../middleware/authMiddleware");
const upload  = require("../middleware/upload");

// productController obtiene notifyBusinessFollowers dinámicamente desde
// pushRoute al crear un producto. Reemplazamos solo esa función exportada por
// el nuevo fan-out geográfico, sin tocar la configuración VAPID existente.
const pushModule = require("./pushRoute");
const { notifyProductAudience } = require("../utils/geoPushService");
pushModule.notifyBusinessFollowers = notifyProductAudience;

const {
  // Rutas privadas
  setProductPause,
  getMyProducts,
  createProduct,
  updateProduct,
  deleteProduct,
  requestProductReview,
  setFlashOffer,
  // Rutas públicas
  getFeaturedProducts,
  getPublicProducts,
  getRandomProducts,
  getFeaturedBusinesses,
  getPublicStats,
  getProductShareCard,
} = require("../authController/productController");

// ===== RUTAS PÚBLICAS (no requieren autenticación) =====
router.get("/featured",            getFeaturedProducts);
router.get("/sitemap",async(req,res,next)=>{try{const v=require("../utils/categoryVisibility"),disabled=await v.inactiveValues(),P=require("../models/productoModel"),B=require("../models/businessModel");res.set("Cache-Control","no-store");res.json(await P.aggregate([{$match:{paused:{$ne:true},blocked:{$ne:true},underReview:{$ne:true},...v.productGuard(disabled)}},{$lookup:{from:B.collection.name,localField:"businessId",foreignField:"_id",pipeline:[{$match:v.and({blocked:{$ne:true},suspended:{$ne:true}},v.businessGuard(disabled))},{$project:{_id:1}}],as:"business"}},{$unwind:"$business"},{$sort:{_id:1}},{$limit:10000},{$project:{businessId:1,updatedAt:1}}]).option({maxTimeMS:5000}));}catch(e){next(e);}});
router.get("/random",              getRandomProducts);
router.get("/public-stats",        getPublicStats);
router.get("/featured-businesses", getFeaturedBusinesses);
router.get("/:id/share",           getProductShareCard);
router.get("/",                    getPublicProducts);

// ===== RUTAS PRIVADAS =====
router.get("/my-products",         auth, getMyProducts);
router.post("/",                   auth, upload.array("image", 3), createProduct);
router.patch("/:id/pause", auth, setProductPause);
router.put("/:id",                 auth, upload.array("image", 3), updateProduct);
router.delete("/:id",              auth, deleteProduct);

// ── Oferta Flash ─────────────────────────────────────────────────────────
router.patch("/:id/flash-offer",    auth, setFlashOffer);

// ── Solicitar revisión de producto bloqueado ────────────────────────────────
router.post("/:id/submit-review",   auth, requestProductReview);
router.patch("/:id/submit-review",  auth, requestProductReview);
router.patch("/:id/request-review", auth, requestProductReview);

module.exports = router;
