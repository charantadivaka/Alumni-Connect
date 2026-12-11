'use strict';

const request = require('supertest');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const College = require('../models/College');
const User = require('../models/User');
const Job = require('../models/Job');
const Event = require('../models/Event');

jest.mock('../config/redis', () => ({
    getRedisClient: () => ({ isDummy: true }),
    invalidatePattern: jest.fn().mockResolvedValue(null),
    cacheMiddleware: () => (req, res, next) => next(),
}));

const bookmarkRoutes = require('../modules/bookmarks/bookmark.routes');

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use('/api/bookmarks', bookmarkRoutes);
app.use(require('../middleware/errorMiddleware').errorHandler);

const signToken = (user) =>
    `Bearer ${jwt.sign({ id: user._id.toString(), role: user.role }, process.env.JWT_SECRET, { expiresIn: '15m' })}`;

describe('Bookmarks API Integration Tests (/api/bookmarks)', () => {
    let collegeA, collegeB, student, alumni, job, foreignEvent, studentToken;

    beforeEach(async () => {
        collegeA = await College.create({
            name: 'Bookmark Univ A',
            rollNumberPattern: '^BMA\\d{3}$',
            exampleFormat: 'BMA001',
            isActive: true,
            subscriptionStatus: 'Active',
        });
        collegeB = await College.create({
            name: 'Bookmark Univ B',
            rollNumberPattern: '^BMB\\d{3}$',
            exampleFormat: 'BMB001',
            isActive: true,
            subscriptionStatus: 'Active',
        });
        student = await User.create({
            name: 'Bookmark Student',
            email: 'bstudent@test.com',
            password: 'password123',
            role: 'student',
            college: collegeA._id,
            collegeRollNumber: 'BMA001',
        });
        alumni = await User.create({
            name: 'Bookmark Alumni',
            email: 'balumni@test.com',
            password: 'password123',
            role: 'alumni',
            college: collegeB._id,
            collegeRollNumber: 'BMB001',
        });
        job = await Job.create({
            title: 'Full Stack Developer',
            company: 'Bookmark Co',
            description: 'Build web applications with MERN stack.',
            postedBy: alumni._id,
            status: 'Active',
        });
        foreignEvent = await Event.create({
            title: 'College B Private Event',
            description: 'External college event.',
            date: new Date(Date.now() + 86400000),
            createdBy: alumni._id,
            college: collegeB._id,
            category: 'Webinar',
            isActive: true,
        });
        studentToken = signToken(student);
    });

    it('rejects unauthenticated requests with 401', async () => {
        const res = await request(app).get('/api/bookmarks');
        expect(res.status).toBe(401);
    });

    it('toggles a Job bookmark on/off and lists hydrated bookmarks', async () => {
        const addRes = await request(app)
            .post('/api/bookmarks')
            .set('Authorization', studentToken)
            .send({ refId: job._id.toString(), refModel: 'Job' });
        expect(addRes.status).toBe(201);
        expect(addRes.body.data.bookmarked).toBe(true);

        const listRes = await request(app)
            .get('/api/bookmarks?model=Job')
            .set('Authorization', studentToken);
        expect(listRes.status).toBe(200);
        expect(listRes.body.data.length).toBe(1);
        expect(listRes.body.data[0].details.title).toBe('Full Stack Developer');

        const removeRes = await request(app)
            .post('/api/bookmarks')
            .set('Authorization', studentToken)
            .send({ refId: job._id.toString(), refModel: 'Job' });
        expect(removeRes.status).toBe(200);
        expect(removeRes.body.data.bookmarked).toBe(false);
    });

    it('blocks cross-college bookmarking (403) and invalid refModel (400)', async () => {
        const crossRes = await request(app)
            .post('/api/bookmarks')
            .set('Authorization', studentToken)
            .send({ refId: foreignEvent._id.toString(), refModel: 'Event' });
        expect(crossRes.status).toBe(403);

        const badModelRes = await request(app)
            .post('/api/bookmarks')
            .set('Authorization', studentToken)
            .send({ refId: job._id.toString(), refModel: 'AdminSecret' });
        expect(badModelRes.status).toBe(400);
    });
});
