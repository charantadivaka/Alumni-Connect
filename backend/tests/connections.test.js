/**
 * Integration tests for the Connections API
 * Routes: /api/connections
 *
 * Covers:
 *  - Sending a connection request
 *  - Preventing self-connection
 *  - Preventing duplicate connection requests
 *  - Fetching own connections
 *  - Responding (accepting/rejecting) to a request
 *  - Removing a connection
 */

const request = require('supertest');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const College = require('../models/College');
const User = require('../models/User');
const Connection = require('../models/Connection');

// Mock external notification dispatch & Redis only — real protect() verifies JWTs
jest.mock('../config/redis', () => ({
    getRedisClient: () => ({ isDummy: true }),
    invalidatePattern: jest.fn().mockResolvedValue(null),
    cacheMiddleware: () => (req, res, next) => next(),
}));

jest.mock('../shared/services/notificationService', () => ({
    sendNotification: jest.fn().mockResolvedValue(null),
}));

const connectionRoutes = require('../modules/connections/connection.routes');

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use('/api/connections', connectionRoutes);
app.use(require('../middleware/errorMiddleware').errorHandler);

const signToken = (user) =>
    `Bearer ${jwt.sign({ id: user._id.toString(), role: user.role }, process.env.JWT_SECRET, { expiresIn: '15m' })}`;

// ─────────────────────────────────────────────────────────────────────────────
describe('Connections API Integration Tests', () => {
    let userA, userB, userAId, userBId, userAToken, userBToken, college;

    beforeEach(async () => {
        college = await College.create({
            name: 'Connections College',
            rollNumberPattern: '^CON\\d{3}$',
            exampleFormat: 'CON001',
            isActive: true,
            subscriptionStatus: 'Active',
        });
        userA = await User.create({
            name: 'User A',
            email: 'usera@test.com',
            password: 'pass123',
            role: 'student',
            college: college._id,
            collegeRollNumber: 'CON001',
        });
        userB = await User.create({
            name: 'User B',
            email: 'userb@test.com',
            password: 'pass123',
            role: 'alumni',
            college: college._id,
            collegeRollNumber: 'CON002',
            verificationStatus: 'Verified',
        });
        userAId = userA._id.toString();
        userBId = userB._id.toString();
        userAToken = signToken(userA);
        userBToken = signToken(userB);
    });

    it('should reject requests with missing or invalid JWT (real protect middleware)', async () => {
        const res1 = await request(app).get('/api/connections/my');
        expect(res1.status).toBe(401);

        const res2 = await request(app)
            .get('/api/connections/my')
            .set('Authorization', 'Bearer invalid.jwt.token');
        expect(res2.status).toBe(401);
    });

    it('should block cross-college connection requests with 403', async () => {
        const otherCollege = await College.create({
            name: 'Other College',
            rollNumberPattern: '^OTH\\d{3}$',
            exampleFormat: 'OTH001',
            isActive: true,
            subscriptionStatus: 'Active',
        });
        const outsider = await User.create({
            name: 'Outsider',
            email: 'outsider@test.com',
            password: 'pass123',
            role: 'alumni',
            college: otherCollege._id,
            collegeRollNumber: 'OTH001',
        });

        const res = await request(app)
            .post(`/api/connections/request/${outsider._id}`)
            .set('Authorization', userAToken);

        expect(res.status).toBe(403);
    });

    it('should send a connection request successfully', async () => {
        const res = await request(app)
            .post(`/api/connections/request/${userBId}`)
            .set('Authorization', userAToken);

        expect(res.status).toBe(201);
        expect(res.body.message).toBe('Connection request sent');
        expect(res.body.data).toBeDefined();
    });

    it('should prevent a user from connecting with themselves', async () => {
        const res = await request(app)
            .post(`/api/connections/request/${userAId}`)
            .set('Authorization', userAToken);

        expect(res.status).toBe(400);
        expect(res.body.message).toBe('Cannot connect with yourself.');
    });

    it('should not allow a duplicate connection request', async () => {
        // Create the first request directly in DB
        await Connection.create({ sender: userAId, receiver: userBId });

        const res = await request(app)
            .post(`/api/connections/request/${userBId}`)
            .set('Authorization', userAToken);

        expect(res.status).toBe(400);
        expect(res.body.message).toMatch(/already/i);
    });

    it('should return all connections for the current user', async () => {
        await Connection.create({ sender: userAId, receiver: userBId, status: 'Accepted' });

        const res = await request(app)
            .get('/api/connections/my')
            .set('Authorization', userAToken);

        expect(res.status).toBe(200);
        expect(Array.isArray(res.body.data)).toBe(true);
        expect(res.body.data.length).toBe(1);
    });

    it('should allow the receiver to accept a connection request', async () => {
        const conn = await Connection.create({ sender: userAId, receiver: userBId });

        const res = await request(app)
            .put(`/api/connections/respond/${conn._id}`)
            .set('Authorization', userBToken)
            .send({ status: 'Accepted' });

        expect(res.status).toBe(200);
        expect(res.body.data.status).toBe('Accepted');
    });

    it('should return 400 for invalid status when responding', async () => {
        const conn = await Connection.create({ sender: userAId, receiver: userBId });

        const res = await request(app)
            .put(`/api/connections/respond/${conn._id}`)
            .set('Authorization', userBToken)
            .send({ status: 'Maybe' });

        expect(res.status).toBe(400);
        expect(res.body.message).toBe('Invalid status.');
    });

    it('should return 403 if a non-receiver tries to respond', async () => {
        const conn = await Connection.create({ sender: userAId, receiver: userBId });

        // userA is the SENDER, not the receiver — should be forbidden
        const res = await request(app)
            .put(`/api/connections/respond/${conn._id}`)
            .set('Authorization', userAToken)
            .send({ status: 'Accepted' });

        expect(res.status).toBe(403);
    });

    it('should remove a connection successfully', async () => {
        const conn = await Connection.create({ sender: userAId, receiver: userBId, status: 'Accepted' });

        const res = await request(app)
            .delete(`/api/connections/${conn._id}`)
            .set('Authorization', userAToken);

        expect(res.status).toBe(200);
        expect(res.body.message).toBe('Connection removed');
    });

    it('should return 404 when trying to remove a non-existent connection', async () => {
        const fakeId = new mongoose.Types.ObjectId();

        const res = await request(app)
            .delete(`/api/connections/${fakeId}`)
            .set('Authorization', userAToken);

        expect(res.status).toBe(404);
    });
});
