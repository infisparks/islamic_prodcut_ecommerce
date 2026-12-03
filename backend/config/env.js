const dotenv = require('dotenv');
const path = require('path');

// Load environment variables from .env file across multiple potential locations
dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(__dirname, '../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config();

const config = {
  port: parseInt(process.env.PORT, 10) || 3000,
  nodeEnv: process.env.NODE_ENV || 'development',
  paymentMode: process.env.PAYMENT_MODE || 'test',
  shiprocketMode: process.env.SHIPROCKET_MODE || 'test',
  corsOrigin: process.env.CORS_ORIGIN || '*',
  appBaseUrl: (process.env.APP_BASE_URL || '').replace(/\/$/, ''),
  storeEmailDomain: (process.env.STORE_EMAIL_DOMAIN || 'customer-order.in').trim(),
  adminEmails: (process.env.ADMIN_EMAILS || 'foaadmin@gmail.com')
    .split(',')
    .map(e => e.trim().toLowerCase())
    .filter(Boolean),

  firebase: {
    databaseUrl: process.env.FIREBASE_DATABASE_URL || 'https://mantasha-9b267-default-rtdb.firebaseio.com',
    databaseSecret: process.env.FIREBASE_DATABASE_SECRET || '',
    projectId: process.env.FIREBASE_PROJECT_ID || 'mantasha-9b267',
    apiKey: process.env.FIREBASE_API_KEY || '',
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL || '',
    privateKey: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
  },

  shiprocket: {
    email: process.env.SHIPROCKET_EMAIL || '',
    password: process.env.SHIPROCKET_PASSWORD || '',
    pickupLocation: process.env.SHIPROCKET_PICKUP_LOCATION || 'Primary',
    webhookSecret: process.env.SHIPROCKET_WEBHOOK_SECRET || '',
    baseUrl: 'https://apiv2.shiprocket.in/v1/external',
  },

  delhivery: {
    apiKey: process.env.DELHIVERY_API_KEY || 'd5409c3d766f8b5a5e54132e7cf09af8813618e2',
    pickupLocation: process.env.DELHIVERY_PICKUP_LOCATION || 'FATIMACALLIGRAPHER27 B2C',
    mode: process.env.DELHIVERY_MODE || 'production',
    baseUrl: 'https://track.delhivery.com'
  },

  ekart: {
    clientId: process.env.EKART_CLIENT_ID || 'EKART_6afc3182a8acd1b850f9897f',
    username: process.env.EKART_USERNAME || 'fatmaansari027+api@gmail.com',
    password: process.env.EKART_PASSWORD || '!9ZK%bujNT',
    baseUrl: process.env.EKART_BASE_URL || 'https://app.elite.ekartlogistics.in'
  },

  defaultPaymentGateway: (process.env.DEFAULT_PAYMENT_GATEWAY || 'razorpay').toLowerCase().trim(),

  cashfree: {
    appId: process.env.CASHFREE_APP_ID || '',
    secretKey: process.env.CASHFREE_SECRET_KEY || '',
    env: (process.env.CASHFREE_ENV || 'production').toLowerCase().trim(),
    apiVersion: process.env.CASHFREE_API_VERSION || '2023-08-01',
    baseUrl: (process.env.CASHFREE_ENV || 'production').toLowerCase().trim() === 'sandbox'
      ? 'https://sandbox.cashfree.com/pg'
      : 'https://api.cashfree.com/pg'
  },

  razorpay: {
    keyId: process.env.RAZORPAY_KEY_ID || '',
    keySecret: process.env.RAZORPAY_KEY_SECRET || '',
    webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || '',
  },

  whatsapp: {
    apiUrl: process.env.WHATSAPP_API_URL || 'https://evo.infispark.in',
    apiKey: process.env.WHATSAPP_API_KEY || 'vR39h6avY69g7kAU3YQbS6V6XEvudson',
    instance: process.env.WHATSAPP_INSTANCE || 'mantasha',
    notifyNumber: process.env.WHATSAPP_NOTIFY_NUMBER || '918600380233',
  },

  meta: {
    pixelId: process.env.META_PIXEL_ID || '1565922841643245',
    accessToken: process.env.META_ACCESS_TOKEN || '',
    testEventCode: process.env.META_TEST_EVENT_CODE || '',
  },
};

module.exports = config;
