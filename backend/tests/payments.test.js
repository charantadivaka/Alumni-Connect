'use strict';

process.env.RAZORPAY_KEY_ID = process.env.RAZORPAY_KEY_ID || 'rzp_test_key123';
process.env.RAZORPAY_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET || 'rzp_test_secret_for_integration';
process.env.RAZORPAY_WEBHOOK_SECRET = process.env.RAZORPAY_WEBHOOK_SECRET || 'rzp_webhook_secret_for_integration';

const crypto = require('crypto');
const request = require('supertest');
const express = require('express');
const College = require('../models/College');
const PaymentOrder = require('../models/PaymentOrder');

// Mock only the external Razorpay SDK HTTP calls while running real service/DB/HMAC logic
const mockOrdersCreate = jest.fn();
const mockPaymentsFetch = jest.fn();

jest.mock('razorpay', () => jest.fn().mockImplementation(() => ({
    orders: { create: mockOrdersCreate },
    payments: { fetch: mockPaymentsFetch },
})));

const paymentRoutes = require('../modules/payments/payment.routes');
const paymentController = require('../modules/payments/payment.controller');

const app = express();
app.post('/api/payments/webhook', express.raw({ type: 'application/json' }), paymentController.handleWebhook);
app.use(express.json());
app.use('/api/payments', paymentRoutes);
app.use(require('../middleware/errorMiddleware').errorHandler);

describe('Payments API Integration Tests (/api/payments & webhook)', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('validates create-order inputs and rejects unsafe regex patterns', async () => {
        const res = await request(app)
            .post('/api/payments/create-order')
            .send({ collegeName: 'Missing Fields' });
        expect(res.status).toBe(400);

        const badRegex = await request(app)
            .post('/api/payments/create-order')
            .send({
                collegeName: 'Bad Regex Tech',
                rollNumberPattern: '(a+)+$',
                exampleFormat: 'aaa',
            });
        expect(badRegex.status).toBe(400);
    });

    it('creates order, verifies HMAC signature idempotently, and handles signed webhooks safely', async () => {
        mockOrdersCreate.mockResolvedValue({
            id: 'order_int_001',
            amount: 5000000,
            currency: 'INR',
        });

        const orderRes = await request(app)
            .post('/api/payments/create-order')
            .send({
                collegeName: 'Razorpay State Univ',
                rollNumberPattern: '^RSU\\d{3}$',
                exampleFormat: 'RSU101',
                patternDescription: 'RSU followed by 3 digits',
                registrantEmail: 'dean@rsu.edu',
            });
        expect(orderRes.status).toBe(200);
        expect(orderRes.body.data.orderId).toBe('order_int_001');

        const storedOrder = await PaymentOrder.findOne({ orderId: 'order_int_001' });
        expect(storedOrder).not.toBeNull();
        expect(storedOrder.status).toBe('created');

        // Reject tampered /verify signature
        const badVerify = await request(app)
            .post('/api/payments/verify')
            .send({
                razorpay_order_id: 'order_int_001',
                razorpay_payment_id: 'pay_int_001',
                razorpay_signature: 'invalid_signature',
            });
        expect(badVerify.status).toBe(400);

        mockPaymentsFetch.mockResolvedValue({
            id: 'pay_int_001',
            order_id: 'order_int_001',
            amount: 5000000,
            currency: 'INR',
            status: 'captured',
        });

        const sig = crypto
            .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
            .update('order_int_001|pay_int_001')
            .digest('hex');

        const verifyRes = await request(app)
            .post('/api/payments/verify')
            .send({
                razorpay_order_id: 'order_int_001',
                razorpay_payment_id: 'pay_int_001',
                razorpay_signature: sig,
            });
        expect(verifyRes.status).toBe(201);
        expect(verifyRes.body.data.name).toBe('Razorpay State Univ');

        // Replay via payment.captured webhook with valid raw HMAC — must stay idempotent
        const webhookPayload = JSON.stringify({
            event: 'payment.captured',
            payload: {
                payment: {
                    entity: {
                        id: 'pay_int_001',
                        order_id: 'order_int_001',
                        amount: 5000000,
                        currency: 'INR',
                        status: 'captured',
                    },
                },
            },
        });
        const webhookSig = crypto
            .createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET)
            .update(webhookPayload)
            .digest('hex');

        const webhookRes = await request(app)
            .post('/api/payments/webhook')
            .set('Content-Type', 'application/json')
            .set('x-razorpay-signature', webhookSig)
            .send(webhookPayload);
        expect(webhookRes.status).toBe(200);
        expect(await College.countDocuments({ razorpayOrderId: 'order_int_001' })).toBe(1);

        // Invalid webhook signature must be rejected
        const badWebhook = await request(app)
            .post('/api/payments/webhook')
            .set('Content-Type', 'application/json')
            .set('x-razorpay-signature', 'bad_sig')
            .send(webhookPayload);
        expect(badWebhook.status).toBe(400);
    });
});
