'use strict';

process.env.JWT_SECRET = 'unit-test-jwt-secret-at-least-32-characters';

jest.mock('../../models/User');
jest.mock('../../models/RefreshToken');
jest.mock('../../models/College');
jest.mock('../../config/redis', () => ({
    getRedisClient: () => ({ isDummy: true }),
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

    it('generateToken issues a short-lived signed JWT (15m default)', () => {
        const token = generateToken('user123');
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        expect(decoded.id).toBe('user123');
        expect(decoded.exp - decoded.iat).toBe(15 * 60);
    });

    it('rotateRefreshToken rotates valid token and preserves familyId', async () => {
        const raw = 'a'.repeat(80);
        const tokenDoc = {
            userId: 'u1',
            tokenHash: crypto.createHash('sha256').update(raw).digest('hex'),
            familyId: 'fam-1',
            isRevoked: false,
            expiresAt: new Date(Date.now() + 60_000),
            createdAt: new Date(),
            save: jest.fn().mockResolvedValue(true),
        };
        RefreshToken.findOne.mockResolvedValue(tokenDoc);
        RefreshToken.create.mockResolvedValue({});
        User.findById.mockReturnValue({
            select: jest.fn().mockResolvedValue({ _id: 'u1', role: 'student', isSuspended: false }),
        });

        const result = await authService.rotateRefreshToken(raw);
        expect(result.user._id).toBe('u1');
        expect(result.refreshToken).toBeTruthy();
        expect(result.refreshToken).not.toBe(raw);
        expect(tokenDoc.isRevoked).toBe(true);
        expect(tokenDoc.save).toHaveBeenCalledTimes(1);
        expect(RefreshToken.create).toHaveBeenCalledWith(
            expect.objectContaining({ userId: 'u1', familyId: 'fam-1' })
        );
    });

    it('rotateRefreshToken revokes entire token family on reuse detection', async () => {
        const raw = 'b'.repeat(80);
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
});
