'use strict';

/**
 * Payment Service
 * ───────────────
 * Business logic for Razorpay integrations (College Registration).
 */

const Razorpay = require('razorpay');
const crypto = require('crypto');
const College = require('../../models/College');
const PaymentOrder = require('../../models/PaymentOrder');
const { razorpay: rzpConfig } = require('../../shared/config');
const { compileSafePattern } = require('../../shared/utils/safeRegex');
const { escapeRegex } = require('../../shared/utils/escapeRegex');

// Platform fee: ₹50,000/year (Razorpay amount is in paise, 1 INR = 100 paise)
const PLATFORM_FEE_INR = 50000;
const PLATFORM_FEE_PAISE = PLATFORM_FEE_INR * 100;

let razorpay = null;
if (rzpConfig.isConfigured) {
    razorpay = new Razorpay({
        key_id: rzpConfig.keyId,
        key_secret: rzpConfig.keySecret,
    });
}

/**
 * Create a Razorpay order for college registration and persist PaymentOrder metadata.
 */
const createOrder = async (data) => {
    if (!razorpay) throw Object.assign(new Error('Razorpay is not configured'), { statusCode: 500 });

    const { collegeName, rollNumberPattern, exampleFormat, patternDescription, registrantEmail } = data;
    if (!collegeName || !rollNumberPattern || !exampleFormat) {
        throw Object.assign(new Error('collegeName, rollNumberPattern, and exampleFormat are required.'), { statusCode: 400 });
    }

    const compiled = compileSafePattern(rollNumberPattern);
    if (!compiled) {
        throw Object.assign(new Error('Invalid or unsafe regex pattern. Please simplify and check the syntax.'), { statusCode: 400 });
    }
    if (!compiled.test(exampleFormat)) {
        throw Object.assign(new Error('The example format does not match the provided regex pattern.'), { statusCode: 400 });
    }

    const escapedName = escapeRegex(collegeName.trim());
    const exists = await College.findOne({ name: { $regex: new RegExp(`^${escapedName}$`, 'i') } });
    if (exists) {
        throw Object.assign(new Error('A college with this name is already registered.'), { statusCode: 400 });
    }

    const options = {
        amount: PLATFORM_FEE_PAISE,
        currency: 'INR',
        receipt: `college_${Date.now()}`,
        notes: {
            collegeName: collegeName.trim(),
            registrantEmail: registrantEmail || '',
        },
    };

    const order = await razorpay.orders.create(options);

    await PaymentOrder.create({
        orderId: order.id,
        amount: order.amount,
        currency: order.currency || 'INR',
        status: 'created',
        collegeData: {
            collegeName: collegeName.trim(),
            rollNumberPattern: rollNumberPattern.trim(),
            exampleFormat: exampleFormat.trim(),
            patternDescription: (patternDescription || '').trim(),
            registrantEmail: (registrantEmail || '').trim(),
        },
    });

    return {
        orderId: order.id,
        amount: order.amount,
        currency: order.currency,
        keyId: rzpConfig.keyId,
    };
};

/**
 * Idempotently provision a College for a paid Razorpay order.
 * Safe against concurrent /verify + webhook invocations and duplicate replays.
 */
const provisionCollegeForOrder = async ({ orderId, paymentId, fallbackCollegeData = null }) => {
    if (!orderId || !paymentId) {
        throw Object.assign(new Error('Missing Razorpay order or payment ID.'), { statusCode: 400 });
    }

    // 1. Fast-path idempotency: college already provisioned for this order
    const existingByOrder = await College.findOne({ razorpayOrderId: orderId });
    if (existingByOrder) {
        await PaymentOrder.updateOne(
            { orderId, status: { $ne: 'paid' } },
            {
                $set: {
                    status: 'paid',
                    paymentId,
                    collegeId: existingByOrder._id,
                    processedAt: new Date(),
                },
            }
        );
        return existingByOrder;
    }

    // 2. Atomically claim the PaymentOrder so concurrent requests do not race
    const claimedOrder = await PaymentOrder.findOneAndUpdate(
        { orderId, status: { $in: ['created', 'failed'] } },
        { $set: { status: 'processing', paymentId } },
        { new: true }
    );

    let orderRecord = claimedOrder;
    if (!orderRecord) {
        const currentOrder = await PaymentOrder.findOne({ orderId });
        if (currentOrder?.status === 'paid' && currentOrder.collegeId) {
            const existingCollege = await College.findById(currentOrder.collegeId);
            if (existingCollege) return existingCollege;
        }
        if (currentOrder?.status === 'processing') {
            // Re-check if the concurrent worker just finished creating the college
            const provisioned = await College.findOne({ razorpayOrderId: orderId });
            if (provisioned) return provisioned;
            throw Object.assign(new Error('Payment is currently being processed. Please retry shortly.'), { statusCode: 409 });
        }
        orderRecord = currentOrder;
    }

    const collegeData = orderRecord?.collegeData || fallbackCollegeData;
    if (!collegeData?.collegeName || !collegeData?.rollNumberPattern || !collegeData?.exampleFormat) {
        throw Object.assign(new Error('College registration data not found for this payment order.'), { statusCode: 400 });
    }

    const compiled = compileSafePattern(collegeData.rollNumberPattern);
    if (!compiled || !compiled.test(collegeData.exampleFormat)) {
        if (claimedOrder) {
            await PaymentOrder.updateOne(
                { _id: claimedOrder._id },
                { $set: { status: 'failed', failureReason: 'College pattern validation failed.' } }
            );
        }
        throw Object.assign(new Error('College data validation failed after payment.'), { statusCode: 400 });
    }

    const escapedName = escapeRegex(collegeData.collegeName.trim());
    const duplicateName = await College.findOne({ name: { $regex: new RegExp(`^${escapedName}$`, 'i') } });
    if (duplicateName) {
        if (duplicateName.razorpayOrderId === orderId) {
            return duplicateName;
        }
        if (claimedOrder) {
            await PaymentOrder.updateOne(
                { _id: claimedOrder._id },
                { $set: { status: 'failed', failureReason: 'Duplicate college name.' } }
            );
        }
        throw Object.assign(new Error('A college with this name is already registered.'), { statusCode: 400 });
    }

    const feePaidUntil = new Date();
    feePaidUntil.setFullYear(feePaidUntil.getFullYear() + 1);

    let college;
    try {
        college = await College.create({
            name: collegeData.collegeName.trim(),
            rollNumberPattern: collegeData.rollNumberPattern,
            exampleFormat: collegeData.exampleFormat,
            patternDescription: collegeData.patternDescription || '',
            registrantEmail: collegeData.registrantEmail || '',
            isActive: true,
            feesPaid: true,
            feePaidUntil,
            subscriptionStatus: 'Active',
            subscriptionExpiry: feePaidUntil,
            subscriptionHistory: [{
                plan: 'Standard',
                amount: PLATFORM_FEE_INR,
                status: 'Paid',
                paymentDate: new Date(),
                notes: `Razorpay payment ${paymentId}`,
            }],
            razorpayOrderId: orderId,
            razorpayPaymentId: paymentId,
        });
    } catch (err) {
        if (err?.code === 11000) {
            const raced = await College.findOne({ razorpayOrderId: orderId });
            if (raced) return raced;
        }
        if (claimedOrder) {
            await PaymentOrder.updateOne(
                { _id: claimedOrder._id },
                { $set: { status: 'failed', failureReason: err.message } }
            );
        }
        throw err;
    }

    if (orderRecord) {
        await PaymentOrder.updateOne(
            { _id: orderRecord._id },
            {
                $set: {
                    status: 'paid',
                    paymentId,
                    collegeId: college._id,
                    processedAt: new Date(),
                    failureReason: '',
                },
            }
        );
    }

    return college;
};

/**
 * Verify Razorpay client callback signature and idempotently register the college.
 */
const verifyPaymentAndRegister = async (data) => {
    if (!rzpConfig.keySecret) {
        throw Object.assign(new Error('Razorpay is not configured'), { statusCode: 500 });
    }

    const {
        razorpay_order_id, razorpay_payment_id, razorpay_signature,
        collegeName, rollNumberPattern, exampleFormat,
        patternDescription, registrantEmail,
    } = data;

    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
        throw Object.assign(new Error('Missing Razorpay payment verification fields.'), { statusCode: 400 });
    }

    const body = `${razorpay_order_id}|${razorpay_payment_id}`;
    const expectedSignature = crypto
        .createHmac('sha256', rzpConfig.keySecret)
        .update(body)
        .digest('hex');

    const expectedBuf = Buffer.from(expectedSignature, 'utf8');
    const actualBuf = Buffer.from(String(razorpay_signature), 'utf8');
    if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
        throw Object.assign(new Error('Payment verification failed. Invalid signature.'), { statusCode: 400 });
    }

    return provisionCollegeForOrder({
        orderId: razorpay_order_id,
        paymentId: razorpay_payment_id,
        fallbackCollegeData: collegeName
            ? {
                collegeName,
                rollNumberPattern,
                exampleFormat,
                patternDescription,
                registrantEmail,
            }
            : null,
    });
};

/**
 * Verify Razorpay webhook HMAC-SHA256 signature against the raw request body.
 */
const verifyWebhookSignature = (rawBody, signature) => {
    const webhookSecret = rzpConfig.webhookSecret || process.env.RAZORPAY_WEBHOOK_SECRET;
    if (!webhookSecret) {
        throw Object.assign(new Error('Razorpay webhook secret is not configured.'), { statusCode: 500 });
    }
    if (!signature || typeof signature !== 'string') {
        throw Object.assign(new Error('Missing Razorpay webhook signature.'), { statusCode: 400 });
    }
    if (!rawBody || (!Buffer.isBuffer(rawBody) && typeof rawBody !== 'string')) {
        throw Object.assign(new Error('Raw webhook payload is required for signature verification.'), { statusCode: 400 });
    }

    const expectedSignature = crypto
        .createHmac('sha256', webhookSecret)
        .update(rawBody)
        .digest('hex');

    const expectedBuf = Buffer.from(expectedSignature, 'utf8');
    const actualBuf = Buffer.from(signature.trim(), 'utf8');
    if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
        throw Object.assign(new Error('Invalid Razorpay webhook signature.'), { statusCode: 400 });
    }
};

/**
 * Process verified Razorpay webhook events idempotently.
 */
const handleWebhookEvent = async (rawBody, signature) => {
    verifyWebhookSignature(rawBody, signature);

    let payload;
    try {
        const text = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
        payload = JSON.parse(text);
    } catch {
        throw Object.assign(new Error('Invalid webhook JSON payload.'), { statusCode: 400 });
    }

    const event = payload?.event;
    const paymentEntity = payload?.payload?.payment?.entity;
    const orderEntity = payload?.payload?.order?.entity;

    if (event === 'payment.captured' || event === 'order.paid') {
        const orderId = paymentEntity?.order_id || orderEntity?.id;
        const paymentId = paymentEntity?.id || `order_paid_${orderId}`;
        if (!orderId) {
            throw Object.assign(new Error('Webhook payload missing order ID.'), { statusCode: 400 });
        }

        const college = await provisionCollegeForOrder({ orderId, paymentId });
        return {
            handled: true,
            event,
            orderId,
            paymentId,
            collegeId: college._id,
        };
    }

    if (event === 'payment.failed') {
        const orderId = paymentEntity?.order_id;
        const paymentId = paymentEntity?.id || null;
        const failureReason =
            paymentEntity?.error_description ||
            paymentEntity?.error_reason ||
            'Payment failed';

        if (orderId) {
            await PaymentOrder.updateOne(
                { orderId, status: { $in: ['created', 'processing'] } },
                {
                    $set: {
                        status: 'failed',
                        paymentId,
                        failureReason,
                    },
                }
            );
        }

        return {
            handled: true,
            event,
            orderId: orderId || null,
            status: 'failed',
        };
    }

    return {
        handled: false,
        event: event || 'unknown',
    };
};

module.exports = {
    createOrder,
    provisionCollegeForOrder,
    verifyPaymentAndRegister,
    verifyWebhookSignature,
    handleWebhookEvent,
};
