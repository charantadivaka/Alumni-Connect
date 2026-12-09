'use strict';

jest.mock('../../models/User');
jest.mock('../../models/Job');
jest.mock('../../models/Mentorship');
jest.mock('../../models/MockInterview');
jest.mock('../../models/Story');
jest.mock('../../models/Event');
jest.mock('../../models/Forum');
jest.mock('../../models/JobApplication');
jest.mock('../../models/AuditLog');
jest.mock('../../config/redis', () => ({
    invalidatePattern: jest.fn().mockResolvedValue(null),
}));

const User = require('../../models/User');
const Job = require('../../models/Job');
const Mentorship = require('../../models/Mentorship');
const MockInterview = require('../../models/MockInterview');
const adminService = require('../../modules/admin/admin.service');

describe('Admin Analytics Growth & Breakdown Unit Suite', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('getUserGrowth zero-fills missing calendar days and computes daily totals', async () => {
        const todayStr = new Date().toISOString().slice(0, 10);
        User.aggregate.mockResolvedValue([
            { _id: { date: todayStr, role: 'student' }, count: 4 },
            { _id: { date: todayStr, role: 'alumni' }, count: 2 },
        ]);

        const series = await adminService.getUserGrowth(7);

        expect(series).toHaveLength(7);
        for (let i = 1; i < series.length; i++) {
            expect(series[i].date > series[i - 1].date).toBe(true);
        }
        expect(series[0]).toMatchObject({ students: 0, alumni: 0, total: 0 });
        expect(series[6]).toEqual({ date: todayStr, students: 4, alumni: 2, total: 6 });
    });

    it('getUserGrowth clamps oversized day windows to 365 days', async () => {
        User.aggregate.mockResolvedValue([]);
        const series = await adminService.getUserGrowth(5000);
        expect(series).toHaveLength(365);
    });

    it('getAnalyticsCharts returns structured mentorship/interview funnels, job types, and verification breakdown', async () => {
        Mentorship.aggregate.mockResolvedValue([
            { _id: 'Pending', count: 5 },
            { _id: 'Completed', count: 12 },
        ]);
        MockInterview.aggregate.mockResolvedValue([
            { _id: 'Accepted', count: 3 },
            { _id: 'Completed', count: 7 },
        ]);
        Job.aggregate.mockResolvedValue([
            { _id: 'Full-time', count: 14 },
            { _id: 'Internship', count: 6 },
        ]);
        User.aggregate.mockResolvedValue([
            { _id: 'Verified', count: 25 },
            { _id: 'Pending', count: 4 },
        ]);

        const charts = await adminService.getAnalyticsCharts();

        expect(charts.mentorshipFunnel).toEqual([
            { stage: 'Pending', count: 5 },
            { stage: 'Accepted', count: 0 },
            { stage: 'Completed', count: 12 },
            { stage: 'Rejected', count: 0 },
            { stage: 'Cancelled', count: 0 },
        ]);
        expect(charts.interviewFunnel).toEqual([
            { stage: 'Pending', count: 0 },
            { stage: 'Accepted', count: 3 },
            { stage: 'Completed', count: 7 },
            { stage: 'Rejected', count: 0 },
        ]);
        expect(charts.jobTypes).toEqual([
            { name: 'Full-time', value: 14 },
            { name: 'Internship', value: 6 },
        ]);
        expect(charts.verificationBreakdown).toEqual([
            { name: 'Verified', value: 25 },
            { name: 'Pending', value: 4 },
            { name: 'Rejected', value: 0 },
        ]);
    });
});
