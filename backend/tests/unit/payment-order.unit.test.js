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
const { sendCollegeAdminWelcomeEmail } = require('../../utils/emailService');
const paymentService = require('../../modules/payments/payment.service');

describe('PaymentOrder & Idempotent College Provisioning Unit Suite', () => {
    const signPayment = (orderId, paymentId) =>
        crypto
            .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
            .update(`${orderId}|${paymentId}`)
            .digest('hex');

    beforeEach(() => {
        jest.clearAllMocks();
        College.exists.mockResolvedValue(null);
        User.findOne.mockReturnValue({ select: jest.fn().mockResolvedValue(null) });
        PasswordReset.deleteMany.mockResolvedValue({ deletedCount: 0 });
        PasswordReset.create.mockResolvedValue({ _id: 'pr_1' });
        AuditLog.create.mockResolvedValue({ _id: 'al_1' });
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
            amount: 5000000,
            currency: 'INR',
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
            collegeCode: 'CLG-TEST99',
            registrantEmail: 'admin@stanford.edu',
            feePaidUntil: new Date(),
        };
        College.create.mockResolvedValue(createdCollege);
        User.findOne.mockResolvedValueOnce(null); // no existing college_admin yet
        User.create.mockResolvedValue({
            _id: 'u_sub_1',
            name: 'Stanford Test Admin',
            email: 'admin@stanford.edu',
            role: 'college_admin',
            collegeLoginId: 'CLG-TEST99',
        });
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
                collegeCode: expect.stringMatching(/^CLG-[A-Z0-9]{6}$/),
                razorpayOrderId: 'order_fresh',
                razorpayPaymentId: 'pay_fresh',
                feesPaid: true,
                subscriptionStatus: 'Active',
            })
        );
        expect(User.create).toHaveBeenCalledWith(
            expect.objectContaining({
                email: 'admin@stanford.edu',
                role: 'college_admin',
                college: 'col_new',
                mustChangePassword: true,
            })
        );
        expect(PasswordReset.create).toHaveBeenCalledTimes(1);
        expect(sendCollegeAdminWelcomeEmail).toHaveBeenCalledWith(
            'admin@stanford.edu',
            'Stanford Test',
            'CLG-TEST99',
            expect.stringContaining('/reset-password?token='),
            expect.stringContaining('/college-admin/login')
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

    it('createOrder blocks concurrent in-progress orders and verify rejects missing order or underpaid amount (HIGH-09, MED-08)', async () => {
        College.findOne.mockResolvedValue(null);
        PaymentOrder.findOne.mockResolvedValueOnce({ orderId: 'order_active', status: 'created' });

        await expect(
            paymentService.createOrder({
                collegeName: 'MIT Test',
                rollNumberPattern: '^21CS\\d{3}$',
                exampleFormat: '21CS001',
                registrantEmail: 'dean@mit.edu',
            })
        ).rejects.toMatchObject({ statusCode: 409 });

        // Duplicate registrant email must be rejected before creating an order
        User.findOne.mockReturnValueOnce({ select: jest.fn().mockResolvedValue({ _id: 'u_existing' }) });
        await expect(
            paymentService.createOrder({
                collegeName: 'MIT New',
                rollNumberPattern: '^21CS\\d{3}$',
                exampleFormat: '21CS001',
                registrantEmail: 'taken@mit.edu',
            })
        ).rejects.toMatchObject({ statusCode: 400 });

        // Missing PaymentOrder must fail even if client sends fallback college fields in body
        PaymentOrder.findOneAndUpdate.mockResolvedValueOnce(null);
        PaymentOrder.findOne.mockResolvedValueOnce(null);
        const sigMissing = signPayment('order_missing', 'pay_missing');
        await expect(
            paymentService.verifyPaymentAndRegister({
                razorpay_order_id: 'order_missing',
                razorpay_payment_id: 'pay_missing',
                razorpay_signature: sigMissing,
                collegeName: 'Spoofed College',
                rollNumberPattern: '^SP\\d{3}$',
                exampleFormat: 'SP001',
            })
        ).rejects.toMatchObject({ statusCode: 404 });

        // Underpaid stored PaymentOrder must fail and mark order failed
        PaymentOrder.findOneAndUpdate.mockResolvedValueOnce({
            _id: 'po_low',
            orderId: 'order_low',
            amount: 100,
            currency: 'INR',
            collegeData: { collegeName: 'Low Fee', rollNumberPattern: '^LF\\d+$', exampleFormat: 'LF1' },
        });
        const sigLow = signPayment('order_low', 'pay_low');
        await expect(
            paymentService.verifyPaymentAndRegister({
                razorpay_order_id: 'order_low',
                razorpay_payment_id: 'pay_low',
                razorpay_signature: sigLow,
            })
        ).rejects.toMatchObject({ statusCode: 400 });
        expect(PaymentOrder.updateOne).toHaveBeenCalledWith(
            { _id: 'po_low' },
            expect.objectContaining({ $set: expect.objectContaining({ status: 'failed' }) })
        );
    });

    it('provisionCollegeSubAdmin is idempotent when a college_admin already exists', async () => {
        const existingSubAdmin = { _id: 'u_sub_existing', role: 'college_admin' };
        User.findOne.mockResolvedValueOnce(existingSubAdmin);

        const result = await paymentService.provisionCollegeSubAdmin(
            { _id: 'col_1', name: 'MIT', collegeCode: 'CLG-MIT234', registrantEmail: 'dean@mit.edu' },
            'dean@mit.edu',
            'pay_replay'
        );

        expect(result).toBe(existingSubAdmin);
        expect(User.create).not.toHaveBeenCalled();
        expect(sendCollegeAdminWelcomeEmail).not.toHaveBeenCalled();
    });

    it('H-08: provisionCollegeForOrder retries missing college_admin provisioning on fast-path replay', async () => {
        const existingCollege = {
            _id: 'col_retry',
            name: 'Retry College',
            collegeCode: 'CLG-RETRY1',
            registrantEmail: 'admin@retry.edu',
            razorpayOrderId: 'order_retry',
        };
        College.findOne.mockResolvedValueOnce(existingCollege);
        // Fast-path check returns null (no sub-admin), then provisionCollegeSubAdmin check also returns null
        User.findOne
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(null);
        User.create.mockResolvedValueOnce({
            _id: 'u_sub_retry',
            name: 'Retry College Admin',
            email: 'admin@retry.edu',
            role: 'college_admin',
            collegeLoginId: 'CLG-RETRY1',
        });
        PaymentOrder.updateOne.mockResolvedValue({ modifiedCount: 1 });

        const result = await paymentService.provisionCollegeForOrder({
            orderId: 'order_retry',
            paymentId: 'pay_retry',
        });

        expect(result).toBe(existingCollege);
        expect(User.create).toHaveBeenCalledWith(
            expect.objectContaining({
                email: 'admin@retry.edu',
                role: 'college_admin',
                college: 'col_retry',
            })
        );
        expect(PaymentOrder.updateOne).toHaveBeenCalledWith(
            { orderId: 'order_retry', subAdminProvisioned: false },
            { $set: { subAdminProvisioned: true, subAdminProvisionError: '' } }
        );
    });
});
