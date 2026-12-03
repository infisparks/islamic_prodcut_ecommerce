const express = require('express');
const path = require('path');
const helmet = require('helmet');
const cors = require('cors');
const compression = require('compression');

const config = require('./config/env');
const logger = require('./utils/logger');
const { apiLimiter } = require('./middleware/rateLimit');
const errorHandler = require('./middleware/errorHandler');

const ordersRouter = require('./routes/orders');
const paymentsRouter = require('./routes/payments');
const shipmentsRouter = require('./routes/shipments');
const webhooksRouter = require('./routes/webhooks');
const adminRouter = require('./routes/admin');
const metaRouter = require('./routes/meta');

const app = express();

// High-speed response compression for HTML, CSS, JS, JSON
app.use(compression({
  filter: (req, res) => {
    if (req.headers['x-no-compression']) return false;
    return compression.filter(req, res);
  },
  threshold: 1024
}));

// 1. Security Headers with Helmet (Configured for inline onclick handlers, Razorpay SDK, Meta Pixel/CAPI, Firebase & Tailwind)
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: [
          "'self'",
          "'unsafe-inline'",
          "'unsafe-eval'",
          "https://cdn.tailwindcss.com",
          "https://checkout.razorpay.com",
          "https://cdn.razorpay.com",
          "https://*.razorpay.com",
          "https://cdnjs.cloudflare.com",
          "https://cdn.jsdelivr.net",
          "https://www.gstatic.com",
          "https://*.gstatic.com",
          "https://*.googleapis.com",
          "https://static.cloudflareinsights.com",
          "https://*.cloudflareinsights.com",
          "https://connect.facebook.net",
          "https://*.facebook.net"
        ],
        scriptSrcElem: [
          "'self'",
          "'unsafe-inline'",
          "https://cdn.tailwindcss.com",
          "https://checkout.razorpay.com",
          "https://cdn.razorpay.com",
          "https://*.razorpay.com",
          "https://cdnjs.cloudflare.com",
          "https://cdn.jsdelivr.net",
          "https://www.gstatic.com",
          "https://*.gstatic.com",
          "https://*.googleapis.com",
          "https://static.cloudflareinsights.com",
          "https://*.cloudflareinsights.com",
          "https://connect.facebook.net",
          "https://*.facebook.net"
        ],
        scriptSrcAttr: ["'unsafe-inline'"],
        frameSrc: [
          "'self'",
          "https://api.razorpay.com",
          "https://checkout.razorpay.com",
          "https://*.razorpay.com",
          "https://*.firebaseapp.com",
          "https://*.hcaptcha.com",
          "https://www.facebook.com"
        ],
        connectSrc: [
          "'self'",
          "https://api.razorpay.com",
          "https://checkout.razorpay.com",
          "https://*.razorpay.com",
          "https://lumberjack.razorpay.com",
          "https://apiv2.shiprocket.in",
          "https://*.shiprocket.in",
          "https://*.firebaseio.com",
          "https://*.googleapis.com",
          "https://*.gstatic.com",
          "https://www.gstatic.com",
          "https://*.firebaseapp.com",
          "https://*.stripe.network",
          "https://*.hcaptcha.com",
          "https://static.cloudflareinsights.com",
          "https://*.cloudflareinsights.com",
          "https://www.facebook.com",
          "https://*.facebook.com",
          "https://graph.facebook.com"
        ],
        styleSrc: [
          "'self'",
          "'unsafe-inline'",
          "https:",
          "http:"
        ],
        styleSrcElem: [
          "'self'",
          "'unsafe-inline'",
          "https:",
          "http:"
        ],
        styleSrcAttr: ["'unsafe-inline'"],
        fontSrc: [
          "'self'",
          "https://fonts.gstatic.com",
          "https://cdnjs.cloudflare.com"
        ],
        imgSrc: ["'self'", "data:", "blob:", "https:", "http:", "https://www.facebook.com"],
        mediaSrc: ["'self'", "https:", "http:", "https://commondatastorage.googleapis.com"],
        upgradeInsecureRequests: null
      }
    },
    hsts: false,
    crossOriginResourcePolicy: { policy: "cross-origin" },
    crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
    crossOriginEmbedderPolicy: false
  })
);

// 2. CORS configuration
app.use(cors({
  origin: config.corsOrigin === '*' ? true : config.corsOrigin,
  credentials: true
}));

// 3. Body parsers with raw body buffer preservation for webhook signature checks
app.use(express.json({
  limit: '50kb',
  verify: (req, res, buf) => {
    req.rawBody = buf;
  }
}));

app.use(express.urlencoded({
  extended: true,
  limit: '50kb'
}));

// 4. Rate limiting for API endpoints
app.use('/api/', apiLimiter);

// 5. Health check endpoint
app.get('/health', (req, res) => {
  res.json({
    status: 'HEALTHY',
    service: 'Fatima Calligrapher Ecommerce Backend',
    mode: config.paymentMode,
    timestamp: new Date().toISOString()
  });
});

// 6. API Route Handlers
app.use('/api/orders', ordersRouter);
app.use('/api/payments', paymentsRouter);
app.use('/api/shipments', shipmentsRouter);
app.use('/api/webhooks', webhooksRouter);
app.use('/api/admin', adminRouter);
app.use('/api/meta', metaRouter);

// Admin Dashboard Route (Strict No-Cache for instant updates)
app.get(['/admin.html', '/admin'], (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.sendFile(path.join(rootDir, 'admin.html'));
});

// 7. Serve existing frontend static files & media directories with high-speed caching
const rootDir = path.resolve(__dirname, '..');

const staticCacheOptions = {
  maxAge: 0,
  etag: true,
  lastModified: true,
  setHeaders: (res, filePath) => {
    if (/\.(webp|png|jpe?g|gif|svg|ico|mp4|webm)$/i.test(filePath)) {
      // Shopify-grade static media caching: browser caches for 7 days with background revalidation
      res.setHeader('Cache-Control', 'public, max-age=604800, stale-while-revalidate=86400');
    } else if (/\.(css|js|woff2?|ttf|eot)$/i.test(filePath)) {
      // 7 days with stale-while-revalidate for stylesheets and scripts
      res.setHeader('Cache-Control', 'public, max-age=604800, stale-while-revalidate=86400');
    } else if (/\.html$/i.test(filePath)) {
      // Ensure HTML is always verified fresh
      res.setHeader('Cache-Control', 'no-cache, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
    }
  }
};

app.use('/product/product', express.static(path.join(rootDir, 'product'), staticCacheOptions));
app.use('/product', express.static(path.join(rootDir, 'product'), staticCacheOptions));
app.use(express.static(rootDir, staticCacheOptions));

app.get('/recent-purchases.js', (req, res) => {
  res.type('application/javascript').sendFile(path.join(rootDir, 'recent-purchases.js'));
});

app.get('/', (req, res) => {
  res.sendFile(path.join(rootDir, 'index.html'));
});

app.get('/product.html', (req, res) => {
  res.sendFile(path.join(rootDir, 'product.html'));
});

app.get('/product', (req, res, next) => {
  if (req.accepts('html') || req.query.id || req.query.product) {
    return res.sendFile(path.join(rootDir, 'product.html'));
  }
  next();
});

app.get('/checkout.html', (req, res) => {
  res.sendFile(path.join(rootDir, 'checkout.html'));
});

app.get('/checkout', (req, res) => {
  res.sendFile(path.join(rootDir, 'checkout.html'));
});

// 8. 404 handler for API routes
app.use('/api/*', (req, res) => {
  res.status(404).json({
    success: false,
    error: {
      code: 'ROUTE_NOT_FOUND',
      message: 'The requested API endpoint does not exist.'
    }
  });
});

// 9. Central Error Handler
app.use(errorHandler);

// Start server if run directly
if (require.main === module) {
  const PORT = config.port;
  const os = require('os');
  const nets = os.networkInterfaces();
  let lanIp = 'localhost';
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal) {
        lanIp = net.address;
        break;
      }
    }
    if (lanIp !== 'localhost') break;
  }

  app.listen(PORT, () => {
    logger.info('SERVER_STARTED', {
      port: PORT,
      lanIp,
      nodeEnv: config.nodeEnv,
      paymentMode: config.paymentMode,
      shiprocketMode: config.shiprocketMode
    });
    console.log(`\n======================================================`);
    console.log(`🚀 FATIMA CALLIGRAPHER SECURE BACKEND RUNNING`);
    console.log(`🌐 Local Storefront URL:   http://localhost:${PORT}`);
    console.log(`📱 Mobile Network URL:     http://${lanIp}:${PORT}`);
    console.log(`🔒 Environment: ${config.nodeEnv} | Mode: ${config.paymentMode.toUpperCase()}`);
    console.log(`======================================================\n`);
  });
}

module.exports = app;
