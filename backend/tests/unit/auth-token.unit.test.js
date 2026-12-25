'use strict';

process.env.JWT_SECRET = 'unit-test-jwt-secret-at-least-32-characters';

jest.mock('../../models/User');
jest.mock('../../models/RefreshToken');
jest.mock('../../models/College');
jest.mock('../../utils/emailService', () => ({
    sendOtpEmail: jest.fn().mockResolvedValue(true),
    sendPasswordResetEmail: jest.fn().mockResolvedValue(true),
}));
const mockRedisState = { client: { isDummy: true } };
jest.mock('../../config/redis', () => ({
    getRedisClient: () => mockRedisState.client,
    invalidatePattern: jest.fn().mockResolvedValue(null),
    cacheMiddleware: () => (req, res, next) => next(),
}));

const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const User = require('../../models/User');
const RefreshToken = require('../../models/RefreshToken');
const generateToken = require('../../utils/generateToken');
const authService = require('../../modules/auth/auth.service');
const profileService = require('../../modules/profile/profile.service');

describe('Auth Token Rotation & Mass-Assignment Unit Suite', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('generateToken issues a short-lived signed JWT (15m default) and generateSocketToken scopes to 2m socket purpose (CRIT-05)', () => {
        const token = generateToken('user123');
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        expect(decoded.id).toBe('user123');
        expect(decoded.exp - decoded.iat).toBe(15 * 60);

        const socketTok = generateToken.generateSocketToken('user123');
        const decodedSocket = jwt.verify(socketTok, process.env.JWT_SECRET);
        expect(decodedSocket.id).toBe('user123');
        expect(decodedSocket.purpose).toBe('socket');
        expect(decodedSocket.exp - decodedSocket.iat).toBe(2 * 60);
    });

    it('rotateRefreshToken atomically claims valid token and preserves familyId (HIGH-01)', async () => {
        const raw = 'a'.repeat(80);
        const tokenHash = crypto.createHash('sha256').update(raw).digest('hex');
        const tokenDoc = {
            _id: 'rt1',
            userId: 'u1',
            tokenHash,
            familyId: 'fam-1',
            isRevoked: false,
            expiresAt: new Date(Date.now() + 60_000),
            createdAt: new Date(),
        };
        RefreshToken.findOneAndUpdate.mockResolvedValue(tokenDoc);
        RefreshToken.updateOne.mockResolvedValue({ modifiedCount: 1 });
        RefreshToken.create.mockResolvedValue({});
        User.findById.mockReturnValue({
            select: jest.fn().mockResolvedValue({ _id: 'u1', role: 'student', isSuspended: false }),
        });

        const result = await authService.rotateRefreshToken(raw);
        expect(result.user._id).toBe('u1');
        expect(result.refreshToken).toBeTruthy();
        expect(result.refreshToken).not.toBe(raw);
        expect(RefreshToken.findOneAndUpdate).toHaveBeenCalledWith(
            expect.objectContaining({ tokenHash, isRevoked: false }),
            { $set: { isRevoked: true } },
            { new: false }
        );
        expect(RefreshToken.updateOne).toHaveBeenCalledWith(
            { _id: 'rt1' },
            { $set: { replacedByHash: expect.any(String) } }
        );
        expect(RefreshToken.create).toHaveBeenCalledWith(
            expect.objectContaining({ userId: 'u1', familyId: 'fam-1' })
        );
    });

    it('rotateRefreshToken revokes entire token family on concurrent/reuse detection (HIGH-01)', async () => {
        const raw = 'b'.repeat(80);
        RefreshToken.findOneAndUpdate.mockResolvedValue(null);
        RefreshToken.findOne.mockResolvedValue({
            userId: 'u1',
            familyId: 'fam-compromised',
            isRevoked: true,
            expiresAt: new Date(Date.now() + 60_000),
        });
        RefreshToken.updateMany.mockResolvedValue({ modifiedCount: 2 });

        await expect(authService.rotateRefreshToken(raw)).rejects.toMatchObject({
            statusCode: 401,
        });
        expect(RefreshToken.updateMany).toHaveBeenCalledWith(
            { familyId: 'fam-compromised' },
            { isRevoked: true }
        );
    });

    it('verify2FALogin atomically consumes OTP once and rejects suspended users (HIGH-02)', async () => {
        const { sendOtpEmail } = require('../../utils/emailService');
        const userDoc = {
            _id: 'u-2fa',
            name: 'Two Factor',
            email: '2fa@college.edu',
            role: 'student',
            isSuspended: false,
            isTwoFactorEnabled: true,
            comparePassword: jest.fn().mockResolvedValue(true),
            toObject: () => ({ _id: 'u-2fa', email: '2fa@college.edu', role: 'student' }),
        };
        User.findOne.mockReturnValue({
            select: jest.fn().mockResolvedValue(userDoc),
        });

        await authService.loginUser('2fa@college.edu', 'SecretPass1!');
        const sentOtp = sendOtpEmail.mock.calls[0][1];

        User.findById.mockResolvedValue(userDoc);
        const first = await authService.verify2FALogin('2fa@college.edu', sentOtp);
        expect(first._id).toBe('u-2fa');

        // Replay of exact same OTP fails because it was consumed atomically
        await expect(authService.verify2FALogin('2fa@college.edu', sentOtp)).rejects.toMatchObject({
            statusCode: 400,
        });

        // Suspended account cannot complete 2FA login even with valid OTP
        sendOtpEmail.mockClear();
        await authService.loginUser('2fa@college.edu', 'SecretPass1!');
        const secondOtp = sendOtpEmail.mock.calls[0][1];
        User.findById.mockResolvedValue({ ...userDoc, isSuspended: true });
        await expect(authService.verify2FALogin('2fa@college.edu', secondOtp)).rejects.toMatchObject({
            statusCode: 403,
        });
    });

    it('initiateSendOtp hashes signup password before storing pending registration (INFO-02)', async () => {
        const storedPayloads = [];
        mockRedisState.client = {
            isDummy: false,
            setex: jest.fn(async (_k, _ttl, val) => { storedPayloads.push(JSON.parse(val)); }),
        };
        User.findOne.mockResolvedValue(null);

        await authService.initiateSendOtp({
            name: 'Signup User',
            email: 'signup@college.edu',
            password: 'PlaintextPassword123',
            role: 'student',
        });

        expect(storedPayloads).toHaveLength(1);
        expect(storedPayloads[0].userData.password).not.toBe('PlaintextPassword123');
        expect(storedPayloads[0].userData.password).toMatch(/^\$2[aby]\$/);
        mockRedisState.client = { isDummy: true };
    });

    it('profileService.updateProfile strips privileged fields (mass assignment protection)', async () => {
        const execResult = { _id: 'u1', bio: 'Clean bio', role: 'student' };
        User.findByIdAndUpdate.mockReturnValue({
            populate: jest.fn().mockReturnValue({
                select: jest.fn().mockResolvedValue(execResult),
            }),
        });

        await profileService.updateProfile('u1', {
            bio: 'Clean bio',
            isSuspended: false,
            badges: [{ type: 'top_mentor' }],
            rating: 5.0,
            mentorshipsCount: 999,
            role: 'admin',
            email: 'evil@evil.com',
            verificationStatus: 'Verified',
        });

        expect(User.findByIdAndUpdate).toHaveBeenCalledWith(
            'u1',
            { $set: { bio: 'Clean bio' } },
            { new: true, runValidators: true }
        );
    });

    it('H-09: initiateSendOtp persists careerInterests and blocks inactive/expired colleges', async () => {
        const College = require('../../models/College');
        const storedPayloads = [];
        mockRedisState.client = {
            isDummy: false,
            setex: jest.fn(async (_k, _ttl, val) => { storedPayloads.push(JSON.parse(val)); }),
        };
        User.findOne.mockResolvedValue(null);

        College.findById.mockResolvedValueOnce({
            _id: 'col_active',
            name: 'Active College',
            rollNumberPattern: '^AC\\d{3}$',
            exampleFormat: 'AC001',
            isActive: true,
            subscriptionStatus: 'Active',
        });

        await authService.initiateSendOtp({
            name: 'Interest Student',
            email: 'interest@college.edu',
            password: 'Password123',
            role: 'student',
            college: 'col_active',
            collegeRollNumber: 'AC001',
            careerInterests: ['AI', 'FinTech'],
        });

        expect(storedPayloads[0].userData.careerInterests).toEqual(['AI', 'FinTech']);

        College.findById.mockResolvedValueOnce({
            _id: 'col_expired',
            name: 'Expired College',
            rollNumberPattern: '^EX\\d{3}$',
            exampleFormat: 'EX001',
            isActive: true,
            subscriptionStatus: 'Expired',
        });

        await expect(
            authService.initiateSendOtp({
                name: 'Blocked Student',
                email: 'blocked@college.edu',
                password: 'Password123',
                role: 'student',
                college: 'col_expired',
                collegeRollNumber: 'EX001',
            })
        ).rejects.toMatchObject({ statusCode: 403 });

        mockRedisState.client = { isDummy: true };
    });

    it('H-09: changePassword rejects env-backed super admin and loginAdmin blocks suspended admin', async () => {
        User.findById.mockReturnValueOnce({
            select: jest.fn().mockResolvedValue({ _id: 'adm1', role: 'admin', comparePassword: jest.fn() }),
        });
        await expect(
            authService.changePassword('adm1', 'oldpass', 'newpass123')
        ).rejects.toMatchObject({ statusCode: 400 });

        const bcrypt = require('bcrypt');
        const adminHash = await bcrypt.hash('AdminSecret1!', 4);
        jest.resetModules();
        jest.doMock('../../shared/config', () => ({
            jwt: { secret: process.env.JWT_SECRET, expiresIn: '15m', refreshCookieMaxAge: 604800000 },
            admin: { username: 'Admin', email: 'admin@college.edu', passwordHash: adminHash },
            server: { clientUrl: 'http://localhost:5173', isProduction: false },
            email: { isConfigured: false },
        }));
        const MockUser = require('../../models/User');
        MockUser.findOne.mockResolvedValueOnce({ _id: 'adm1', role: 'admin', isSuspended: true });
        const freshAuth = require('../../modules/auth/auth.service');

        await expect(freshAuth.loginAdmin('Admin', 'AdminSecret1!')).rejects.toMatchObject({ statusCode: 403 });
    });
});
