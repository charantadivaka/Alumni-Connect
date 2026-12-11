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

const collegeRoutes = require('../modules/colleges/college.routes');

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use('/api/colleges', collegeRoutes);
app.use(require('../middleware/errorMiddleware').errorHandler);

const signToken = (user) =>
    `Bearer ${jwt.sign({ id: user._id.toString(), role: user.role }, process.env.JWT_SECRET, { expiresIn: '15m' })}`;

describe('Colleges API Integration Tests (/api/colleges)', () => {
    let activeCollege, student, admin, studentToken, adminToken;

    beforeEach(async () => {
        activeCollege = await College.create({
            name: 'Public State College',
            rollNumberPattern: '^PSC\\d{4}$',
            exampleFormat: 'PSC2025',
            patternDescription: 'PSC followed by 4 digits',
            isActive: true,
            subscriptionStatus: 'Active',
        });
        student = await User.create({
            name: 'College Student',
            email: 'cstudent@test.com',
            password: 'password123',
            role: 'student',
            college: activeCollege._id,
            collegeRollNumber: 'PSC2025',
        });
        admin = await User.create({
            name: 'Super Admin',
            email: 'cadmin@test.com',
            password: 'password123',
            role: 'admin',
            collegeRollNumber: 'ADMIN-COL',
        });
        studentToken = signToken(student);
        adminToken = signToken(admin);
    });

    it('serves public college list, roll validation, and fee-status lookup', async () => {
        const listRes = await request(app).get('/api/colleges');
        expect(listRes.status).toBe(200);
        expect(listRes.body.data.length).toBe(1);
        expect(listRes.body.data[0].name).toBe('Public State College');

        const validRoll = await request(app)
            .post('/api/colleges/validate')
            .send({ collegeId: activeCollege._id, rollNumber: 'PSC1234' });
        expect(validRoll.status).toBe(200);
        expect(validRoll.body.data.valid).toBe(true);

        const badRoll = await request(app)
            .post('/api/colleges/validate')
            .send({ collegeId: activeCollege._id, rollNumber: 'WRONG' });
        expect(badRoll.status).toBe(200);
        expect(badRoll.body.data.valid).toBe(false);

        const feeRes = await request(app).get('/api/colleges/fee-status?name=Public%20State%20College');
        expect(feeRes.status).toBe(200);
        expect(feeRes.body.data.subscriptionStatus).toBe('Active');
    });

    it('protects admin college endpoints with 401 and 403', async () => {
        const noAuth = await request(app).get('/api/colleges/admin');
        expect(noAuth.status).toBe(401);

        const studentRes = await request(app)
            .get('/api/colleges/admin')
            .set('Authorization', studentToken);
        expect(studentRes.status).toBe(403);
    });

    it('allows admin to create, inspect details, update, renew subscription, and delete a college', async () => {
        const badRegex = await request(app)
            .post('/api/colleges/admin')
            .set('Authorization', adminToken)
            .send({ name: 'Bad Regex', rollNumberPattern: '(a+)+$', exampleFormat: 'aaa' });
        expect(badRegex.status).toBe(400);

        const createRes = await request(app)
            .post('/api/colleges/admin')
            .set('Authorization', adminToken)
            .send({
                name: 'Institute of Tech',
                rollNumberPattern: '^IOT-\\d{3}$',
                exampleFormat: 'IOT-101',
                patternDescription: 'IOT-XXX',
            });
        expect(createRes.status).toBe(201);
        const newId = createRes.body.data._id;

        const detailsRes = await request(app)
            .get(`/api/colleges/admin/${newId}/details`)
            .set('Authorization', adminToken);
        expect(detailsRes.status).toBe(200);

        const updateRes = await request(app)
            .put(`/api/colleges/admin/${newId}`)
            .set('Authorization', adminToken)
            .send({ subscriptionStatus: 'Suspended' });
        expect(updateRes.status).toBe(200);
        expect(updateRes.body.data.subscriptionStatus).toBe('Suspended');

        const renewRes = await request(app)
            .put(`/api/colleges/admin/${newId}/renew`)
            .set('Authorization', adminToken)
            .send({ years: 1, amount: 50000 });
        expect(renewRes.status).toBe(200);
        expect(renewRes.body.data.subscriptionStatus).toBe('Active');

        const delRes = await request(app)
            .delete(`/api/colleges/admin/${newId}`)
            .set('Authorization', adminToken);
        expect(delRes.status).toBe(200);
    });
});
