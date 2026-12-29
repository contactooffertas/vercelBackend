// routes/businessRoute.js
const express = require("express");
const router = express.Router();
const upload = require("../middleware/upload");
const {
  upsertBusiness,
  getAdminCommerceCapability,
  getAdminContactBusiness,
  getMyBusiness,
  getBusinessById,
  followBusiness,
  unfollowBusiness,
  favoriteBusiness,
  unfavoriteBusiness,
  rateBusiness,
  getBusinessSocialStatus,
  geocodePredictive,
  getNearbyBusinesses,
  submitBusinessAppeal,
  getMyPaymentSettings,
  updateMyPaymentSettings,
  getPublicPaymentMethods,
  startMercadoPagoConnection,
  finishMercadoPagoConnection,
  disconnectMercadoPago,
} = require("../authController/businessController");
const verifyToken = require("../middleware/authMiddleware");

// Rutas estáticas primero
router.get("/geocode", geocodePredictive);
router.get("/nearby", getNearbyBusinesses);
router.post("/", verifyToken, upload.single("logo"), upsertBusiness);
router.get("/my-business", verifyToken, getMyBusiness);
router.get("/admin-capability", verifyToken, getAdminCommerceCapability);
router.get("/contact-admin", getAdminContactBusiness);
router.get("/verified-identities", require("../authController/publicIdentityController").publicIdentities);

// Métodos de cobro
router.get("/payment-settings", verifyToken, getMyPaymentSettings);
router.put("/payment-settings", verifyToken, updateMyPaymentSettings);
router.get("/mercadopago/connect", verifyToken, startMercadoPagoConnection);
router.get("/mercadopago/callback", finishMercadoPagoConnection);
router.delete("/mercadopago/connect", verifyToken, disconnectMercadoPago);
router.get("/:id/payment-methods", getPublicPaymentMethods);

// Apelaciones
router.post("/:id/appeal", verifyToken, submitBusinessAppeal);

// Social
router.post("/:id/follow", verifyToken, followBusiness);
router.post("/:id/unfollow", verifyToken, unfollowBusiness);
router.post("/:id/favorite", verifyToken, favoriteBusiness);
router.post("/:id/unfavorite", verifyToken, unfavoriteBusiness);
// La reputación se registra únicamente desde una compra entregada.
router.get("/:id/social", verifyToken, getBusinessSocialStatus);

// Público al final
router.get("/:id", getBusinessById);

module.exports = router;
