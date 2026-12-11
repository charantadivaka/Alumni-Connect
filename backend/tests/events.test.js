/**
 * Integration tests for the Events API
 * Routes: /api/events
 *
 * Covers:
 *  - GET /api/events           → getAllEvents
 *  - POST /api/events          → createEvent (role-based category restrictions)
 *  - PUT  /api/events/:id/rsvp → rsvpEvent (toggle RSVP)
 *  - DELETE /api/events/:id    → deleteEvent (owner or admin only)
 */

const request = require('supertest');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const College = require('../models/College');
const User = require('../models/User');
const Event = require('../models/Event');

// ── Mocks (external infra only — real authMiddleware.protect runs end-to-end) ─
// Redis: bypass caching and invalidation
jest.mock('../config/redis', () => ({
    getRedisClient: () => ({ isDummy: true }),
    invalidatePattern: jest.fn().mockResolvedValue(null),
    cacheMiddleware: () => (req, res, next) => next(),
}));

// Badge service: no-op in tests
jest.mock('../utils/badgeService', () => ({
    checkAndAwardBadges: jest.fn().mockResolvedValue(null),
}));

const eventRoutes = require('../modules/events/event.routes');

// ── App setup ─────────────────────────────────────────────────────────────────
const app = express();
app.use(express.json());
app.use(cookieParser());
app.use('/api/events', eventRoutes);
app.use(require('../middleware/errorMiddleware').errorHandler);

const signToken = (user) =>
    `Bearer ${jwt.sign({ id: user._id.toString(), role: user.role }, process.env.JWT_SECRET, { expiresIn: '15m' })}`;

// ─────────────────────────────────────────────────────────────────────────────
describe('Events API Integration Tests', () => {
    let student, alumni, adminUser, activeCollege;

    const authHeader = (user) => signToken(user);

    beforeEach(async () => {
        activeCollege = await College.create({
            name: 'Events Test University',
            rollNumberPattern: '^ETU\\d{3}$',
            exampleFormat: 'ETU001',
            isActive: true,
            subscriptionStatus: 'Active',
        });
        student = await User.create({
            name: 'Eve Student',
            email: 'eve@test.com',
            password: 'pass123',
            role: 'student',
            college: activeCollege._id,
            collegeRollNumber: 'ETU001',
        });
        alumni = await User.create({
            name: 'Al Umni',
            email: 'al@test.com',
            password: 'pass123',
            role: 'alumni',
            college: activeCollege._id,
            collegeRollNumber: 'ETU002',
            verificationStatus: 'Verified',
        });
        adminUser = await User.create({
            name: 'Admin User',
            email: 'admin@test.com',
            password: 'pass123',
            role: 'admin',
            collegeRollNumber: 'ETU003',
        });
    });

    it('should reject unauthenticated requests via real protect middleware', async () => {
        const res = await request(app).get('/api/events');
        expect(res.status).toBe(401);
    });

    // ── GET /api/events ───────────────────────────────────────────────────────
    it('should return only active events', async () => {
        await Event.create({
            title: 'Active Hackathon',
            description: 'Desc',
            date: new Date(Date.now() + 86400000),
            createdBy: student._id,
            category: 'Hackathon',
            isActive: true,
        });
        await Event.create({
            title: 'Inactive Event',
            description: 'Desc',
            date: new Date(Date.now() + 86400000),
            createdBy: student._id,
            category: 'Workshop',
            isActive: false,
        });

        const res = await request(app)
            .get('/api/events')
            .set('Authorization', authHeader(adminUser)); // admin sees all colleges

        expect(res.status).toBe(200);
        expect(Array.isArray(res.body.data.events)).toBe(true);
        expect(res.body.data.events.length).toBe(1);
        expect(res.body.data.events[0].title).toBe('Active Hackathon');
    });

    // ── POST /api/events ──────────────────────────────────────────────────────
    it('should allow a student to create a Hackathon event', async () => {
        const res = await request(app)
            .post('/api/events')
            .set('Authorization', authHeader(student))
            .send({
                title: 'Code Sprint',
                description: 'A fun hackathon',
                date: new Date(Date.now() + 86400000),
                category: 'Hackathon',
            });

        expect(res.status).toBe(201);
        expect(res.body.data.title).toBe('Code Sprint');
        expect(res.body.data.category).toBe('Hackathon');
    });

    it('should prevent a student from creating a Webinar event', async () => {
        const res = await request(app)
            .post('/api/events')
            .set('Authorization', authHeader(student))
            .send({
                title: 'My Webinar',
                description: 'Student trying to post webinar',
                date: new Date(Date.now() + 86400000),
                category: 'Webinar',
            });

        expect(res.status).toBe(400);
        expect(res.body.message).toMatch(/students can only/i);
    });

    it('should allow alumni to create a Webinar event', async () => {
        const res = await request(app)
            .post('/api/events')
            .set('Authorization', authHeader(alumni))
            .send({
                title: 'Tech Webinar 2026',
                description: 'Industry insights',
                date: new Date(Date.now() + 86400000),
                category: 'Webinar',
            });

        expect(res.status).toBe(201);
        expect(res.body.data.category).toBe('Webinar');
    });

    it('should prevent alumni from creating a Hackathon event', async () => {
        const res = await request(app)
            .post('/api/events')
            .set('Authorization', authHeader(alumni))
            .send({
                title: 'Alumni Hackathon',
                description: 'Alumni trying hackathon',
                date: new Date(Date.now() + 86400000),
                category: 'Hackathon',
            });

        expect(res.status).toBe(400);
        expect(res.body.message).toMatch(/alumni can only/i);
    });

    // ── PUT /api/events/:id/rsvp ──────────────────────────────────────────────
    it('should toggle RSVP on an event', async () => {
        const event = await Event.create({
            title: 'RSVP Event',
            description: 'Desc',
            date: new Date(Date.now() + 86400000),
            createdBy: alumni._id,
            category: 'Webinar',
            isActive: true,
        });

        // First RSVP — should register
        const res1 = await request(app)
            .put(`/api/events/${event._id}/rsvp`)
            .set('Authorization', authHeader(student));

        expect(res1.status).toBe(200);
        expect(res1.body.data.rsvped).toBe(true);
        expect(res1.body.data.count).toBe(1);

        // Second RSVP — should un-register (toggle)
        const res2 = await request(app)
            .put(`/api/events/${event._id}/rsvp`)
            .set('Authorization', authHeader(student));

        expect(res2.status).toBe(200);
        expect(res2.body.data.rsvped).toBe(false);
        expect(res2.body.data.count).toBe(0);
    });

    // ── DELETE /api/events/:id ────────────────────────────────────────────────
    it('should allow the event creator to delete their event', async () => {
        const event = await Event.create({
            title: 'Deletable Event',
            description: 'Desc',
            date: new Date(Date.now() + 86400000),
            createdBy: student._id,
            category: 'Hackathon',
            isActive: true,
        });

        const res = await request(app)
            .delete(`/api/events/${event._id}`)
            .set('Authorization', authHeader(student));

        expect(res.status).toBe(200);
        expect(res.body.message).toBe('Event deleted successfully');
    });

    it('should prevent a non-owner from deleting an event', async () => {
        const event = await Event.create({
            title: 'Protected Event',
            description: 'Desc',
            date: new Date(Date.now() + 86400000),
            createdBy: alumni._id,
            category: 'Webinar',
            isActive: true,
        });

        const res = await request(app)
            .delete(`/api/events/${event._id}`)
            .set('Authorization', authHeader(student)); // student is NOT the creator

        expect(res.status).toBe(403);
    });

    it('should allow an admin to delete any event', async () => {
        const event = await Event.create({
            title: "Admin's Delete Test",
            description: 'Desc',
            date: new Date(Date.now() + 86400000),
            createdBy: student._id,
            category: 'Hackathon',
            isActive: true,
        });

        const res = await request(app)
            .delete(`/api/events/${event._id}`)
            .set('Authorization', authHeader(adminUser));

        expect(res.status).toBe(200);
        expect(res.body.message).toBe('Event deleted successfully');
    });
});
