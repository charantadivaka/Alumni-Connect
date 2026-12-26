'use strict';

const jwt = require('jsonwebtoken');

jest.mock('jsonwebtoken');
jest.mock('../../models/User');
jest.mock('../../models/College');
jest.mock('../../config/redis', () => ({
    getRedisClient: () => ({ isDummy: true }),
    invalidatePattern: jest.fn().mockResolvedValue(null),
    cacheMiddleware: () => (req, res, next) => next(),
}));

const User = require('../../models/User');
const College = require('../../models/College');
const { protect, roleCheck } = require('../../middleware/authMiddleware');
const { errorHandler } = require('../../middleware/errorMiddleware');
const { ConflictError } = require('../../shared/utils/AppError');

const mockRes = () => {
    const res = { statusCode: 200 };
    res.status = jest.fn().mockImplementation((code) => {
        res.statusCode = code;
        return res;
    });
    res.json = jest.fn().mockReturnValue(res);
    return res;
};

describe('Middleware Unit Suite', () => {
    const next = jest.fn();

    beforeEach(() => {
        jest.clearAllMocks();
        process.env.JWT_SECRET = 'test-secret-key-at-least-32-characters-long';
    });

    it('rejects requests without token (401)', async () => {
        const req = { headers: {}, cookies: {} };
        const res = mockRes();
        await protect(req, res, next);
        expect(res.status).toHaveBeenCalledWith(401);
        expect(next).not.toHaveBeenCalled();
    });

    it('rejects tokens issued before passwordChangedAt (401)', async () => {
        const req = { headers: { authorization: 'Bearer tok' }, cookies: {} };
        const res = mockRes();
        jwt.verify.mockReturnValue({ id: 'u1', iat: 1000 });
        User.findById.mockReturnValue({
            select: jest.fn().mockResolvedValue({
                _id: 'u1',
                role: 'alumni',
                isSuspended: false,
                passwordChangedAt: new Date(2000 * 1000),
            }),
        });

        await protect(req, res, next);
        expect(res.status).toHaveBeenCalledWith(401);
        expect(res.json).toHaveBeenCalledWith({
            message: 'Session expired. Please log in again.',
        });
        expect(next).not.toHaveBeenCalled();
    });

    it('blocks student when college subscription is not Active (403)', async () => {
        const req = {
            headers: { authorization: 'Bearer tok' },
            cookies: {},
            originalUrl: '/api/jobs',
        };
        const res = mockRes();
        jwt.verify.mockReturnValue({ id: 's1', iat: 5000 });
        User.findById.mockReturnValue({
            select: jest.fn().mockResolvedValue({
                _id: 's1',
                role: 'student',
                college: 'col1',
                isSuspended: false,
            }),
        });
        College.findById.mockReturnValue({
            select: jest.fn().mockReturnValue({
                lean: jest.fn().mockResolvedValue({ subscriptionStatus: 'Expired', name: 'Test U' }),
            }),
        });

        await protect(req, res, next);
        expect(res.status).toHaveBeenCalledWith(403);
        expect(res.json).toHaveBeenCalledWith({
            message: 'College subscription is not active.',
            code: 'COLLEGE_SUBSCRIPTION_EXPIRED',
        });
        expect(next).not.toHaveBeenCalled();
    });

    it('allows /api/auth/me even when student college subscription is Expired', async () => {
        const req = {
            headers: { authorization: 'Bearer tok' },
            cookies: {},
            originalUrl: '/api/auth/me',
        };
        const res = mockRes();
        const userObj = { _id: 's1', role: 'student', college: 'col1', isSuspended: false };
        jwt.verify.mockReturnValue({ id: 's1', iat: 5000 });
        User.findById.mockReturnValue({
            select: jest.fn().mockResolvedValue(userObj),
        });
        College.findById.mockReturnValue({
            select: jest.fn().mockReturnValue({
                lean: jest.fn().mockResolvedValue({ subscriptionStatus: 'Expired', name: 'Test U' }),
            }),
        });

        await protect(req, res, next);
        expect(next).toHaveBeenCalledTimes(1);
        expect(req.college.subscriptionStatus).toBe('Expired');
    });

    it('rejects ?/api/auth/me query-string bypass and past subscriptionExpiry (HIGH-03)', async () => {
        jwt.verify.mockReturnValue({ id: 's1', iat: 5000 });
        User.findById.mockReturnValue({
            select: jest.fn().mockResolvedValue({ _id: 's1', role: 'student', college: 'col1', isSuspended: false }),
        });

        // Bypass attempt via query string on Expired college
        College.findById.mockReturnValue({
            select: jest.fn().mockReturnValue({
                lean: jest.fn().mockResolvedValue({ subscriptionStatus: 'Expired', isActive: true, name: 'Test U' }),
            }),
        });
        const reqBypass = {
            headers: { authorization: 'Bearer tok' },
            cookies: {},
            originalUrl: '/api/jobs?/api/auth/me',
        };
        const resBypass = mockRes();
        await protect(reqBypass, resBypass, next);
        expect(resBypass.status).toHaveBeenCalledWith(403);
        expect(next).not.toHaveBeenCalled();

        // Active status string but expired date
        College.findById.mockReturnValue({
            select: jest.fn().mockReturnValue({
                lean: jest.fn().mockResolvedValue({
                    subscriptionStatus: 'Active',
                    subscriptionExpiry: new Date(Date.now() - 86_400_000).toISOString(),
                    isActive: true,
                    name: 'Test U',
                }),
            }),
        });
        const reqDateExp = {
            headers: { authorization: 'Bearer tok' },
            cookies: {},
            originalUrl: '/api/jobs',
        };
        const resDateExp = mockRes();
        await protect(reqDateExp, resDateExp, next);
        expect(resDateExp.status).toHaveBeenCalledWith(403);
        expect(next).not.toHaveBeenCalled();
    });

    it('forwards non-JWT database errors in protect to next(err) instead of returning 401 (INFO-03)', async () => {
        const dbErr = new Error('MongoNetworkTimeoutError');
        jwt.verify.mockReturnValue({ id: 'u1', iat: 5000 });
        User.findById.mockReturnValue({
            select: jest.fn().mockRejectedValue(dbErr),
        });
        const req = { headers: { authorization: 'Bearer tok' }, cookies: {} };
        const res = mockRes();
        await protect(req, res, next);
        expect(next).toHaveBeenCalledWith(dbErr);
        expect(res.status).not.toHaveBeenCalledWith(401);
    });

    it('rejects socket-scoped tokens on HTTP REST endpoints (CRIT-05)', async () => {
        jwt.verify.mockReturnValue({ id: 'u1', purpose: 'socket', iat: 5000 });
        const req = { headers: { authorization: 'Bearer socktok' }, cookies: {} };
        const res = mockRes();
        await protect(req, res, next);
        expect(res.status).toHaveBeenCalledWith(401);
        expect(next).not.toHaveBeenCalled();
    });

    it('roleCheck enforces role membership and missing user', () => {
        const res0 = mockRes();
        roleCheck(['admin'])({}, res0, next);
        expect(res0.status).toHaveBeenCalledWith(403);
        expect(next).not.toHaveBeenCalled();

        const res1 = mockRes();
        roleCheck(['admin'])({ user: { role: 'student' } }, res1, next);
        expect(res1.status).toHaveBeenCalledWith(403);

        const res2 = mockRes();
        roleCheck(['alumni', 'admin'])({ user: { role: 'alumni' } }, res2, next);
        expect(next).toHaveBeenCalledTimes(1);
    });

    it('errorHandler converts ConflictError and malformed JSON SyntaxError cleanly', () => {
        const req = { method: 'POST', originalUrl: '/api/test', requestId: 'req-1' };

        const res1 = mockRes();
        errorHandler(new ConflictError('Slot already taken'), req, res1, next);
        expect(res1.status).toHaveBeenCalledWith(409);
        expect(res1.json).toHaveBeenCalledWith(expect.objectContaining({
            success: false,
            message: 'Slot already taken',
            error: expect.objectContaining({ code: 'CONFLICT' }),
        }));

        const res2 = mockRes();
        const jsonErr = Object.assign(new SyntaxError('Unexpected token'), { status: 400, body: '{bad' });
        errorHandler(jsonErr, req, res2, next);
        expect(res2.status).toHaveBeenCalledWith(400);
        expect(res2.json).toHaveBeenCalledWith(expect.objectContaining({
            error: expect.objectContaining({ code: 'INVALID_JSON' }),
        }));
    });

    it('L-04: connectDB retries transient failures with timeout options and exits after maxRetries', async () => {
        const mongoose = require('mongoose');
        const connectDB = require('../../config/db');
        const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
        const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {});

        const connectSpy = jest.spyOn(mongoose, 'connect')
            .mockRejectedValueOnce(new Error('Transient DNS error'))
            .mockResolvedValueOnce({ connection: { host: 'cluster0.test' } });

        await connectDB({ maxRetries: 3, baseDelayMs: 1 });
        expect(connectSpy).toHaveBeenCalledTimes(2);
        expect(connectSpy).toHaveBeenCalledWith(
            expect.any(String),
            expect.objectContaining({
                serverSelectionTimeoutMS: 10000,
                socketTimeoutMS: 45000,
                connectTimeoutMS: 10000,
            })
        );
        expect(exitSpy).not.toHaveBeenCalled();

        connectSpy.mockRejectedValue(new Error('Permanent error'));
        connectSpy.mockClear();
        await connectDB({ maxRetries: 2, baseDelayMs: 1 });
        expect(connectSpy).toHaveBeenCalledTimes(2);
        expect(exitSpy).toHaveBeenCalledWith(1);

        connectSpy.mockRestore();
        errSpy.mockRestore();
        logSpy.mockRestore();
        exitSpy.mockRestore();
    });

    it('L-05: isCollegeSubscriptionBlocked matches HTTP policy and socketManager shares the gate for students only', () => {
        const { isCollegeSubscriptionBlocked } = require('../../middleware/authMiddleware');
        expect(isCollegeSubscriptionBlocked(null)).toBe(false);
        expect(isCollegeSubscriptionBlocked({ isActive: true, subscriptionStatus: 'Active', subscriptionExpiry: new Date(Date.now() + 86400000) })).toBe(false);
        expect(isCollegeSubscriptionBlocked({ isActive: false, subscriptionStatus: 'Active' })).toBe(true);
        expect(isCollegeSubscriptionBlocked({ isActive: true, subscriptionStatus: 'Expired' })).toBe(true);
        expect(isCollegeSubscriptionBlocked({ isActive: true, subscriptionStatus: 'Active', subscriptionExpiry: new Date(Date.now() - 86400000) })).toBe(true);

        const fs = require('fs');
        const path = require('path');
        const socketSrc = fs.readFileSync(path.join(__dirname, '../../shared/events/socketManager.js'), 'utf8');
        expect(socketSrc).toContain("user.role === 'student' && user.college");
        expect(socketSrc).toContain('isCollegeSubscriptionBlocked');
        expect(socketSrc).toContain('getCollegeStatus');
    });

    it('protect populates logger async context with userId, role, and collegeId', async () => {
        const logger = require('../../config/logger');
        const req = {
            headers: { authorization: 'Bearer tok' },
            cookies: {},
            originalUrl: '/api/profile',
        };
        const res = mockRes();
        jwt.verify.mockReturnValue({ id: 'u42', iat: 5000 });
        User.findById.mockReturnValue({
            select: jest.fn().mockResolvedValue({
                _id: 'u42',
                role: 'alumni',
                college: { _id: 'col9' },
                isSuspended: false,
            }),
        });

        await logger.runWithContext({ requestId: 'req-auth-42' }, async () => {
            await protect(req, res, next);
            expect(logger.getLogContext()).toEqual({
                requestId: 'req-auth-42',
                userId: 'u42',
                role: 'alumni',
                collegeId: 'col9',
            });
        });

        expect(next).toHaveBeenCalledTimes(1);
    });
});
