'use strict';

jest.mock('../../models/User');
jest.mock('../../models/Event');
jest.mock('../../models/Forum');
jest.mock('../../models/Story');
jest.mock('../../models/Referral');
jest.mock('../../models/Resume');
jest.mock('../../models/Connection');
jest.mock('../../models/College');
jest.mock('../../config/redis', () => ({
    invalidatePattern: jest.fn().mockResolvedValue(null),
    getRedisClient: () => ({ isDummy: true }),
}));
jest.mock('../../utils/badgeService', () => ({
    checkAndAwardBadges: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../utils/emailService', () => ({
    sendOtpEmail: jest.fn().mockResolvedValue(undefined),
}));

const User = require('../../models/User');
const College = require('../../models/College');
const Event = require('../../models/Event');
const Forum = require('../../models/Forum');
const Story = require('../../models/Story');
const Referral = require('../../models/Referral');
const Connection = require('../../models/Connection');
const profileService = require('../../modules/profile/profile.service');
const matchService = require('../../modules/match/match.service');
const eventService = require('../../modules/events/event.service');
const forumService = require('../../modules/community/forum.service');
const storyService = require('../../modules/community/story.service');
const referralService = require('../../modules/referrals/referral.service');
const connectionService = require('../../modules/connections/connection.service');
const authService = require('../../modules/auth/auth.service');

describe('Task 3.1 — Tenant Isolation, Public Allowlists & Scoped Roll Numbers (HIGH-05, HIGH-07, HIGH-11)', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('HIGH-05: getProfileById & getAlumniById block cross-college access and strip private/internal fields', async () => {
        const requesterA = { _id: 'stu_A', role: 'student', college: 'col_A', blockedUsers: [] };

        // Cross-college profile attempt
        User.findById.mockReturnValueOnce({
            populate: jest.fn().mockReturnValue({
                select: jest.fn().mockReturnValue({
                    lean: jest.fn().mockResolvedValue({
                        _id: 'peer_B',
                        name: 'Peer B',
                        role: 'student',
                        college: { _id: 'col_B', name: 'College B' },
                        isSuspended: false,
                        blockedUsers: [],
                    }),
                }),
            }),
        });
        await expect(profileService.getProfileById('peer_B', requesterA)).rejects.toMatchObject({ statusCode: 403 });

        // Same-college verified alumni on getAlumniById succeeds without leaking email/roll/reports
        const selectAlumniMock = jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue({
                _id: 'alum_A',
                name: 'Verified Mentor',
                role: 'alumni',
                verificationStatus: 'Verified',
                college: { _id: 'col_A', name: 'College A' },
                isSuspended: false,
                blockedUsers: [],
            }),
        });
        User.findById.mockReturnValueOnce({
            populate: jest.fn().mockReturnValue({ select: selectAlumniMock }),
        });
        const alumni = await matchService.getAlumniById('alum_A', requesterA);
        expect(alumni.isSuspended).toBeUndefined();
        expect(alumni.blockedUsers).toBeUndefined();
        expect(selectAlumniMock.mock.calls[0][0]).not.toMatch(/\bemail\b/);
        expect(selectAlumniMock.mock.calls[0][0]).not.toMatch(/\bcollegeRollNumber\b/);

        // Unverified alumni on getAlumniById returns 404
        User.findById.mockReturnValueOnce({
            populate: jest.fn().mockReturnValue({
                select: jest.fn().mockReturnValue({
                    lean: jest.fn().mockResolvedValue({
                        _id: 'alum_pending',
                        role: 'alumni',
                        verificationStatus: 'Pending',
                        college: { _id: 'col_A' },
                        isSuspended: false,
                        blockedUsers: [],
                    }),
                }),
            }),
        });
        await expect(matchService.getAlumniById('alum_pending', requesterA)).rejects.toMatchObject({ statusCode: 404 });
    });

    it('HIGH-07: events and forums exclude confidential reports and block cross-college actions', async () => {
        const userA = { _id: 'stu_A', role: 'student', college: 'col_A', blockedUsers: [] };

        // Event list selects -reports
        const eventSelectMock = jest.fn().mockReturnValue({
            populate: jest.fn().mockReturnValue({
                sort: jest.fn().mockReturnValue({
                    skip: jest.fn().mockReturnValue({
                        limit: jest.fn().mockResolvedValue([]),
                    }),
                }),
            }),
        });
        Event.countDocuments.mockResolvedValue(0);
        Event.find.mockReturnValue({ select: eventSelectMock });
        await eventService.getAllEvents(userA, {});
        expect(eventSelectMock).toHaveBeenCalledWith('-reports');

        // Cross-college RSVP rejected with 403
        Event.findById.mockReturnValueOnce({
            select: jest.fn().mockReturnValue({
                lean: jest.fn().mockResolvedValue({ _id: 'ev_B', college: 'col_B', isActive: true }),
            }),
        });
        await expect(eventService.rsvpEvent('ev_B', userA)).rejects.toMatchObject({ statusCode: 403 });

        // Forum thread list & getThreadById exclude reports & enforce college boundary
        const forumSelectMock = jest.fn().mockReturnValue({
            populate: jest.fn().mockReturnValue({
                sort: jest.fn().mockReturnValue({
                    skip: jest.fn().mockReturnValue({
                        limit: jest.fn().mockResolvedValue([]),
                    }),
                }),
            }),
        });
        Forum.countDocuments.mockResolvedValue(0);
        Forum.find.mockReturnValue({ select: forumSelectMock });
        await forumService.getThreads(userA, {});
        expect(forumSelectMock).toHaveBeenCalledWith('-reports -replies.reports');

        Forum.findById.mockReturnValueOnce({
            select: jest.fn().mockReturnValue({
                populate: jest.fn().mockReturnValue({
                    populate: jest.fn().mockResolvedValue({ _id: 'th_B', college: 'col_B' }),
                }),
            }),
        });
        await expect(forumService.getThreadById('th_B', userA)).rejects.toMatchObject({ statusCode: 403 });

        // Cross-college story like rejected with 403
        Story.findById.mockReturnValueOnce({
            select: jest.fn().mockReturnValue({
                lean: jest.fn().mockResolvedValue({ _id: 'st_B', college: 'col_B', isPublished: true }),
            }),
        });
        await expect(storyService.likeStory('st_B', userA)).rejects.toMatchObject({ statusCode: 403 });
    });

    it('HIGH-07: referrals and connections enforce college boundaries, verification, and blocklists', async () => {
        const stuA = { _id: 'stu_A', role: 'student', college: 'col_A', blockedUsers: [] };

        // Referral to unverified alumni -> 403
        User.findById.mockReturnValueOnce({
            select: jest.fn().mockResolvedValue({
                _id: 'alum_A',
                role: 'alumni',
                isSuspended: false,
                verificationStatus: 'Pending',
                college: 'col_A',
                blockedUsers: [],
            }),
        });
        await expect(
            referralService.requestReferral({ alumniId: 'alum_A', jobTitle: 'SDE', company: 'Co' }, stuA)
        ).rejects.toMatchObject({ statusCode: 403 });

        // Connection to blocked or cross-college user -> 403
        User.findById
            .mockReturnValueOnce({ select: jest.fn().mockResolvedValue({ _id: 'stu_A', college: 'col_A', blockedUsers: [] }) })
            .mockReturnValueOnce({ select: jest.fn().mockResolvedValue({ _id: 'alum_B', role: 'alumni', college: 'col_B', blockedUsers: [], isSuspended: false }) });

        await expect(connectionService.sendRequest('stu_A', 'alum_B')).rejects.toMatchObject({ statusCode: 403 });
        expect(Connection.create).not.toHaveBeenCalled();
    });

    it('HIGH-11: roll number duplicate lookup is scoped per college in authService', async () => {
        College.findById.mockResolvedValue({ _id: 'col_B', name: 'College B', rollNumberPattern: '^\\d{2}CS\\d{3}$', exampleFormat: '21CS001' });
        User.findOne
            .mockResolvedValueOnce(null) // email check
            .mockResolvedValueOnce(null); // college-scoped roll check
        User.create.mockResolvedValue({
            _id: 'new_u',
            name: 'Student B',
            email: 'b@colb.edu',
            role: 'student',
            college: 'col_B',
            toObject: () => ({ _id: 'new_u', name: 'Student B', email: 'b@colb.edu', role: 'student', college: 'col_B' }),
        });

        await authService.registerDirectly({
            name: 'Student B',
            email: 'b@colb.edu',
            password: 'password123',
            role: 'student',
            college: 'col_B',
            collegeRollNumber: '21CS001',
        });

        expect(User.findOne).toHaveBeenNthCalledWith(2, { college: 'col_B', collegeRollNumber: '21CS001' });
        expect(Referral.create).not.toHaveBeenCalled();
    });
});
