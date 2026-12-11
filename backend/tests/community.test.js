'use strict';

const request = require('supertest');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const College = require('../models/College');
const User = require('../models/User');
const Forum = require('../models/Forum');
const Story = require('../models/Story');

jest.mock('../config/redis', () => ({
    getRedisClient: () => ({ isDummy: true }),
    invalidatePattern: jest.fn().mockResolvedValue(null),
    cacheMiddleware: () => (req, res, next) => next(),
}));

jest.mock('../utils/badgeService', () => ({
    checkAndAwardBadges: jest.fn().mockResolvedValue(null),
}));

const forumRoutes = require('../modules/community/forum.routes');
const storyRoutes = require('../modules/community/story.routes');

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use('/api/forums', forumRoutes);
app.use('/api/stories', storyRoutes);
app.use(require('../middleware/errorMiddleware').errorHandler);

const signToken = (user) =>
    `Bearer ${jwt.sign({ id: user._id.toString(), role: user.role }, process.env.JWT_SECRET, { expiresIn: '15m' })}`;

describe('Community API Integration Tests (/api/forums & /api/stories)', () => {
    let collegeA, collegeB, student, alumni, otherCollegeUser, studentToken, alumniToken, outsiderToken;

    beforeEach(async () => {
        collegeA = await College.create({
            name: 'Community Univ A',
            rollNumberPattern: '^CUA\\d{3}$',
            exampleFormat: 'CUA001',
            isActive: true,
            subscriptionStatus: 'Active',
        });
        collegeB = await College.create({
            name: 'Community Univ B',
            rollNumberPattern: '^CUB\\d{3}$',
            exampleFormat: 'CUB001',
            isActive: true,
            subscriptionStatus: 'Active',
        });
        student = await User.create({
            name: 'Forum Student',
            email: 'fstudent@test.com',
            password: 'password123',
            role: 'student',
            college: collegeA._id,
            collegeRollNumber: 'CUA001',
        });
        alumni = await User.create({
            name: 'Story Alumni',
            email: 'salumni@test.com',
            password: 'password123',
            role: 'alumni',
            college: collegeA._id,
            collegeRollNumber: 'CUA002',
            verificationStatus: 'Verified',
        });
        otherCollegeUser = await User.create({
            name: 'Outsider Student',
            email: 'foutsider@test.com',
            password: 'password123',
            role: 'student',
            college: collegeB._id,
            collegeRollNumber: 'CUB001',
        });
        studentToken = signToken(student);
        alumniToken = signToken(alumni);
        outsiderToken = signToken(otherCollegeUser);
    });

    it('rejects unauthenticated requests to /api/forums and /api/stories', async () => {
        const [fRes, sRes] = await Promise.all([
            request(app).get('/api/forums'),
            request(app).get('/api/stories'),
        ]);
        expect(fRes.status).toBe(401);
        expect(sRes.status).toBe(401);
    });

    it('creates, fetches, replies, accepts answer, upvotes, follows, and enforces college isolation on forum threads', async () => {
        const createRes = await request(app)
            .post('/api/forums')
            .set('Authorization', studentToken)
            .send({
                title: 'How to prepare for system design?',
                content: 'Looking for practical interview prep resources and practice strategies.',
                category: 'Interview Tips',
            });
        expect(createRes.status).toBe(201);
        const threadId = createRes.body.data._id;

        const listRes = await request(app).get('/api/forums').set('Authorization', alumniToken);
        expect(listRes.status).toBe(200);
        expect(listRes.body.data.threads.length).toBe(1);

        // Outsider from College B must receive 403 on College A thread
        const outsiderRes = await request(app)
            .get(`/api/forums/${threadId}`)
            .set('Authorization', outsiderToken);
        expect(outsiderRes.status).toBe(403);

        const replyRes = await request(app)
            .post(`/api/forums/${threadId}/reply`)
            .set('Authorization', alumniToken)
            .send({ content: 'Start with Designing Data-Intensive Applications.' });
        expect(replyRes.status).toBe(201);
        const replyId = replyRes.body.data._id;

        // Non-author cannot accept reply; thread author can
        const forbidAccept = await request(app)
            .put(`/api/forums/${threadId}/reply/${replyId}/accept`)
            .set('Authorization', alumniToken);
        expect(forbidAccept.status).toBe(403);

        const acceptRes = await request(app)
            .put(`/api/forums/${threadId}/reply/${replyId}/accept`)
            .set('Authorization', studentToken);
        expect(acceptRes.status).toBe(200);

        const upvoteRes = await request(app)
            .put(`/api/forums/${threadId}/upvote`)
            .set('Authorization', alumniToken);
        expect(upvoteRes.status).toBe(200);

        const followRes = await request(app)
            .post(`/api/forums/${threadId}/follow`)
            .set('Authorization', alumniToken);
        expect(followRes.status).toBe(200);

        const editRes = await request(app)
            .put(`/api/forums/${threadId}`)
            .set('Authorization', studentToken)
            .send({ title: 'How to prepare for backend system design?' });
        expect(editRes.status).toBe(200);

        const delRes = await request(app)
            .delete(`/api/forums/${threadId}`)
            .set('Authorization', studentToken);
        expect(delRes.status).toBe(200);
        expect(await Forum.findById(threadId)).toBeNull();
    });

    it('creates, fetches, likes, and enforces delete ownership on success stories', async () => {
        const createRes = await request(app)
            .post('/api/stories')
            .set('Authorization', alumniToken)
            .send({
                title: 'Breaking into Cloud Engineering',
                content: 'After graduating, focusing on distributed systems projects helped me land my role.',
                company: 'CloudScale',
                category: 'Career Journey',
            });
        expect(createRes.status).toBe(201);
        const storyId = createRes.body.data._id;

        const feedRes = await request(app).get('/api/stories').set('Authorization', studentToken);
        expect(feedRes.status).toBe(200);
        expect(feedRes.body.data.stories.length).toBe(1);

        const myRes = await request(app).get('/api/stories/my').set('Authorization', alumniToken);
        expect(myRes.status).toBe(200);
        expect(myRes.body.data.length).toBe(1);

        const likeRes = await request(app).put(`/api/stories/${storyId}/like`).set('Authorization', studentToken);
        expect(likeRes.status).toBe(200);

        const forbidDel = await request(app).delete(`/api/stories/${storyId}`).set('Authorization', studentToken);
        expect(forbidDel.status).toBe(403);

        const delRes = await request(app).delete(`/api/stories/${storyId}`).set('Authorization', alumniToken);
        expect(delRes.status).toBe(200);
        expect(await Story.findById(storyId)).toBeNull();
    });
});
