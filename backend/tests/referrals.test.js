'use strict';

const request = require('supertest');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const College = require('../models/College');
const User = require('../models/User');

jest.mock('../config/redis', () => ({
    getRedisClient: () => ({ isDummy: true }),
    invalidatePattern: jest.fn().mockResolvedValue(null),
    cacheMiddleware: () => (req, res, next) => next(),
}));

jest.mock('../shared/services/notificationService', () => ({
    sendNotification: jest.fn().mockResolvedValue(null),
}));

jest.mock('../utils/badgeService', () => ({
    checkAndAwardBadges: jest.fn().mockResolvedValue(null),
}));

const referralRoutes = require('../modules/referrals/referral.routes');

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use('/api/referrals', referralRoutes);
app.use(require('../middleware/errorMiddleware').errorHandler);

const signToken = (user) =>
    `Bearer ${jwt.sign({ id: user._id.toString(), role: user.role }, process.env.JWT_SECRET, { expiresIn: '15m' })}`;

describe('Referrals API Integration Tests (/api/referrals)', () => {
    let collegeA, collegeB, student, verifiedAlumni, unverifiedAlumni, otherCollegeAlumni;
    let studentToken, alumniToken;

    beforeEach(async () => {
        collegeA = await College.create({
            name: 'Referral Univ A',
            rollNumberPattern: '^RUA\\d{3}$',
            exampleFormat: 'RUA001',
            isActive: true,
            subscriptionStatus: 'Active',
        });
        collegeB = await College.create({
            name: 'Referral Univ B',
            rollNumberPattern: '^RUB\\d{3}$',
            exampleFormat: 'RUB001',
            isActive: true,
            subscriptionStatus: 'Active',
        });

        student = await User.create({
            name: 'Ref Student',
            email: 'rstudent@test.com',
            password: 'password123',
            role: 'student',
            college: collegeA._id,
            collegeRollNumber: 'RUA001',
        });
        verifiedAlumni = await User.create({
            name: 'Verified Alumni',
            email: 'ralumni@test.com',
            password: 'password123',
            role: 'alumni',
            college: collegeA._id,
            collegeRollNumber: 'RUA002',
            verificationStatus: 'Verified',
            company: 'Acme Corp',
        });
        unverifiedAlumni = await User.create({
            name: 'Pending Alumni',
            email: 'runverified@test.com',
            password: 'password123',
            role: 'alumni',
            college: collegeA._id,
            collegeRollNumber: 'RUA003',
            verificationStatus: 'Pending',
        });
        otherCollegeAlumni = await User.create({
            name: 'Other Alumni',
            email: 'rother@test.com',
            password: 'password123',
            role: 'alumni',
            college: collegeB._id,
            collegeRollNumber: 'RUB001',
            verificationStatus: 'Verified',
        });

        studentToken = signToken(student);
        alumniToken = signToken(verifiedAlumni);
    });

    it('rejects unauthenticated access with 401', async () => {
        const res = await request(app).get('/api/referrals/my');
        expect(res.status).toBe(401);
    });

    it('allows student to request a referral, enforces roleCheck, and lets alumni respond', async () => {
        const alumniAttempt = await request(app)
            .post('/api/referrals')
            .set('Authorization', alumniToken)
            .send({ alumniId: verifiedAlumni._id, jobTitle: 'SDE 1', company: 'Acme Corp' });
        expect(alumniAttempt.status).toBe(403);

        const reqRes = await request(app)
            .post('/api/referrals')
            .set('Authorization', studentToken)
            .send({
                alumniId: verifiedAlumni._id,
                jobTitle: 'Backend Engineer',
                company: 'Acme Corp',
                message: 'Interested in platform team.',
            });
        expect(reqRes.status).toBe(201);
        const referralId = reqRes.body.data._id;

        const studentList = await request(app)
            .get('/api/referrals/my')
            .set('Authorization', studentToken);
        expect(studentList.status).toBe(200);
        expect(studentList.body.data.length).toBe(1);

        // Student cannot respond to referrals (roleCheck(['alumni']))
        const studentRespond = await request(app)
            .put(`/api/referrals/${referralId}/respond`)
            .set('Authorization', studentToken)
            .send({ status: 'Submitted' });
        expect(studentRespond.status).toBe(403);

        const alumniRespond = await request(app)
            .put(`/api/referrals/${referralId}/respond`)
            .set('Authorization', alumniToken)
            .send({ status: 'Submitted', alumniNote: 'Referred in portal' });
        expect(alumniRespond.status).toBe(200);
        expect(alumniRespond.body.data.status).toBe('Submitted');
    });

    it('blocks referral requests to unverified or cross-college alumni', async () => {
        const resUnverified = await request(app)
            .post('/api/referrals')
            .set('Authorization', studentToken)
            .send({ alumniId: unverifiedAlumni._id, jobTitle: 'SWE', company: 'Beta' });
        expect(resUnverified.status).toBe(403);

        const resCrossCollege = await request(app)
            .post('/api/referrals')
            .set('Authorization', studentToken)
            .send({ alumniId: otherCollegeAlumni._id, jobTitle: 'SWE', company: 'Beta' });
        expect(resCrossCollege.status).toBe(403);
    });
});
