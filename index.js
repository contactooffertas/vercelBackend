// server.js  –  versión Vercel (sin Socket.IO)
require('dotenv').config();
const express   = require('express');
const cors      = require('cors');
const path      = require('path');
const connectDB = require('./config/db');
const { blockForbiddenContent } = require('./utils/contentPolicy');
const { hidePublicRatings } = require('./utils/publicRatings');
const { requiresPromoCheck } = require('./utils/promoRead');

// ── Rutas ─────────────────────────────────────────────────────────────────────
const registerRecoveryRoutes = require('./routes/registerRecoveryRoute');
const authRoutes           = require('./routes/authRoute');
const userRoutes           = require('./routes/userRoute');
const busiRoutes           = require('./routes/businessRoute');
const productRoutes        = require('./routes/productRoute');
const adminRoutes          = require('./routes/adminRoute');
const cartRoutes           = require('./routes/cartRoute');
const orderRoutes          = require('./routes/orderRoute');
const chatRoutes           = require('./routes/chatRoute');
const reportRoutes         = require('./routes/reportRoute');
const announcementRoutes   = require('./routes/announcementRoute');
const terminosRoutes       = require('./routes/terminosRoute');
const eliminaUsuarioRoutes = require('./routes/eliminarUsuarioRoute');
const shareRoutes          = require('./routes/shareRoute');
const trackingRoutes       = require('./routes/trackingRoutes');
const affiliateRoutes      = require('./routes/affiliateRoute');
const affiliateBuyerRoutes = require('./routes/affiliateBuyerRoute');
const affiliateSellerRoutes = require('./routes/affiliateSellerRoute');
const searchRoutes          = require('./routes/searchRoute');

// Se carga primero pushRoute para inicializar web-push/VAPID una sola vez.
const { router: pushRoutes } = require('./routes/pushRoute');
const serviceProviderRoutes = require('./routes/serviceProviderRoute');
const geoPushRoutes = require('./routes/geoPushRoute');

const app = express();

// En Vercel la conexión puede tardar al iniciar una función fría.
// No dejamos que un fallo transitorio derribe toda la API: cada ruta crítica
// vuelve a asegurar la conexión antes de consultar MongoDB.
connectDB().then(()=>require("./utils/adminCommerce").ensureOfficialBusinessName().catch(err=>console.error("No se pudo actualizar el nombre oficial:",err.message))).catch((err) => {
  console.error("❌ MongoDB al iniciar:", err.message);
});

// ── Middlewares globales ──────────────────────────────────────────────────────
const ALLOWED_ORIGINS = [
  "https://rosariomarket.com.ar",
  'https://www.rosariomarket.com.ar',
  "https://ofertas-lime-ten.vercel.app",
  "http://localhost:3000",
];

app.disable('x-powered-by');
app.get('/.well-known/assetlinks.json', (_req, res) => res.set('Cache-Control','public, max-age=300').json([{"relation":["delegate_permission/common.handle_all_urls"],"target":{"namespace":"android_app","package_name":"com.rosariomarket.app","sha256_cert_fingerprints":["6E:D6:4C:1A:A0:F8:8E:4F:09:5C:B1:3A:8B:A4:D1:5C:6A:89:EC:99:06:97:6E:CC:DC:40:53:B8:1B:8A:AB:9B"]}}]));
app.use(cors({
  origin: (origin, callback) => {
    if (
      !origin ||
      ALLOWED_ORIGINS.includes(origin) ||
      /^https:\/\/ofertas-[a-z0-9-]+-contactooffertas-projects\.vercel\.app$/.test(origin)
    ) {
      callback(null, true);
    } else {
      callback(new Error(`CORS bloqueado: ${origin}`));
    }
  },
  credentials: true,
  // Reuse successful preflight checks instead of invoking the function for every poll.
  maxAge: 600,
}));
app.use(require('./trafficGuard').protect);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(blockForbiddenContent);

// NOTA: Vercel no soporta archivos estáticos persistentes en /uploads.
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// ── Health check ──────────────────────────────────────────────────────────────
app.get('/', (req, res) => {
  res.status(200).json({ status: 'ok', message: 'Servidor de Rosario Market conectado' });
});

// Health real para que el frontend pueda distinguir una API disponible de
// una API que compiló pero perdió acceso a MongoDB.
app.get('/api/health', async (req, res) => {
  try {
    await connectDB();
    await require('mongoose').connection.db.admin().ping();
    res.status(200).json({ status: 'ok' });
  } catch (error) {
    console.error('❌ /api/health:', error.message);
    res.status(503).json({ status: 'unavailable' });
  }
});

// En instancias reutilizadas, esperar la conexión también después de un arranque fallido.
app.use(['/api/wanted','/api/videos','/api/return-mail','/api/tracking','/api/services', '/api/terminos', '/api/elimina-usuario'], async (req, res, next) => {
  try {
    await connectDB();
  } catch {
    return res.status(503).set('Retry-After', '5').json({message:'Servicio temporalmente no disponible. Intentá nuevamente.'});
  }
  next();
});

app.use('/p', shareRoutes);
app.use('/api/videos',require('./routes/videos'));

// ── Rutas de la API ───────────────────────────────────────────────────────────
// Registro robusto va antes del router histórico. Solo intercepta POST /register.
app.use('/api/auth',            registerRecoveryRoutes);
app.use('/api/auth',            authRoutes);
app.use('/api/user',            userRoutes);
// Catch up after cold starts before catalog or checkout accesses prices.
app.use(['/api/products','/api/cart','/api/orders','/api/search','/api/business'], async (req,res,next)=>{
  try {
    await connectDB();
    if(!requiresPromoCheck(req.method,req.originalUrl))return next();
    const due=await require('./models/promoCampaignModel').exists({slot:'real',$or:[
      {ends_at:{$lte:new Date()}},{status:'COUNTDOWN_24H',live_starts_at:{$lte:new Date()}}
    ]});
    if(due) await require('./utils/promoCampaign').refresh();
    next();
  } catch(err){res.status(503).json({message:'Actualizando promociones. Volvé a intentar.'});}
});
app.use('/api/courier', async(req,res,next)=>{try{await connectDB();next();}catch{res.status(503).json({message:'Cadetería temporalmente no disponible.'});}}, require('./routes/courierRoute'));
app.use('/api/lodging', async(req,res,next)=>{try{await connectDB();next();}catch{res.status(503).json({message:'Hospedaje temporalmente no disponible.'});}}, require('./routes/lodgingRoute'));
app.use('/api/business',        hidePublicRatings, busiRoutes);
app.use('/api/promo', require('./routes/promoRoute'));
app.use('/api/products',        hidePublicRatings, productRoutes);
app.use('/api/wanted', require('./routes/wantedRoute'));
app.use('/api/search',          hidePublicRatings, searchRoutes);
app.use('/api/cart',            cartRoutes);
app.use('/api/orders',          orderRoutes);
app.use('/api/chat',            chatRoutes);
app.use('/api/push',            pushRoutes);
app.use('/api/services',        serviceProviderRoutes);
app.use('/api/push-geo',        geoPushRoutes);
app.use('/api/reports',         reportRoutes);
app.use('/api/admin',           adminRoutes);
app.use('/api/announcements',   announcementRoutes);
app.use('/api/terminos',        terminosRoutes);
app.use('/api/elimina-usuario', eliminaUsuarioRoutes);
app.use('/api/return-mail', require('./routes/returnMail'));
app.use('/api/tracking',        trackingRoutes);
app.use('/api/affiliates',      affiliateRoutes);
app.use('/api/affiliates/buyer', affiliateBuyerRoutes);
app.use('/api/affiliates/seller', affiliateSellerRoutes);

module.exports = app;

if (require.main === module) {
  const PORT = process.env.PORT || 5000;
  app.listen(PORT, () => {
    console.log(`✅ Servidor corriendo en http://localhost:${PORT}`);
  });
}


