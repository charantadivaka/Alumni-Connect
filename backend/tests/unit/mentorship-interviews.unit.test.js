'use strict';

jest.mock('../../models/Mentorship');
jest.mock('../../models/MockInterview');
jest.mock('../../models/MentorSlot');
jest.mock('../../models/User');
jest.mock('../../utils/badgeService', () => ({
    checkAndAwardBadges: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../utils/emailService', () => ({
    sendMentorshipAcceptedEmail: jest.fn().mockResolvedValue(undefined),
}));

const Mentorship = require('../../models/Mentorship');
const MockInterview = require('../../models/MockInterview');
const MentorSlot = require('../../models/MentorSlot');
const User = require('../../models/User');
const mentorshipService = require('../../modules/mentorship/mentorship.service');
const interviewService = require('../../modules/interviews/interview.service');
const slotService = require('../../modules/mentorship/slot.service');

const mockPopulateChain = (value) => {
    const chain = {
        populate: jest.fn(),
    };
    chain.populate.mockReturnValueOnce(chain);
    chain.populate.mockReturnValueOnce(chain);
    chain.populate.mockResolvedValueOnce(value);
    return chain;
};

describe('Task 2.4 — Mentorship, Interview & Slot Integrity Unit Suite (HIGH-13)', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('respondToSession releases replaced pre-booked slot when accepting with a different slotId', async () => {
        const existingSession = {
            _id: 'sess_1',
            alumni: 'alum_1',
            status: 'Pending',
            slot: 'old_slot_1',
        };
        Mentorship.findById.mockResolvedValue(existingSession);
        MentorSlot.findOneAndUpdate.mockResolvedValue({ _id: 'new_slot_2', isBooked: true });
        MentorSlot.findByIdAndUpdate.mockResolvedValue({ _id: 'old_slot_1', isBooked: false });

        const updatedDoc = {
            _id: 'sess_1',
            status: 'Accepted',
            slot: { _id: 'new_slot_2', date: '2030-01-10', startTime: '10:00', duration: 45 },
            student: { _id: 'stu_1', name: 'Student', email: 's@test.com' },
            alumni: { _id: 'alum_1', name: 'Alumni' },
            topic: 'Career Prep',
        };
        Mentorship.findOneAndUpdate.mockReturnValue(mockPopulateChain(updatedDoc));

        const res = await mentorshipService.respondToSession('sess_1', 'Accepted', 'new_slot_2', { _id: 'alum_1' });

        expect(MentorSlot.findOneAndUpdate).toHaveBeenCalledWith(
            { _id: 'new_slot_2', alumni: 'alum_1', isBooked: false, type: { $in: ['Mentorship', 'Both'] } },
            { isBooked: true },
            { new: true }
        );
        expect(MentorSlot.findByIdAndUpdate).toHaveBeenCalledWith('old_slot_1', { isBooked: false });
        expect(res.status).toBe('Accepted');
    });

    it('respondToSession rolls back newly claimed slot when atomic transition loses race', async () => {
        Mentorship.findById.mockResolvedValue({
            _id: 'sess_1',
            alumni: 'alum_1',
            status: 'Pending',
            slot: null,
        });
        MentorSlot.findOneAndUpdate.mockResolvedValue({ _id: 'slot_9', isBooked: true });
        MentorSlot.findByIdAndUpdate.mockResolvedValue({ _id: 'slot_9', isBooked: false });
        Mentorship.findOneAndUpdate.mockReturnValue(mockPopulateChain(null));

        await expect(
            mentorshipService.respondToSession('sess_1', 'Accepted', 'slot_9', { _id: 'alum_1' })
        ).rejects.toThrow(/only pending mentorship requests/i);

        expect(MentorSlot.findByIdAndUpdate).toHaveBeenCalledWith('slot_9', { isBooked: false });
    });

    it('completeSession uses atomic Accepted -> Completed transition so concurrent completion cannot double-increment stats', async () => {
        Mentorship.findById.mockResolvedValue({ _id: 'sess_1', alumni: 'alum_1', status: 'Accepted' });
        Mentorship.findOneAndUpdate
            .mockResolvedValueOnce({ _id: 'sess_1', alumni: 'alum_1', status: 'Completed' })
            .mockResolvedValueOnce(null);
        User.findByIdAndUpdate.mockResolvedValue({});

        await expect(mentorshipService.completeSession('sess_1', 'Great call', { _id: 'alum_1' })).resolves.toMatchObject({
            status: 'Completed',
        });
        await expect(mentorshipService.completeSession('sess_1', 'Duplicate', { _id: 'alum_1' })).rejects.toThrow(
            /only accepted mentorship sessions/i
        );

        expect(User.findByIdAndUpdate).toHaveBeenCalledTimes(1);
    });

    it('respondInterview releases replaced slot on Accept and submitFeedback enforces valid integer rating 1-5 atomically', async () => {
        MockInterview.findById.mockResolvedValue({
            _id: 'iv_1',
            alumni: 'alum_1',
            status: 'Pending',
            slot: 'old_iv_slot',
        });
        MentorSlot.findOneAndUpdate.mockResolvedValue({ _id: 'new_iv_slot', isBooked: true });
        MentorSlot.findByIdAndUpdate.mockResolvedValue({ _id: 'old_iv_slot', isBooked: false });
        MockInterview.findOneAndUpdate.mockReturnValue(
            mockPopulateChain({ _id: 'iv_1', status: 'Accepted', student: { _id: 'stu_1' }, slot: { _id: 'new_iv_slot' } })
        );

        await interviewService.respondInterview('iv_1', 'Accepted', 'new_iv_slot', { _id: 'alum_1' });
        expect(MentorSlot.findByIdAndUpdate).toHaveBeenCalledWith('old_iv_slot', { isBooked: false });

        await expect(
            interviewService.submitFeedback('iv_1', { strengths: 'Good' }, { _id: 'alum_1' })
        ).rejects.toThrow(/rating must be an integer between 1 and 5/i);
        await expect(
            mentorshipService.submitFeedback('sess_1', 6, 'Nice', { _id: 'stu_1' })
        ).rejects.toThrow(/rating must be an integer between 1 and 5/i);
    });

    it('slot.service rejects same-day past times and maps duplicate unique index error cleanly', async () => {
        const now = new Date();
        const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        const pastMin = Math.max(0, now.getHours() * 60 + now.getMinutes() - 1);
        const pastTime = `${String(Math.floor(pastMin / 60)).padStart(2, '0')}:${String(pastMin % 60).padStart(2, '0')}`;

        if (now.getHours() > 0 || now.getMinutes() > 0) {
            await expect(
                slotService.createSlot({ date: todayStr, startTime: pastTime, duration: 45 }, 'alum_1')
            ).rejects.toThrow(/in the past/i);
        }

        const futureDate = '2099-05-20';
        MentorSlot.find.mockReturnValue({ lean: jest.fn().mockResolvedValue([]) });
        MentorSlot.create.mockRejectedValue(Object.assign(new Error('dup'), { code: 11000 }));

        await expect(
            slotService.createSlot({ date: futureDate, startTime: '14:00', duration: 45 }, 'alum_1')
        ).rejects.toThrow(/already exists/i);
    });

    it('H-05: requestSession, bookInterview, and getAlumniSlots enforce college isolation, blocklists, and future dates', async () => {
        const studentA = { _id: 'stu_A', role: 'student', college: 'col_A', blockedUsers: [] };
        const alumniB = { _id: 'alum_B', role: 'alumni', college: 'col_B', isSuspended: false, blockedUsers: [] };
        const alumniABlocked = { _id: 'alum_A', role: 'alumni', college: 'col_A', isSuspended: false, blockedUsers: ['stu_A'] };

        // Cross-college mentorship blocked (403)
        User.findById.mockReturnValueOnce({ select: jest.fn().mockResolvedValue(alumniB) });
        await expect(
            mentorshipService.requestSession({ alumniId: 'alum_B', topic: 'Career' }, studentA)
        ).rejects.toMatchObject({ statusCode: 403 });

        // Blocked alumni interview rejected (403)
        User.findById.mockReturnValueOnce({ select: jest.fn().mockResolvedValue(alumniABlocked) });
        await expect(
            interviewService.bookInterview({ alumniId: 'alum_A', interviewType: 'Technical' }, studentA)
        ).rejects.toMatchObject({ statusCode: 403 });

        // Cross-college slot listing blocked (403)
        User.findById.mockReturnValueOnce({ select: jest.fn().mockResolvedValue(alumniB) });
        await expect(
            slotService.getAlumniSlots('alum_B', studentA)
        ).rejects.toMatchObject({ statusCode: 403 });

        // Same-college slot listing filters to date >= today
        const alumniA = { _id: 'alum_A', role: 'alumni', college: 'col_A', isSuspended: false, blockedUsers: [] };
        User.findById.mockReturnValueOnce({ select: jest.fn().mockResolvedValue(alumniA) });
        MentorSlot.find.mockReturnValueOnce({ sort: jest.fn().mockResolvedValue([]) });
        await slotService.getAlumniSlots('alum_A', studentA);
        expect(MentorSlot.find).toHaveBeenCalledWith(
            expect.objectContaining({
                alumni: 'alum_A',
                isBooked: false,
                date: { $gte: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) },
            })
        );
    });
});
