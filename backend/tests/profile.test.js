/**
 * Integration tests for the Profile API
 * Routes: /api/profile
 *
 * Covers:
 *  - GET /api/profile        → getMyProfile
 *  - GET /api/profile/:id    → getProfileById
 *  - PUT /api/profile        → updateProfile (basic field update)
 */

const request = require('supertest');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const College = require('../models/College');
const User = require('../models/User');

// Mock Redis to avoid network dependency — real authMiddleware.protect runs end-to-end
jest.mock('../config/redis', () => ({
    getRedisClient: () => ({ isDummy: true }),
    invalidatePattern: jest.fn().mockResolvedValue(null),
    cacheMiddleware: () => (req, res, next) => next(),
}));

const profileRoutes = require('../modules/profile/profile.routes');

// ── App setup ─────────────────────────────────────────────────────────────────
const app = express();
app.use(express.json({ limit: '10mb' }));
app.use(cookieParser());
app.use('/api/profile', profileRoutes);
app.use(require('../middleware/errorMiddleware').errorHandler);

const signToken = (user) =>
    `Bearer ${jwt.sign({ id: user._id.toString(), role: user.role }, process.env.JWT_SECRET, { expiresIn: '15m' })}`;

// ─────────────────────────────────────────────────────────────────────────────
describe('Profile API Integration Tests', () => {
    let testUser;
    let testUserId;
    let testToken;
    let college;

    beforeEach(async () => {
        college = await College.create({
            name: 'Profile College',
            rollNumberPattern: '^PRF\\d{3}$',
            exampleFormat: 'PRF001',
            isActive: true,
            subscriptionStatus: 'Active',
        });
        testUser = await User.create({
            name: 'Alice Test',
            email: 'alice@test.com',
            password: 'password123',
            role: 'student',
            college: college._id,
            collegeRollNumber: 'PRF001',
            bio: 'Original bio',
            skills: ['JavaScript'],
        });
        testUserId = testUser._id.toString();
        testToken = signToken(testUser);
    });

    // ── GET /api/profile ──────────────────────────────────────────────────────
    it('should return the authenticated user profile', async () => {
        const res = await request(app)
            .get('/api/profile/my-profile')
            .set('Authorization', testToken);

        expect(res.status).toBe(200);
        expect(res.body.data.email).toBe('alice@test.com');
        expect(res.body.data.name).toBe('Alice Test');
        // Password must never be returned
        expect(res.body.data.password).toBeUndefined();
    });

    it('should return 401 if no Authorization header or invalid JWT is sent', async () => {
        const res = await request(app).get('/api/profile/my-profile');
        expect(res.status).toBe(401);

        const resBad = await request(app)
            .get('/api/profile/my-profile')
            .set('Authorization', 'Bearer bad.jwt.token');
        expect(resBad.status).toBe(401);
    });

    // ── GET /api/profile/:id ──────────────────────────────────────────────────
    it('should return a public profile by user ID within the same college', async () => {
        const anotherUser = await User.create({
            name: 'Bob Alumni',
            email: 'bob@test.com',
            password: 'password123',
            role: 'alumni',
            college: college._id,
            collegeRollNumber: 'PRF002',
        });

        const res = await request(app)
            .get(`/api/profile/${anotherUser._id}`)
            .set('Authorization', testToken);

        expect(res.status).toBe(200);
        expect(res.body.data.name).toBe('Bob Alumni');
        expect(res.body.data.password).toBeUndefined();
        expect(res.body.data.idProof).toBeUndefined(); // sensitive field should be hidden
    });

    it('should return 404 for a non-existent user ID', async () => {
        const { Types } = require('mongoose');
        const nonExistentId = new Types.ObjectId();

        const res = await request(app)
            .get(`/api/profile/${nonExistentId}`)
            .set('Authorization', testToken);

        expect(res.status).toBe(404);
        expect(res.body.message).toBe('User not found');
    });

    // ── PUT /api/profile ──────────────────────────────────────────────────────
    it('should update allowed profile fields', async () => {
        const res = await request(app)
            .put('/api/profile')
            .set('Authorization', testToken)
            .send({ bio: 'Updated bio', skills: ['JavaScript', 'Node.js'] });

        expect(res.status).toBe(200);
        expect(res.body.data.bio).toBe('Updated bio');
        expect(res.body.data.skills).toContain('Node.js');
    });

    it('should NOT allow updating protected fields like role or email', async () => {
        const res = await request(app)
            .put('/api/profile')
            .set('Authorization', testToken)
            .send({ role: 'admin', email: 'hacked@evil.com', bio: 'Safe update' });

        expect(res.status).toBe(200);
        // Verify that the forbidden fields were not changed
        const updated = await User.findById(testUserId).select('+email');
        expect(updated.role).toBe('student'); // role unchanged
        expect(updated.email).toBe('alice@test.com'); // email unchanged
    });
});
