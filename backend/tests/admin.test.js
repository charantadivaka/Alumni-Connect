'use strict';

const request = require('supertest');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const College = require('../models/College');
const User = require('../models/User');
const Job = require('../models/Job');
const AuditLog = require('../models/AuditLog');

jest.mock('../config/redis', () => ({
    getRedisClient: () => ({ isDummy: true }),
    invalidatePattern: jest.fn().mockResolvedValue(null),
    cacheMiddleware: () => (req, res, next) => next(),
}));

const adminRoutes = require('../modules/admin/admin.routes');

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use('/api/admin', adminRoutes);
app.use(require('../middleware/errorMiddleware').errorHandler);

const signToken = (user) =>
    `Bearer ${jwt.sign({ id: user._id.toString(), role: user.role }, process.env.JWT_SECRET, { expiresIn: '15m' })}`;

describe('Admin API Integration Tests (/api/admin)', () => {
    let college, admin, student, pendingAlumni, adminToken, studentToken;

    beforeEach(async () => {
        college = await College.create({
            name: 'Admin Univ',
            rollNumberPattern: '^ADM\\d{3}$',
            exampleFormat: 'ADM001',
            isActive: true,
            subscriptionStatus: 'Active',
        });
        admin = await User.create({
            name: 'Platform Admin',
            email: 'padmin@test.com',
            password: 'password123',
            role: 'admin',
            collegeRollNumber: 'ADMIN-01',
        });
        student = await User.create({
            name: 'Regular Student',
            email: 'astudent@test.com',
            password: 'password123',
            role: 'student',
            college: college._id,
            collegeRollNumber: 'ADM001',
        });
        pendingAlumni = await User.create({
            name: 'Pending Alumni',
            email: 'apending@test.com',
            password: 'password123',
            role: 'alumni',
            college: college._id,
            collegeRollNumber: 'ADM002',
            verificationStatus: 'Pending',
            idProof: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==',
        });
        adminToken = signToken(admin);
        studentToken = signToken(student);
    });

    it('rejects unauthenticated and non-admin callers with 401 and 403', async () => {
        const noAuth = await request(app).get('/api/admin/users');
        expect(noAuth.status).toBe(401);

        const forbidden = await request(app)
            .get('/api/admin/users')
            .set('Authorization', studentToken);
        expect(forbidden.status).toBe(403);
    });

    it('manages users, verification queue, id-proof loading, verification, and suspension with audit logs', async () => {
        const usersRes = await request(app)
            .get('/api/admin/users')
            .set('Authorization', adminToken);
        expect(usersRes.status).toBe(200);
        expect(usersRes.body.data.users.length).toBeGreaterThanOrEqual(3);
        usersRes.body.data.users.forEach((u) => {
            expect(u.password).toBeUndefined();
            expect(u.idProof).toBeUndefined();
        });

        const queueRes = await request(app)
            .get('/api/admin/verifications')
            .set('Authorization', adminToken);
        expect(queueRes.status).toBe(200);
        expect(queueRes.body.data.queue.length).toBe(1);
        expect(queueRes.body.data.queue[0].idProof).toBeUndefined();

        const proofRes = await request(app)
            .get(`/api/admin/users/${pendingAlumni._id}/id-proof`)
            .set('Authorization', adminToken);
        expect(proofRes.status).toBe(200);
        expect(proofRes.body.data.idProof).toContain('data:image/png;base64');

        const verifyRes = await request(app)
            .put(`/api/admin/users/${pendingAlumni._id}/verify`)
            .set('Authorization', adminToken)
            .send({ status: 'Verified' });
        expect(verifyRes.status).toBe(200);
        expect(verifyRes.body.data.verificationStatus).toBe('Verified');

        const suspendRes = await request(app)
            .put(`/api/admin/users/${pendingAlumni._id}/suspend`)
            .set('Authorization', adminToken);
        expect(suspendRes.status).toBe(200);
        expect(suspendRes.body.data.isSuspended).toBe(true);

        const logs = await AuditLog.find({ targetId: pendingAlumni._id });
        expect(logs.length).toBe(2);
    });

    it('returns analytics summary, charts, growth series, and resolves reported content', async () => {
        const job = await Job.create({
            title: 'Reported Role',
            company: 'Spam Corp',
            description: 'Suspicious job posting requiring upfront payment.',
            postedBy: pendingAlumni._id,
            status: 'Active',
            reports: [{
                reportedBy: student._id,
                reason: 'Suspicious posting',
                status: 'Pending',
            }],
        });
        const reportId = job.reports[0]._id;

        const [analyticsRes, chartsRes, growthRes, reportsRes] = await Promise.all([
            request(app).get('/api/admin/analytics').set('Authorization', adminToken),
            request(app).get('/api/admin/analytics/charts').set('Authorization', adminToken),
            request(app).get('/api/admin/growth').set('Authorization', adminToken),
            request(app).get('/api/admin/reports/jobs').set('Authorization', adminToken),
        ]);

        expect(analyticsRes.status).toBe(200);
        expect(typeof analyticsRes.body.data.averageApplicationsPerJob).toBe('number');
        expect(chartsRes.status).toBe(200);
        expect(Array.isArray(chartsRes.body.data.mentorshipFunnel)).toBe(true);
        expect(growthRes.status).toBe(200);
        expect(Array.isArray(growthRes.body.data)).toBe(true);
        expect(reportsRes.status).toBe(200);
        expect(reportsRes.body.data.items.length).toBe(1);

        const resolveRes = await request(app)
            .post(`/api/admin/reports/job/${job._id}/${reportId}/resolve`)
            .set('Authorization', adminToken)
            .send({ action: 'dismiss' });
        expect(resolveRes.status).toBe(200);
    });
});
