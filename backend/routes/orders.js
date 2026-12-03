const express = require('express');
const router = express.Router();

const { validateOrderCreation } = require('../middleware/validation');
const { orderCreateLimiter } = require('../middleware/rateLimit');
const { buildTrustedOrderItems } = require('../services/catalogService');
const firebaseService = require('../services/firebaseService');
const razorpayService = require('../services/razorpayService');
const cashfreeService = require('../services/cashfreeService');
const shiprocketService = require('../services/shiprocketService');
const whatsappService = require('../services/whatsappService');
const metaCapiService = require('../services/metaCapiService');
const config = require('../config/env');
const { generateOrderId } = require('../utils/crypto');
const { withLock } = require('../utils/idempotency');
const logger = require('../utils/logger');

// In-memory Fast Cache + Firebase Persistent COD OTP Store
const inMemoryOtpStore = new Map();

async function getCodOtpRecord(phone) {
  let record = inMemoryOtpStore.get(phone);
  if (!record) {
    try {
      const persisted = await firebaseService.getSettings(`codOtps/${phone}`);
      if (persisted && persisted.expiresAt && Date.now() <= persisted.expiresAt) {
        record = persisted;
        inMemoryOtpStore.set(phone, record);
      }
    } catch (_) {}
  }
  return record || null;
}

async function setCodOtpRecord(phone, record) {
  inMemoryOtpStore.set(phone, record);
  try {
    await firebaseService.saveSettings(`codOtps/${phone}`, record);
  } catch (err) {
    logger.warn('FIREBASE_SAVE_OTP_FAILED', { phone, error: err.message });
  }
}

async function deleteCodOtpRecord(phone) {
  inMemoryOtpStore.delete(phone);
  try {
    await firebaseService.deleteSettings(`codOtps/${phone}`);
  } catch (_) {}
}

/**
 * POST /api/orders/send-cod-otp
 * Send 4-digit OTP via WhatsApp for COD order verification and save draft order for lead tracking
 */
router.post('/send-cod-otp', async (req, res, next) => {
  try {
    const { phone, customer, items, couponCode } = req.body;
    const cleanPhone = String(phone || '').replace(/\D/g, '');

    if (cleanPhone.length !== 10 || !/^[6-9]\d{9}$/.test(cleanPhone)) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_PHONE',
          message: 'Please provide a valid 10-digit Indian mobile number.'
        }
      });
    }

    // Check 24-hour daily COD limit (Max 3 COD orders per phone number per day)
    const existingCodCount = await firebaseService.getCodOrderCountInLast24Hours(cleanPhone);
    if (existingCodCount >= 3) {
      logger.warn('COD_DAILY_LIMIT_EXCEEDED', { phone: cleanPhone, count: existingCodCount });
      return res.status(400).json({
        success: false,
        error: {
          code: 'COD_DAILY_LIMIT_EXCEEDED',
          message: 'You have reached the maximum limit of 3 Cash on Delivery (COD) orders per day. Please choose Online Payment via Razorpay or try again tomorrow.'
        }
      });
    }

    const otp = Math.floor(1000 + Math.random() * 9000).toString();
    const expiresAt = Date.now() + 15 * 60 * 1000; // 15 minutes validity
    const now = new Date().toISOString();

    // Check if an existing active draft order exists for this phone number
    const existingRecord = await getCodOtpRecord(cleanPhone);
    let draftOrderId = (existingRecord && existingRecord.draftOrderId) || null;
    const isNewDraft = !draftOrderId;

    // Save or update draft record in Firebase so store admin sees lead without duplicates
    if (customer && Array.isArray(items) && items.length > 0) {
      try {
        const trustedOrderData = await buildTrustedOrderItems(items, customer.pincode, couponCode, 'cod');
        if (trustedOrderData.pricing.subtotal < 599) {
          return res.status(400).json({
            success: false,
            error: {
              code: 'COD_BELOW_599_UNAVAILABLE',
              message: 'Cash on Delivery (COD) is only available for orders of ₹599 or above. Please choose Online Payment (Prepaid) or add more items to your cart.'
            }
          });
        }
        if (!draftOrderId) {
          draftOrderId = generateOrderId();
        }

        const draftRecord = {
          orderId: draftOrderId,
          createdAt: (existingRecord && existingRecord.createdAt) || now,
          status: 'OTP_NOT_VERIFIED',
          customer,
          items: trustedOrderData.items,
          pricing: trustedOrderData.pricing,
          package: trustedOrderData.package,
          inventoryStatus: trustedOrderData.inventoryStatus,
          paymentMethod: 'cod',
          payment: {
            provider: 'COD',
            status: 'OTP_NOT_VERIFIED',
            amountPaise: trustedOrderData.pricing.total * 100,
            currency: 'INR'
          },
          shipping: {
            provider: 'shiprocket',
            status: 'OTP_NOT_VERIFIED',
            shiprocketOrderId: null,
            shipmentId: null,
            awb: null,
            courierName: null,
            trackingUrl: null,
            bookedAt: null,
            lastTrackingUpdate: null
          },
          events: [
            {
              event: 'COD_OTP_SENT',
              timestamp: now,
              details: `Customer initiated COD order. WhatsApp OTP sent to +91 ${cleanPhone}. OTP verification pending.`
            }
          ]
        };

        if (isNewDraft) {
          await firebaseService.saveOrder(draftOrderId, draftRecord);
          logger.info('COD_DRAFT_ORDER_SAVED', { draftOrderId, phone: cleanPhone });
        } else {
          await firebaseService.updateOrder(draftOrderId, {
            customer,
            items: trustedOrderData.items,
            pricing: trustedOrderData.pricing,
            payment: draftRecord.payment,
            updatedAt: now
          });
          logger.info('COD_DRAFT_ORDER_REUSED_UPDATED', { draftOrderId, phone: cleanPhone });
        }
      } catch (calcErr) {
        logger.warn('COD_DRAFT_ORDER_CALC_FAILED', { error: calcErr.message });
      }
    }

    await setCodOtpRecord(cleanPhone, {
      otp,
      expiresAt,
      attempts: 0,
      verified: false,
      verificationToken: null,
      draftOrderId,
      createdAt: (existingRecord && existingRecord.createdAt) || now
    });

    logger.info('COD_OTP_SENT', { phone: cleanPhone, draftOrderId });

    // Trigger WhatsApp Evolution API dispatch asynchronously for sub-100ms instant UI response
    whatsappService.sendCodOtpWhatsApp(cleanPhone, otp).catch(err => {
      logger.error('ASYNC_COD_OTP_SEND_ERROR', { phone: cleanPhone, error: err.message });
    });

    return res.json({
      success: true,
      message: 'Verification OTP sent to your WhatsApp number.',
      orderId: draftOrderId,
      cooldownSeconds: 10
    });
  } catch (err) {
    next(err);
  }
});


/**
 * POST /api/orders/verify-cod-otp
 * Verify WhatsApp OTP code (max 3 attempts limit)
 */
router.post('/verify-cod-otp', async (req, res, next) => {
  try {
    const { phone, otp } = req.body;
    const cleanPhone = String(phone || '').replace(/\D/g, '');
    const cleanOtp = String(otp || '').trim();

    const record = await getCodOtpRecord(cleanPhone);
    if (!record) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'OTP_NOT_FOUND',
          message: 'No active OTP found. Please click Resend OTP.'
        }
      });
    }

    if (Date.now() > record.expiresAt) {
      await deleteCodOtpRecord(cleanPhone);
      return res.status(400).json({
        success: false,
        error: {
          code: 'OTP_EXPIRED',
          message: 'OTP has expired. Please click Resend OTP to get a new code.'
        }
      });
    }

    if (record.attempts >= 10) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'MAX_ATTEMPTS_EXCEEDED',
          message: 'Maximum 10 attempts exceeded. Please click Resend Code to receive a new OTP.'
        }
      });
    }

    if (record.otp !== cleanOtp) {
      record.attempts += 1;
      await setCodOtpRecord(cleanPhone, record);
      const attemptsLeft = 10 - record.attempts;
      
      let message = 'Incorrect OTP code. Please check your WhatsApp.';
      if (attemptsLeft <= 0) {
        message = 'Maximum 10 attempts exceeded. Please click Resend Code to receive a new OTP.';
      } else if (attemptsLeft <= 3) {
        message = `⚠️ Warning: Incorrect OTP! Only ${attemptsLeft} attempt(s) remaining before lock.`;
      }

      return res.status(400).json({
        success: false,
        attemptsLeft,
        error: {
          code: 'INVALID_OTP',
          message
        }
      });
    }

    // OTP Validated successfully
    const verificationToken = `cod_verified_${cleanPhone}_${Date.now()}`;
    record.verified = true;
    record.verificationToken = verificationToken;
    await setCodOtpRecord(cleanPhone, record);

    return res.json({
      success: true,
      message: 'Mobile number verified successfully!',
      verificationToken,
      draftOrderId: record.draftOrderId || null
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/orders/quote
 * Calculates trusted order pricing, discounts, and shipping fee live
 */
router.post('/quote', async (req, res, next) => {
  try {
    const { items, pincode, couponCode, paymentMethod } = req.body;
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'EMPTY_CART',
          message: 'Order must contain at least one item.'
        }
      });
    }

    const quoteData = await buildTrustedOrderItems(items, pincode, couponCode, paymentMethod);
    quoteData.pricing.isCodAllowed = (quoteData.pricing.subtotal >= 599);
    quoteData.pricing.minCodAmount = 599;
    res.json({
      success: true,
      data: {
        pricing: quoteData.pricing,
        items: quoteData.items,
        package: quoteData.package
      }
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/orders/create
 * Trusted order creation endpoint (Pre-calculates prices server-side)
 */
router.post('/create', orderCreateLimiter, validateOrderCreation, async (req, res, next) => {
  try {
    const defaultGateway = (config.defaultPaymentGateway || 'cashfree').toLowerCase();
    const reqMethod = (req.body.paymentMethod || defaultGateway).toLowerCase();
    const paymentMethod = reqMethod === 'cod' ? 'cod' : (reqMethod === 'razorpay' ? 'razorpay' : defaultGateway);
    const { customer, items, couponCode, verificationToken: reqVerificationToken, draftOrderId: reqDraftOrderId } = req.body;
    const cleanPhone = customer.phone.replace(/\D/g, '');

    // For COD: Direct order booking (OTP verification disabled per user request)
    let record = null;
    if (paymentMethod === 'cod') {
      const existingCodCount = await firebaseService.getCodOrderCountInLast24Hours(cleanPhone);
      if (existingCodCount >= 3) {
        logger.warn('COD_DAILY_LIMIT_EXCEEDED_CREATE', { phone: cleanPhone, count: existingCodCount });
        return res.status(400).json({
          success: false,
          error: {
            code: 'COD_DAILY_LIMIT_EXCEEDED',
            message: 'You have reached the maximum limit of 3 Cash on Delivery (COD) orders per day. Please choose Online Payment via Razorpay or try again tomorrow.'
          }
        });
      }

      record = await getCodOtpRecord(cleanPhone);
    }

    // Acquire lock per customer phone to prevent rapid multiple clicks creating duplicate orders
    return await withLock(`order_create_${cleanPhone}`, async () => {
      // 1. Calculate trusted cart pricing, weights, dimensions with dynamic pincode shipping
      const trustedOrderData = await buildTrustedOrderItems(items, customer.pincode, couponCode || req.body.couponCode, paymentMethod);

      if (paymentMethod === 'cod' && trustedOrderData.pricing.subtotal < 599) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'COD_BELOW_599_UNAVAILABLE',
            message: 'Cash on Delivery (COD) is only available for orders of ₹599 or above. Please choose Online Payment (Prepaid) or add more items to your cart.'
          }
        });
      }

      const internalOrderId = reqDraftOrderId || (record && record.draftOrderId) || generateOrderId();
      const LOCAL_FREE_PINCODES = ['421305', '421302', '421308'];
      const custPincode = String(customer.pincode || '').trim();
      const isLocalDelivery = LOCAL_FREE_PINCODES.includes(custPincode);
      const now = new Date().toISOString();

      const orderRecord = {
        orderId: internalOrderId,
        createdAt: now,
        status: paymentMethod === 'cod' ? 'COD_PENDING' : 'PENDING_PAYMENT',
        paymentMethod: paymentMethod,
        isLocalDelivery: isLocalDelivery,
        localDeliveryNote: isLocalDelivery ? 'Nearby your location - Deliver order manually' : null,
        customer,
        items: trustedOrderData.items,
        pricing: trustedOrderData.pricing,
        package: trustedOrderData.package,
        inventoryStatus: trustedOrderData.inventoryStatus,
        payment: {
          provider: paymentMethod === 'cod' ? 'COD' : 'razorpay',
          status: paymentMethod === 'cod' ? 'COD_PENDING' : 'CREATED',
          amountPaise: trustedOrderData.pricing.total * 100,
          currency: 'INR',
          razorpayOrderId: null,
          razorpayPaymentId: null,
          paidAt: null
        },
        shipping: {
          provider: isLocalDelivery ? 'local_manual' : 'shiprocket',
          isLocal: isLocalDelivery,
          status: 'NOT_BOOKED',
          shiprocketOrderId: null,
          shipmentId: null,
          awb: null,
          courierName: isLocalDelivery ? 'Local Manual Delivery' : null,
          trackingUrl: null,
          bookedAt: null,
          lastTrackingUpdate: null
        },
        events: [
          {
            event: 'ORDER_INITIATED',
            timestamp: now,
            details: `Order created via ${paymentMethod.toUpperCase()}${isLocalDelivery ? ' • Nearby location (Free Delivery - Manual Delivery)' : ''}`
          }
        ]
      };

      if (isLocalDelivery) {
        orderRecord.events.push({
          event: 'LOCAL_DELIVERY_FLAGGED',
          timestamp: now,
          details: `Nearby local area order detected (PIN: ${custPincode}). Free delivery applied. Please deliver order manually.`
        });
      }

      // 2. Handle Cashfree flow (Default Online Gateway)
      if (paymentMethod === 'cashfree') {
        const amountRupees = trustedOrderData.pricing.total;
        const reqHost = req.get('host');
        const dynamicBaseUrl = config.appBaseUrl || (req.protocol === 'https' && reqHost ? `https://${reqHost}` : '');

        const cfSession = await cashfreeService.createOrder({
          internalOrderId,
          amountInRupees: amountRupees,
          customer,
          returnUrl: dynamicBaseUrl ? `${dynamicBaseUrl}/order-status.html?order_id={order_id}` : undefined,
          notifyUrl: dynamicBaseUrl ? `${dynamicBaseUrl}/api/webhooks/cashfree` : undefined
        });

        orderRecord.payment = {
          provider: 'cashfree',
          status: 'CREATED',
          amountPaise: Math.round(amountRupees * 100),
          amount: amountRupees,
          currency: 'INR',
          cashfreeOrderId: cfSession.orderId,
          cfOrderId: cfSession.cfOrderId,
          paymentSessionId: cfSession.paymentSessionId,
          paidAt: null
        };
        orderRecord.paymentMethod = 'cashfree';
        orderRecord.status = 'PENDING_PAYMENT';

        await firebaseService.saveOrder(internalOrderId, orderRecord);
        // Fast direct O(1) index mapping: cfOrderId -> internalOrderId
        firebaseService.saveSettings(`cashfreeOrders/${cfSession.cfOrderId}`, { orderId: internalOrderId }).catch(() => {});
        logger.info('ORDER_CREATED', { internalOrderId, paymentMethod: 'cashfree', amountRupees, cfOrderId: cfSession.cfOrderId });

        return res.status(201).json({
          success: true,
          data: {
            orderId: internalOrderId,
            paymentProvider: 'cashfree',
            paymentSessionId: cfSession.paymentSessionId,
            cfOrderId: cfSession.cfOrderId,
            cashfreeAppId: cashfreeService.getAppId(),
            environment: cashfreeService.getEnv(),
            amount: amountRupees,
            currency: 'INR',
            pricing: trustedOrderData.pricing,
            itemsCount: trustedOrderData.items.reduce((s, i) => s + i.quantity, 0)
          }
        });
      }

      // 3. Handle Razorpay flow (Backup Gateway)
      if (paymentMethod === 'razorpay') {
        const amountPaise = trustedOrderData.pricing.total * 100;

        const rzpOrder = await razorpayService.createOrder({
          internalOrderId,
          amountInPaise: amountPaise,
          currency: 'INR',
          customer
        });

        orderRecord.payment.razorpayOrderId = rzpOrder.id;
        orderRecord.status = 'PENDING_PAYMENT';

        await firebaseService.saveOrder(internalOrderId, orderRecord);
        // Fast direct O(1) index mapping: razorpayOrderId -> internalOrderId
        firebaseService.saveSettings(`razorpayOrders/${rzpOrder.id}`, { orderId: internalOrderId }).catch(() => {});
        logger.info('ORDER_CREATED', { internalOrderId, paymentMethod: 'razorpay', amountPaise });

        return res.status(201).json({
          success: true,
          data: {
            orderId: internalOrderId,
            paymentProvider: 'razorpay',
            razorpayOrderId: rzpOrder.id,
            razorpayKeyId: razorpayService.getKeyId(),
            amount: amountPaise,
            currency: 'INR',
            pricing: trustedOrderData.pricing,
            itemsCount: trustedOrderData.items.reduce((s, i) => s + i.quantity, 0)
          }
        });
      }

      // 3. Handle COD flow
      if (paymentMethod === 'cod') {
        logger.info('ORDER_CREATED_COD_INITIATED', { internalOrderId });

        // Clean up OTP store after use to prevent stale reuse
        await deleteCodOtpRecord(cleanPhone);

        // Save COD order in COD_PENDING status so store team can call to confirm before dispatch
        orderRecord.status = 'COD_PENDING';
        orderRecord.payment = {
          provider: 'COD',
          status: 'COD_PENDING',
          amountPaise: trustedOrderData.pricing.total * 100,
          currency: 'INR',
          paidAt: null
        };
        orderRecord.shipping = {
          provider: null,
          status: 'NOT_BOOKED',
          shiprocketOrderId: null,
          shipmentId: null,
          awb: null,
          courierName: null,
          trackingUrl: null,
          bookedAt: null,
          lastTrackingUpdate: null
        };

        orderRecord.events.push({
          event: 'COD_PENDING_CONFIRMATION',
          timestamp: new Date().toISOString(),
          details: 'Direct COD order placed by customer without OTP. Phone confirmation pending by Admin.'
        });

        await firebaseService.saveOrder(internalOrderId, orderRecord);
        logger.info('ORDER_CREATED_COD_SUCCESS', { internalOrderId, total: trustedOrderData.pricing.total });

        // Dispatch ONLY Order Confirmation WhatsApp notification (Message 1)
        whatsappService.sendOrderConfirmationWhatsApp(orderRecord).catch(err => {
          logger.error('WHATSAPP_COD_CONFIRM_FAIL', { orderId: internalOrderId, error: err.message });
        });

        // Dispatch Meta Conversions API (CAPI) Purchase Event from Backend
        metaCapiService.sendEvent({
          eventName: 'Purchase',
          eventId: `ord_${internalOrderId}`,
          eventSourceUrl: req.headers.referer || config.appBaseUrl || undefined,
          userData: {
            name: customer.name,
            phone: customer.phone,
            city: customer.city,
            state: customer.state,
            zip: customer.pincode,
            clientIp: req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress || req.ip,
            clientUserAgent: req.headers['user-agent']
          },
          customData: {
            currency: 'INR',
            value: trustedOrderData.pricing.total,
            order_id: internalOrderId,
            content_type: 'product',
            contents: trustedOrderData.items.map(i => ({ id: i.productId, quantity: i.quantity, item_price: i.price }))
          }
        }).catch(err => {
          logger.error('META_CAPI_COD_PURCHASE_FAIL', { orderId: internalOrderId, error: err.message });
        });

        return res.status(201).json({
          success: true,
          message: 'Your COD booking has been successfully placed.',
          data: {
            orderId: internalOrderId,
            status: orderRecord.status,
            payment: orderRecord.payment,
            shipping: orderRecord.shipping,
            pricing: trustedOrderData.pricing,
            customer: orderRecord.customer
          }
        });
      }
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/orders/:orderId
 * Retrieve full sanitized order data
 */
router.get('/:orderId', async (req, res, next) => {
  try {
    const { orderId } = req.params;
    const order = await firebaseService.getOrder(orderId);

    if (!order) {
      return res.status(404).json({
        success: false,
        error: {
          code: 'ORDER_NOT_FOUND',
          message: 'Order was not found.'
        }
      });
    }

    res.json({
      success: true,
      data: order
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/orders/:orderId/status
 * Retrieve order, payment, and shipping status summary
 */
router.get('/:orderId/status', async (req, res, next) => {
  try {
    const { orderId } = req.params;
    const order = await firebaseService.getOrder(orderId);

    if (!order) {
      return res.status(404).json({
        success: false,
        error: {
          code: 'ORDER_NOT_FOUND',
          message: 'Order was not found.'
        }
      });
    }

    res.json({
      success: true,
      data: {
        orderId: order.orderId,
        status: order.status,
        paymentStatus: order.payment ? order.payment.status : 'UNKNOWN',
        shippingStatus: order.shipping ? order.shipping.status : 'NOT_BOOKED',
        awb: order.shipping ? order.shipping.awb : null,
        courierName: order.shipping ? order.shipping.courierName : null,
        trackingUrl: order.shipping ? order.shipping.trackingUrl : null
      }
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
