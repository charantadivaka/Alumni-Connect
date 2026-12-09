'use strict';

const crypto = require('crypto');

process.env.RAZORPAY_KEY_ID = 'rzp_test_unit';
process.env.RAZORPAY_KEY_SECRET = 'rzp_secret_unit';

const mockOrdersCreate = jest.fn();
jest.mock('razorpay', () => {
    return jest.fn().mockImplementation(() => ({
        orders: { create: mockOrdersCreate },
    }));
});

jest.mock('../../models/College');
jest.mock('../../models/PaymentOrder');

const College = require('../../models/College');
const PaymentOrder = require('../../models/PaymentOrder');
const paymentService = require('../../modules/payments/payment.service');

describe('PaymentOrder & Idempotent College Provisioning Unit Suite', () => {
    const signPayment = (orderId, paymentId) =>
        crypto
            .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
            .update(`${orderId}|${paymentId}`)
            .digest('hex');

    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('createOrder creates Razorpay order and persists PaymentOrder metadata', async () => {
        College.findOne.mockResolvedValue(null);
        mockOrdersCreate.mockResolvedValue({
            id: 'order_abc123',
            amount: 5000000,
            currency: 'INR',
        });
        PaymentOrder.create.mockResolvedValue({ orderId: 'order_abc123' });

        const res = await paymentService.createOrder({
            collegeName: 'MIT Test',
            rollNumberPattern: '^21CS\\d{3}$',
            exampleFormat: '21CS001',
            patternDescription: 'CS batch',
            registrantEmail: 'dean@mit.edu',
        });

        expect(res).toEqual({
            orderId: 'order_abc123',
            amount: 5000000,
            currency: 'INR',
            keyId: 'rzp_test_unit',
        });
        expect(PaymentOrder.create).toHaveBeenCalledWith(
            expect.objectContaining({
                orderId: 'order_abc123',
                status: 'created',
                collegeData: expect.objectContaining({
                    collegeName: 'MIT Test',
                    rollNumberPattern: '^21CS\\d{3}$',
                    exampleFormat: '21CS001',
                }),
            })
        );
    });

    it('provisionCollegeForOrder returns existing college idempotently when already provisioned', async () => {
        const existingCollege = { _id: 'col_existing', name: 'MIT Test', razorpayOrderId: 'order_dup' };
        College.findOne.mockResolvedValueOnce(existingCollege);
        PaymentOrder.updateOne.mockResolvedValue({ modifiedCount: 1 });

        const result = await paymentService.provisionCollegeForOrder({
            orderId: 'order_dup',
            paymentId: 'pay_dup',
        });

        expect(result).toBe(existingCollege);
        expect(College.create).not.toHaveBeenCalled();
        expect(PaymentOrder.updateOne).toHaveBeenCalledWith(
            { orderId: 'order_dup', status: { $ne: 'paid' } },
            expect.objectContaining({
                $set: expect.objectContaining({
                    status: 'paid',
                    paymentId: 'pay_dup',
                    collegeId: 'col_existing',
                }),
            })
        );
    });

    it('verifyPaymentAndRegister provisions college from stored PaymentOrder and marks order paid', async () => {
        College.findOne
            .mockResolvedValueOnce(null) // fast-path razorpayOrderId check
            .mockResolvedValueOnce(null); // duplicate name check

        PaymentOrder.findOneAndUpdate.mockResolvedValue({
            _id: 'po_1',
            orderId: 'order_fresh',
            status: 'processing',
            collegeData: {
                collegeName: 'Stanford Test',
                rollNumberPattern: '^ST\\d{4}$',
                exampleFormat: 'ST2026',
                patternDescription: 'ST format',
                registrantEmail: 'admin@stanford.edu',
            },
        });

        const createdCollege = {
            _id: 'col_new',
            name: 'Stanford Test',
            feePaidUntil: new Date(),
        };
        College.create.mockResolvedValue(createdCollege);
        PaymentOrder.updateOne.mockResolvedValue({ modifiedCount: 1 });

        const sig = signPayment('order_fresh', 'pay_fresh');
        const result = await paymentService.verifyPaymentAndRegister({
            razorpay_order_id: 'order_fresh',
            razorpay_payment_id: 'pay_fresh',
            razorpay_signature: sig,
        });

        expect(result).toBe(createdCollege);
        expect(College.create).toHaveBeenCalledWith(
            expect.objectContaining({
                name: 'Stanford Test',
                razorpayOrderId: 'order_fresh',
                razorpayPaymentId: 'pay_fresh',
                feesPaid: true,
                subscriptionStatus: 'Active',
            })
        );
        expect(PaymentOrder.updateOne).toHaveBeenCalledWith(
            { _id: 'po_1' },
            expect.objectContaining({
                $set: expect.objectContaining({
                    status: 'paid',
                    paymentId: 'pay_fresh',
                    collegeId: 'col_new',
                }),
            })
        );
    });
});
