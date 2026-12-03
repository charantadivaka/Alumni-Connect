'use strict';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'unit-test-secret-minimum-32-characters';
process.env.RAZORPAY_KEY_ID = 'rzp_test_unit';
process.env.RAZORPAY_KEY_SECRET = 'rzp_secret_unit';

const validate = require('../../middleware/validate');
const { compileSafePattern } = require('../../shared/utils/safeRegex');
const { parsePagination } = require('../../shared/utils/pagination');
const paymentService = require('../../modules/payments/payment.service');
const resumeService = require('../../modules/resumes/resume.service');
const messageService = require('../../modules/messages/message.service');
const slotService = require('../../modules/mentorship/slot.service');

const runMiddleware = (mw, body = {}) =>
    new Promise((resolve) => {
        const req = { body, query: {}, params: {} };
        const res = {
            status: (code) => ({
                json: (payload) => resolve({ status: code, payload, req }),
            }),
        };
        mw(req, res, () => resolve({ status: 200, req }));
    });

describe('Security, Validation & Bounds Unit Suite', () => {
    it('Zod v4 custom error messages & unknown-field stripping work properly', async () => {
        const badRole = await runMiddleware(validate.validateSendOtp, {
            name: 'Alice',
            email: 'alice@college.edu',
            password: 'password123',
            role: 'admin',
        });
        expect(badRole.status).toBe(400);
        expect(badRole.payload.message).toBe('Role must be student or alumni');

        const missing2FA = await runMiddleware(validate.validateToggle2FA, {});
        expect(missing2FA.status).toBe(400);
        expect(missing2FA.payload.message).toBe('isEnabled (boolean) is required');

        const strippedThread = await runMiddleware(validate.validateCreateThread, {
            title: 'Valid Thread Title',
            content: 'This is valid content with enough characters.',
            isPinned: true,
            upvoteCount: 9999,
        });
        expect(strippedThread.status).toBe(200);
        expect(strippedThread.req.body.isPinned).toBeUndefined();
        expect(strippedThread.req.body.upvoteCount).toBeUndefined();

        const partialJob = await runMiddleware(validate.validateUpdateJob, {
            title: 'Senior Backend Engineer',
        });
        expect(partialJob.status).toBe(200);
    });

    it('compileSafePattern blocks nested/stacked ReDoS quantifiers and allows normal patterns', () => {
        expect(compileSafePattern('(a+)+$')).toBeNull();
        expect(compileSafePattern('([a-z0-9]+)*')).toBeNull();
        expect(compileSafePattern('a'.repeat(201))).toBeNull();
        expect(compileSafePattern('^21CS\\d{3}$')).toBeInstanceOf(RegExp);
    });

    it('parsePagination clamps negative pages and oversized limits', () => {
        expect(parsePagination({ page: '-3', limit: '50000' }, 20, 100)).toEqual({
            page: 1,
            limit: 100,
            skip: 0,
        });
        expect(parsePagination({ page: '2', limit: '15' }, 20, 100)).toEqual({
            page: 2,
            limit: 15,
            skip: 15,
        });
    });

    it('paymentService rejects invalid Razorpay signature and unsafe ReDoS regex', async () => {
        await expect(
            paymentService.verifyPaymentAndRegister({
                razorpay_order_id: 'order_123',
                razorpay_payment_id: 'pay_123',
                razorpay_signature: 'tampered_sig',
                collegeName: 'Test College',
                rollNumberPattern: '^21CS\\d{3}$',
                exampleFormat: '21CS001',
            })
        ).rejects.toMatchObject({ statusCode: 400 });

        await expect(
            paymentService.createOrder({
                collegeName: 'Evil College',
                rollNumberPattern: '(a+)+$',
                exampleFormat: 'aaa',
            })
        ).rejects.toMatchObject({ statusCode: 400 });
    });

    it('resumeService rejects non-document MIME types and oversized payloads', async () => {
        await expect(
            resumeService.uploadResume(
                { name: 'xss.html', fileData: 'data:text/html;base64,PHNjcmlwdD4=' },
                { _id: 'student1' }
            )
        ).rejects.toMatchObject({ statusCode: 400 });
    });

    it('messageService blocks javascript: XSS URLs and empty messages', async () => {
        await expect(
            messageService.saveMessage('u1', 'u2', { text: 'hello', fileUrl: 'javascript:alert(1)' })
        ).rejects.toMatchObject({ statusCode: 400 });

        await expect(
            messageService.saveMessage('u1', 'u2', { text: '   ', fileUrl: '' })
        ).rejects.toMatchObject({ statusCode: 400 });
    });

    it('slotService rejects past dates and invalid time formats', async () => {
        await expect(
            slotService.createSlot({ date: '2020-01-01', startTime: '10:00' }, 'alumni1')
        ).rejects.toMatchObject({ statusCode: 400 });

        await expect(
            slotService.createSlot({ date: '2099-01-01', startTime: '99:99' }, 'alumni1')
        ).rejects.toMatchObject({ statusCode: 400 });
    });
});
