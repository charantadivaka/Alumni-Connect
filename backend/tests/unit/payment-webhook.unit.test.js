'use strict';

const crypto = require('crypto');

process.env.RAZORPAY_KEY_ID = 'rzp_test_unit';
process.env.RAZORPAY_KEY_SECRET = 'rzp_secret_unit';
process.env.RAZORPAY_WEBHOOK_SECRET = 'rzp_webhook_secret_unit';

jest.mock('razorpay', () => jest.fn().mockImplementation(() => ({ orders: { create: jest.fn() } })));
jest.mock('../../models/College');
jest.mock('../../models/PaymentOrder');
jest.mock('../../models/User');
jest.mock('../../models/PasswordReset');
jest.mock('../../models/AuditLog');
jest.mock('../../utils/emailService', () => ({
    sendCollegeAdminWelcomeEmail: jest.fn().mockResolvedValue(undefined),
}));

const College = require('../../models/College');
const PaymentOrder = require('../../models/PaymentOrder');
const User = require('../../models/User');
const PasswordReset = require('../../models/PasswordReset');
const AuditLog = require('../../models/AuditLog');
const paymentService = require('../../modules/payments/payment.service');
const paymentController = require('../../modules/payments/payment.controller');

const signWebhook = (rawBuf, secret = process.env.RAZORPAY_WEBHOOK_SECRET) =>
    crypto.createHmac('sha256', secret).update(rawBuf).digest('hex');

describe('Razorpay Webhook & Signature Verification Unit Suite', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        College.exists.mockResolvedValue(null);
        User.findOne.mockResolvedValue(null);
        User.create.mockResolvedValue({ _id: 'u_wh_sub', name: 'Webhook Institute Admin', email: 'ops@wi.edu', role: 'college_admin' });
        PasswordReset.deleteMany.mockResolvedValue({ deletedCount: 0 });
        PasswordReset.create.mockResolvedValue({ _id: 'pr_wh' });
        AuditLog.create.mockResolvedValue({ _id: 'al_wh' });
    });

    it('rejects missing or tampered webhook signatures', async () => {
        const raw = Buffer.from(JSON.stringify({ event: 'payment.captured', payload: {} }));

        await expect(paymentService.handleWebhookEvent(raw, '')).rejects.toMatchObject({ statusCode: 400 });
        await expect(paymentService.handleWebhookEvent(raw, 'bad_signature')).rejects.toMatchObject({ statusCode: 400 });
        await expect(paymentService.handleWebhookEvent(raw, signWebhook(raw, 'wrong_secret'))).rejects.toMatchObject({ statusCode: 400 });
    });

    it('provisions college on valid payment.captured webhook and handles duplicate replays idempotently', async () => {
        const eventBody = {
            event: 'payment.captured',
            payload: {
                payment: {
                    entity: {
                        id: 'pay_wh_1',
                        order_id: 'order_wh_1',
                        amount: 5000000,
                        currency: 'INR',
                        status: 'captured',
                    },
                },
            },
        };
        const raw = Buffer.from(JSON.stringify(eventBody));
        const sig = signWebhook(raw);

        // First webhook delivery -> creates college from stored PaymentOrder
        College.findOne
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(null);
        PaymentOrder.findOneAndUpdate.mockResolvedValue({
            _id: 'po_wh_1',
            orderId: 'order_wh_1',
            amount: 5000000,
            currency: 'INR',
            status: 'processing',
            collegeData: {
                collegeName: 'Webhook Institute',
                rollNumberPattern: '^WI\\d{4}$',
                exampleFormat: 'WI2026',
                patternDescription: 'WI format',
                registrantEmail: 'ops@wi.edu',
            },
        });
        const createdCollege = {
            _id: 'col_wh_1',
            name: 'Webhook Institute',
            collegeCode: 'CLG-WH2345',
            registrantEmail: 'ops@wi.edu',
            razorpayOrderId: 'order_wh_1',
        };
        College.create.mockResolvedValueOnce(createdCollege);
        PaymentOrder.updateOne.mockResolvedValue({ modifiedCount: 1 });

        const first = await paymentService.handleWebhookEvent(raw, sig);
        expect(first).toMatchObject({
            handled: true,
            event: 'payment.captured',
            orderId: 'order_wh_1',
            paymentId: 'pay_wh_1',
            collegeId: 'col_wh_1',
        });
        expect(College.create).toHaveBeenCalledTimes(1);

        // Duplicate webhook replay -> fast-path returns existing college without second create
        College.findOne.mockResolvedValueOnce(createdCollege);
        const replay = await paymentService.handleWebhookEvent(raw, sig);
        expect(replay).toMatchObject({
            handled: true,
            orderId: 'order_wh_1',
            collegeId: 'col_wh_1',
        });
        expect(College.create).toHaveBeenCalledTimes(1);
    });

    it('marks PaymentOrder as failed on payment.failed webhook without touching paid orders', async () => {
        const raw = Buffer.from(JSON.stringify({
            event: 'payment.failed',
            payload: {
                payment: {
                    entity: {
                        id: 'pay_fail_1',
                        order_id: 'order_fail_1',
                        error_description: 'Insufficient funds',
                    },
                },
            },
        }));
        PaymentOrder.updateOne.mockResolvedValue({ modifiedCount: 1 });

        const res = await paymentService.handleWebhookEvent(raw, signWebhook(raw));
        expect(res).toEqual({
            handled: true,
            event: 'payment.failed',
            orderId: 'order_fail_1',
            status: 'failed',
        });
        expect(PaymentOrder.updateOne).toHaveBeenCalledWith(
            { orderId: 'order_fail_1', status: { $in: ['created', 'processing'] } },
            {
                $set: {
                    status: 'failed',
                    paymentId: 'pay_fail_1',
                    failureReason: 'Insufficient funds',
                },
            }
        );
    });

    it('controller handleWebhook forwards raw body and x-razorpay-signature and acknowledges unhandled events', async () => {
        const raw = Buffer.from(JSON.stringify({ event: 'refund.created', payload: {} }));
        const req = {
            body: raw,
            headers: { 'x-razorpay-signature': signWebhook(raw) },
        };
        const res = {
            status: jest.fn().mockReturnThis(),
            json: jest.fn().mockReturnThis(),
        };
        const next = jest.fn();

        await paymentController.handleWebhook(req, res, next);
        expect(next).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(200);
        expect(res.json).toHaveBeenCalledWith(
            expect.objectContaining({
                success: true,
                data: { handled: false, event: 'refund.created' },
            })
        );
    });

    it('rejects webhooks with insufficient amount, non-INR currency, or non-captured status (HIGH-09)', async () => {
        const cases = [
            { id: 'p1', order_id: 'o1', amount: 1000, currency: 'INR', status: 'captured' },
            { id: 'p2', order_id: 'o2', amount: 5000000, currency: 'USD', status: 'captured' },
            { id: 'p3', order_id: 'o3', amount: 5000000, currency: 'INR', status: 'authorized' },
        ];

        for (const entity of cases) {
            const raw = Buffer.from(JSON.stringify({
                event: 'payment.captured',
                payload: { payment: { entity } },
            }));
            await expect(
                paymentService.handleWebhookEvent(raw, signWebhook(raw))
            ).rejects.toMatchObject({ statusCode: 400 });
        }
        expect(College.create).not.toHaveBeenCalled();
    });
});
