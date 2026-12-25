'use strict';

jest.mock('../../models/User');
jest.mock('../../models/College');
jest.mock('../../models/Job');
jest.mock('../../models/JobApplication');
jest.mock('../../models/Event');
jest.mock('../../models/Mentorship');
jest.mock('../../models/MockInterview');
jest.mock('../../models/Story');
jest.mock('../../models/Forum');
jest.mock('../../models/Connection');
jest.mock('../../models/Message');
jest.mock('../../models/Notification');
jest.mock('../../models/MentorSlot');
jest.mock('../../models/Resume');
jest.mock('../../models/Referral');
jest.mock('../../models/Bookmark');
jest.mock('../../models/PasswordReset');
jest.mock('../../models/RefreshToken');
jest.mock('../../config/redis', () => ({
    invalidatePattern: jest.fn().mockResolvedValue(null),
    getRedisClient: () => ({ isDummy: true }),
}));
jest.mock('../../shared/services/searchSync', () => ({
    syncToElasticsearch: jest.fn().mockResolvedValue(true),
    removeFromElasticsearch: jest.fn().mockResolvedValue(true),
    buildUserSearchDoc: jest.fn(() => ({})),
}));

const mockDestroy = jest.fn().mockResolvedValue({ result: 'ok' });
jest.mock('../../config/cloudinary', () => ({
    uploader: { destroy: mockDestroy },
}));
jest.mock('../../shared/config', () => ({
    cloudinary: {
        cloudName: 'demo-cloud',
        apiKey: 'k',
        apiSecret: 's',
        isConfigured: true,
    },
    server: { isProduction: false },
}));

const User = require('../../models/User');
const College = require('../../models/College');
const Job = require('../../models/Job');
const Event = require('../../models/Event');
const Mentorship = require('../../models/Mentorship');
const MockInterview = require('../../models/MockInterview');
const Story = require('../../models/Story');
const Forum = require('../../models/Forum');
const MentorSlot = require('../../models/MentorSlot');
const Resume = require('../../models/Resume');
const profileService = require('../../modules/profile/profile.service');
const collegeService = require('../../modules/colleges/college.service');
const { removeFromElasticsearch } = require('../../shared/services/searchSync');

const chainSelectLean = (val) => ({
    select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(val) }),
});

describe('Task 3.3 — Model Indexes & Cascade Cleanup Unit Suite (MED-06, MED-07)', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        for (const M of [Job, require('../../models/JobApplication'), Event, Mentorship, MockInterview, Story, Forum,
            require('../../models/Connection'), require('../../models/Message'), require('../../models/Notification'),
            MentorSlot, Resume, require('../../models/Referral'), require('../../models/Bookmark'),
            require('../../models/PasswordReset'), require('../../models/RefreshToken')]) {
            if (M.deleteMany) M.deleteMany.mockResolvedValue({});
        }
        User.updateMany.mockResolvedValue({});
        Event.updateMany.mockResolvedValue({});
        Forum.updateMany.mockResolvedValue({});
        Story.updateMany.mockResolvedValue({});
        MentorSlot.updateMany.mockResolvedValue({});
        User.findByIdAndDelete.mockResolvedValue({});
    });

    it('MED-06: schema indexes match optimized query & uniqueness definitions', () => {
        const NotificationActual = jest.requireActual('../../models/Notification');
        const ResumeActual = jest.requireActual('../../models/Resume');
        const CollegeActual = jest.requireActual('../../models/College');
        const UserActual = jest.requireActual('../../models/User');
        const ForumActual = jest.requireActual('../../models/Forum');
        const JobActual = jest.requireActual('../../models/Job');

        const hasIndex = (model, keys) =>
            model.schema.indexes().some(([spec]) => JSON.stringify(spec) === JSON.stringify(keys));

        expect(hasIndex(NotificationActual, { user: 1, createdAt: -1 })).toBe(true);
        expect(hasIndex(ResumeActual, { student: 1, createdAt: -1 })).toBe(true);
        expect(ResumeActual.schema.indexes().some(([spec, opts]) => spec.student === 1 && opts.unique && opts.partialFilterExpression?.isDefault === true)).toBe(true);
        expect(CollegeActual.schema.indexes().some(([spec, opts]) => spec.name === 1 && opts.unique && opts.collation?.strength === 2)).toBe(true);
        expect(hasIndex(UserActual, { college: 1 })).toBe(true);
        expect(hasIndex(UserActual, { createdAt: -1, _id: 1 })).toBe(true);
        expect(hasIndex(ForumActual, { createdAt: -1, _id: 1 })).toBe(true);
        expect(hasIndex(JobActual, { createdAt: -1, _id: 1 })).toBe(true);
    });

    it('MED-07: deleteAccount frees booked MentorSlots, cleans Cloudinary assets, and removes stale userId refs', async () => {
        Mentorship.find.mockReturnValue(chainSelectLean([{ slot: 'slot_m1' }]));
        MockInterview.find.mockReturnValue(chainSelectLean([{ slot: 'slot_i2' }]));
        Resume.find.mockReturnValue(chainSelectLean([
            {
                fileData: 'https://res.cloudinary.com/demo-cloud/raw/upload/v1/alumniconnect/resumes/u1/cv.pdf',
                cloudinaryPublicId: 'alumniconnect/resumes/u1/cv',
            },
        ]));
        User.findById.mockReturnValue(chainSelectLean({
            profilePicture: 'https://res.cloudinary.com/demo-cloud/image/upload/v1/alumniconnect/profiles/avatar1.png',
        }));
        Job.find.mockReturnValue(chainSelectLean([{ _id: 'job_1' }]));
        Event.find.mockReturnValue(chainSelectLean([{ _id: 'evt_1' }]));
        Story.find.mockReturnValue(chainSelectLean([{ _id: 'sto_1' }]));
        Forum.find.mockReturnValue(chainSelectLean([{ _id: 'frm_1' }]));

        await profileService.deleteAccount('u1');

        expect(MentorSlot.updateMany).toHaveBeenCalledWith(
            { _id: { $in: ['slot_m1', 'slot_i2'] } },
            { isBooked: false }
        );
        expect(mockDestroy).toHaveBeenCalledWith('alumniconnect/profiles/avatar1');
        expect(mockDestroy).toHaveBeenCalledWith('alumniconnect/resumes/u1/cv', { resource_type: 'raw' });
        expect(User.updateMany).toHaveBeenCalledWith({ blockedUsers: 'u1' }, { $pull: { blockedUsers: 'u1' } });
        expect(Event.updateMany).toHaveBeenCalledWith({ rsvps: 'u1' }, { $pull: { rsvps: 'u1' } });
        expect(Story.updateMany).toHaveBeenCalledWith({ likes: 'u1' }, { $pull: { likes: 'u1' }, $inc: { likeCount: -1 } });
        expect(Forum.updateMany).toHaveBeenCalledWith({ upvotes: 'u1' }, { $pull: { upvotes: 'u1' }, $inc: { upvoteCount: -1 } });
        expect(Forum.updateMany).toHaveBeenCalledWith(
            { 'replies.author': 'u1' },
            expect.any(Array)
        );
        expect(require('../../models/Bookmark').deleteMany).toHaveBeenCalledWith({
            $or: expect.arrayContaining([
                { user: 'u1' },
                { refId: 'u1', refModel: 'User' },
                { refId: { $in: ['job_1'] }, refModel: 'Job' },
                { refId: { $in: ['evt_1'] }, refModel: 'Event' },
                { refId: { $in: ['sto_1'] }, refModel: 'Story' },
                { refId: { $in: ['frm_1'] }, refModel: 'Forum' },
            ]),
        });
        expect(removeFromElasticsearch).toHaveBeenCalledWith('users', 'u1');
    });

    it('M-04: profileController.deleteAccount clears CSRF cookie along with auth cookies', async () => {
        const profileController = require('../../modules/profile/profile.controller');
        jest.spyOn(profileService, 'deleteAccount').mockResolvedValueOnce(undefined);

        const cookiesSet = [];
        const req = { user: { _id: 'u1' } };
        const res = {
            cookie: jest.fn((name, val, opts) => cookiesSet.push({ name, val, opts })),
            status: jest.fn().mockReturnThis(),
            json: jest.fn(),
        };
        const next = jest.fn();

        await profileController.deleteAccount(req, res, next);

        expect(next).not.toHaveBeenCalled();
        expect(cookiesSet.map((c) => c.name)).toEqual(expect.arrayContaining(['jwt', 'refreshToken', 'csrfToken']));
    });

    it('MED-07: deleteCollege blocks deleting colleges with linked users or community content, allows empty ones', async () => {
        const mockCol = { _id: 'col_1', deleteOne: jest.fn().mockResolvedValue(true) };
        College.findById.mockResolvedValue(mockCol);

        User.countDocuments.mockResolvedValueOnce(5);
        Event.countDocuments.mockResolvedValueOnce(1);
        Forum.countDocuments.mockResolvedValueOnce(0);
        Story.countDocuments.mockResolvedValueOnce(0);

        await expect(collegeService.deleteCollege('col_1')).rejects.toMatchObject({ statusCode: 400 });
        expect(mockCol.deleteOne).not.toHaveBeenCalled();

        User.countDocuments.mockResolvedValueOnce(0);
        Event.countDocuments.mockResolvedValueOnce(0);
        Forum.countDocuments.mockResolvedValueOnce(0);
        Story.countDocuments.mockResolvedValueOnce(0);

        await collegeService.deleteCollege('col_1');
        expect(mockCol.deleteOne).toHaveBeenCalledTimes(1);
    });
});
