'use strict';

jest.mock('../../models/User');
jest.mock('../../models/Job');
jest.mock('../../models/Mentorship');
jest.mock('../../models/Story');
jest.mock('../../models/Event');
jest.mock('../../models/Forum');
jest.mock('../../models/JobApplication');
jest.mock('../../models/Bookmark');
jest.mock('../../models/RefreshToken');
jest.mock('../../models/AuditLog');
jest.mock('../../models/Message');
jest.mock('../../config/redis', () => ({
    invalidatePattern: jest.fn().mockResolvedValue(null),
}));
jest.mock('../../shared/services/searchSync', () => ({
    syncToElasticsearch: jest.fn().mockResolvedValue(true),
    removeFromElasticsearch: jest.fn().mockResolvedValue(true),
    buildUserSearchDoc: jest.fn((u) => ({ name: u.name })),
}));

jest.mock('../../modules/profile/profile.service', () => ({
    deleteAccount: jest.fn().mockResolvedValue(undefined),
}));

const User = require('../../models/User');
const Job = require('../../models/Job');
const Event = require('../../models/Event');
const JobApplication = require('../../models/JobApplication');
const Bookmark = require('../../models/Bookmark');
const RefreshToken = require('../../models/RefreshToken');
const AuditLog = require('../../models/AuditLog');
const { invalidatePattern } = require('../../config/redis');
const { removeFromElasticsearch } = require('../../shared/services/searchSync');
const { deleteAccount } = require('../../modules/profile/profile.service');
const adminService = require('../../modules/admin/admin.service');

describe('Task 2.5 — Admin Moderation, Cache Eviction & Suspension Revocation Unit Suite', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        AuditLog.create.mockResolvedValue({});
        RefreshToken.updateMany.mockResolvedValue({ modifiedCount: 1 });
        JobApplication.deleteMany.mockResolvedValue({});
        Bookmark.deleteMany.mockResolvedValue({});
    });

    it('toggleSuspend revokes all active RefreshTokens and invalidates caches when suspending a user', async () => {
        const userDoc = {
            _id: 'usr_1',
            name: 'Bob',
            role: 'student',
            isSuspended: false,
            save: jest.fn().mockResolvedValue(true),
        };
        User.findById.mockResolvedValue(userDoc);

        const updated = await adminService.toggleSuspend('usr_1', { _id: 'adm_1' }, '127.0.0.1');

        expect(updated.isSuspended).toBe(true);
        expect(RefreshToken.updateMany).toHaveBeenCalledWith(
            { userId: 'usr_1', isRevoked: false },
            { isRevoked: true }
        );
        expect(invalidatePattern).toHaveBeenCalledWith('__express__:*:/api/admin/analytics*');
        expect(invalidatePattern).toHaveBeenCalledWith('__express__:*:/api/match*');
    });

    it('getReportedJobs queries only Pending/Under Review reports and paginates', async () => {
        const limitMock = jest.fn().mockResolvedValue([{ _id: 'job_1', title: 'SDE' }]);
        const skipMock = jest.fn().mockReturnValue({ limit: limitMock });
        const sortMock = jest.fn().mockReturnValue({ skip: skipMock });
        const pop2Mock = jest.fn().mockReturnValue({ sort: sortMock });
        const pop1Mock = jest.fn().mockReturnValue({ populate: pop2Mock });

        Job.find.mockReturnValue({ populate: pop1Mock });
        Job.countDocuments.mockResolvedValue(15);

        const res = await adminService.getReportedJobs({ page: '2', limit: '5' });

        expect(Job.find).toHaveBeenCalledWith({
            reports: { $elemMatch: { status: { $in: ['Pending', 'Under Review'] } } },
        });
        expect(skipMock).toHaveBeenCalledWith(5);
        expect(limitMock).toHaveBeenCalledWith(5);
        expect(res).toMatchObject({ page: 2, total: 15, totalPages: 3 });
    });

    it('getVerificationQueue omits heavy idProof blobs and getUserIdProof fetches on demand', async () => {
        const limitMock = jest.fn().mockResolvedValue([{ _id: 'alum_1', name: 'Alice' }]);
        const skipMock = jest.fn().mockReturnValue({ limit: limitMock });
        const sortMock = jest.fn().mockReturnValue({ skip: skipMock });
        const popMock = jest.fn().mockReturnValue({ sort: sortMock });
        const selectMock = jest.fn().mockReturnValue({ populate: popMock });
        User.find.mockReturnValue({ select: selectMock });
        User.countDocuments.mockResolvedValue(1);

        await adminService.getVerificationQueue({ page: '1', limit: '25' });
        expect(selectMock).toHaveBeenCalled();
        expect(selectMock.mock.calls[0][0]).not.toMatch(/\bidProof\b/);

        User.findById.mockReturnValue({
            select: jest.fn().mockReturnValue({
                lean: jest.fn().mockResolvedValue({ _id: 'alum_1', idProof: 'data:image/png;base64,AAA' }),
            }),
        });
        const proof = await adminService.getUserIdProof('alum_1');
        expect(proof).toEqual({ _id: 'alum_1', idProof: 'data:image/png;base64,AAA' });
    });

    it('resolveReport rejects story type, blocks removing admin user, invalidates caches, and cascades job removal', async () => {
        await expect(
            adminService.resolveReport('story', 's1', 'r1', 'dismiss', { _id: 'adm_1' }, '127.0.0.1')
        ).rejects.toThrow(/invalid report type/i);

        // Protect admin account from remove action
        User.findById.mockResolvedValue({
            _id: 'adm_2',
            role: 'admin',
            reports: { id: jest.fn().mockReturnValue({ _id: 'r1', status: 'Pending' }) },
            deleteOne: jest.fn(),
        });
        await expect(
            adminService.resolveReport('user', 'adm_2', 'r1', 'remove', { _id: 'adm_1' }, '127.0.0.1')
        ).rejects.toThrow(/cannot remove admin/i);

        // Removing reported job invalidates ANALYTICS, MATCH, and JOB caches + cascades cleanup
        const jobDoc = {
            _id: 'job_77',
            postedBy: 'alum_1',
            reports: { id: jest.fn().mockReturnValue({ _id: 'r2', status: 'Pending' }) },
            deleteOne: jest.fn().mockResolvedValue(true),
        };
        Job.findById.mockResolvedValue(jobDoc);
        User.findById.mockResolvedValue({ _id: 'alum_1', role: 'alumni' });

        await adminService.resolveReport('job', 'job_77', 'r2', 'remove', { _id: 'adm_1' }, '127.0.0.1');

        expect(jobDoc.deleteOne).toHaveBeenCalledTimes(1);
        expect(JobApplication.deleteMany).toHaveBeenCalledWith({ job: 'job_77' });
        expect(Bookmark.deleteMany).toHaveBeenCalledWith({ refId: 'job_77', refModel: 'Job' });
        expect(removeFromElasticsearch).toHaveBeenCalledWith('jobs', 'job_77');
        expect(invalidatePattern).toHaveBeenCalledWith('__express__:*:/api/jobs*');
        expect(invalidatePattern).toHaveBeenCalledWith('__express__:*:/api/admin/analytics*');
        expect(invalidatePattern).toHaveBeenCalledWith('__express__:*:/api/match*');

        // H-01: Removing reported event deletes bookmarks with refId/refModel
        const eventDoc = {
            _id: 'evt_1',
            createdBy: 'alum_1',
            reports: { id: jest.fn().mockReturnValue({ _id: 'r3', status: 'Pending' }) },
            deleteOne: jest.fn().mockResolvedValue(true),
        };
        Event.findById.mockResolvedValue(eventDoc);
        await adminService.resolveReport('event', 'evt_1', 'r3', 'remove', { _id: 'adm_1' }, '127.0.0.1');
        expect(eventDoc.deleteOne).toHaveBeenCalledTimes(1);
        expect(Bookmark.deleteMany).toHaveBeenCalledWith({ refId: 'evt_1', refModel: 'Event' });

        // H-02: Removing reported non-admin user runs full profileService.deleteAccount cascade
        const studentDoc = {
            _id: 'stu_9',
            role: 'student',
            reports: { id: jest.fn().mockReturnValue({ _id: 'r4', status: 'Pending' }) },
            deleteOne: jest.fn(),
        };
        User.findById.mockResolvedValue(studentDoc);
        await adminService.resolveReport('user', 'stu_9', 'r4', 'remove', { _id: 'adm_1' }, '127.0.0.1');
        expect(deleteAccount).toHaveBeenCalledWith('stu_9');
        expect(studentDoc.deleteOne).not.toHaveBeenCalled();
    });
});
