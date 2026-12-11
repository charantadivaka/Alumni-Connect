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

const resumeRoutes = require('../modules/resumes/resume.routes');

const app = express();
app.use(express.json({ limit: '5mb' }));
app.use(cookieParser());
app.use('/api/resumes', resumeRoutes);
app.use(require('../middleware/errorMiddleware').errorHandler);

const signToken = (user) =>
    `Bearer ${jwt.sign({ id: user._id.toString(), role: user.role }, process.env.JWT_SECRET, { expiresIn: '15m' })}`;

// Minimal valid PDF magic-byte data URI (%PDF-1.4\n%%EOF)
const VALID_PDF_URI = `data:application/pdf;base64,${Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF').toString('base64')}`;
// Spoofed HTML payload disguised as application/pdf
const SPOOFED_PDF_URI = `data:application/pdf;base64,${Buffer.from('<html><script>alert(1)</script></html>').toString('base64')}`;

describe('Resumes API Integration Tests (/api/resumes)', () => {
    let college, studentA, studentB, tokenA, tokenB;

    beforeEach(async () => {
        college = await College.create({
            name: 'Resume Tech',
            rollNumberPattern: '^RES\\d{3}$',
            exampleFormat: 'RES001',
            isActive: true,
            subscriptionStatus: 'Active',
        });
        studentA = await User.create({
            name: 'Resume Student A',
            email: 'resa@test.com',
            password: 'password123',
            role: 'student',
            college: college._id,
            collegeRollNumber: 'RES001',
        });
        studentB = await User.create({
            name: 'Resume Student B',
            email: 'resb@test.com',
            password: 'password123',
            role: 'student',
            college: college._id,
            collegeRollNumber: 'RES002',
        });
        tokenA = signToken(studentA);
        tokenB = signToken(studentB);
    });

    it('rejects unauthenticated requests with 401', async () => {
        const res = await request(app).get('/api/resumes/my');
        expect(res.status).toBe(401);
    });

    it('rejects spoofed MIME content and accepts valid magic-byte PDF uploads', async () => {
        const spoofRes = await request(app)
            .post('/api/resumes')
            .set('Authorization', tokenA)
            .send({ name: 'Evil Resume', fileData: SPOOFED_PDF_URI });
        expect(spoofRes.status).toBe(400);

        const sigRes = await request(app)
            .get('/api/resumes/upload-signature')
            .set('Authorization', tokenA);
        expect(sigRes.status).toBe(200);
        expect(sigRes.body.data).toHaveProperty('configured');

        const uploadRes = await request(app)
            .post('/api/resumes')
            .set('Authorization', tokenA)
            .send({ name: 'Backend CV', fileData: VALID_PDF_URI });
        expect(uploadRes.status).toBe(201);
        const resumeId = uploadRes.body.data._id;

        const listRes = await request(app)
            .get('/api/resumes/my')
            .set('Authorization', tokenA);
        expect(listRes.status).toBe(200);
        expect(listRes.body.data.length).toBe(1);
        expect(listRes.body.data[0].name).toBe('Backend CV');

        // Student B cannot access Student A's resume directly
        const forbidGet = await request(app)
            .get(`/api/resumes/${resumeId}`)
            .set('Authorization', tokenB);
        expect(forbidGet.status).toBe(403);

        const defaultRes = await request(app)
            .put(`/api/resumes/${resumeId}/default`)
            .set('Authorization', tokenA);
        expect(defaultRes.status).toBe(200);

        const delRes = await request(app)
            .delete(`/api/resumes/${resumeId}`)
            .set('Authorization', tokenA);
        expect(delRes.status).toBe(200);
    });
});
