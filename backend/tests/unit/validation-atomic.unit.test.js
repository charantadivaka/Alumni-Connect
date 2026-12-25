'use strict';

jest.mock('../../models/User');
jest.mock('../../models/College');
jest.mock('../../models/Job');
jest.mock('../../models/JobApplication');
jest.mock('../../models/Bookmark');
jest.mock('../../models/Event');
jest.mock('../../models/Forum');
jest.mock('../../models/Story');
jest.mock('../../models/Message');
jest.mock('../../models/Connection');
jest.mock('../../models/Referral');
jest.mock('../../config/redis', () => ({
    invalidatePattern: jest.fn().mockResolvedValue(null),
    getRedisClient: () => ({ isDummy: true }),
}));
jest.mock('../../shared/services/searchSync', () => ({
    syncToElasticsearch: jest.fn().mockResolvedValue(true),
    buildUserSearchDoc: jest.fn(() => ({})),
}));
jest.mock('../../utils/badgeService', () => ({
    checkAndAwardBadges: jest.fn().mockResolvedValue(undefined),
}));

const User = require('../../models/User');
const College = require('../../models/College');
const Job = require('../../models/Job');
const JobApplication = require('../../models/JobApplication');
const Event = require('../../models/Event');
const Forum = require('../../models/Forum');
const Story = require('../../models/Story');
const Message = require('../../models/Message');
const Referral = require('../../models/Referral');

const { isPublicHttpUrl, validateOptionalAsset, ID_PROOF_MIMES } = require('../../shared/utils/fileValidation');
const profileService = require('../../modules/profile/profile.service');
const eventService = require('../../modules/events/event.service');
const forumService = require('../../modules/community/forum.service');
const storyService = require('../../modules/community/story.service');
const jobService = require('../../modules/jobs/job.service');
const messageService = require('../../modules/messages/message.service');
const referralService = require('../../modules/referrals/referral.service');

describe('Task 3.2 — Validation, Magic-Byte Checks, Atomic Updates & Pagination (MED-02, MED-09, LOW-06, INFO-01)', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('MED-02 & INFO-01: blocks SSRF/internal URLs and spoofed base64 magic bytes', () => {
        expect(isPublicHttpUrl('https://linkedin.com/in/ada')).toBe(true);
        expect(isPublicHttpUrl('http://127.0.0.1:5000/admin')).toBe(false);
        expect(isPublicHttpUrl('http://169.254.169.254/latest/meta-data')).toBe(false);
        expect(isPublicHttpUrl('http://localhost:3000')).toBe(false);
        expect(isPublicHttpUrl('javascript:alert(1)')).toBe(false);

        const spoofedPdf = `data:application/pdf;base64,${Buffer.from('<script>alert(1)</script>').toString('base64')}`;
        expect(() =>
            validateOptionalAsset(spoofedPdf, { allowedMimes: ID_PROOF_MIMES, maxBytes: 1024 * 1024, label: 'ID proof' })
        ).toThrow(/do not match the declared file type/i);
    });

    it('MED-02: updateProfile enforces college rollNumberPattern against stored college when college field is omitted', async () => {
        User.findById.mockResolvedValue({ _id: 'u1', college: 'col_1', collegeRollNumber: '21CS001' });
        College.findById.mockResolvedValue({
            _id: 'col_1',
            name: 'MIT',
            rollNumberPattern: '^21CS\\d{3}$',
            exampleFormat: '21CS001',
        });

        await expect(
            profileService.updateProfile('u1', { collegeRollNumber: 'INVALID-ROLL' })
        ).rejects.toMatchObject({ statusCode: 400 });
    });

    it('MED-09: forumService.addReply validates blank input before spam tracking & uses atomic upvoteToggle', async () => {
        for (let i = 0; i < 6; i++) {
            await expect(
                forumService.addReply('th_1', '   ', { _id: 'spam_test_u', role: 'student', college: null, blockedUsers: [] })
            ).rejects.toMatchObject({ statusCode: 400 });
        }

        // Next valid call should NOT be 403 spam-banned because invalid empty calls never entered checkSpam
        Forum.findById.mockResolvedValueOnce(null);
        await expect(
            forumService.addReply('missing_th', 'Valid non-empty answer', { _id: 'spam_test_u', role: 'student', college: null, blockedUsers: [] })
        ).rejects.toMatchObject({ statusCode: 404 });

        // Atomic upvoteThread uses findOneAndUpdate
        Forum.findById.mockReturnValueOnce({
            select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue({ _id: 'th_1', college: null }) }),
        });
        Forum.findOneAndUpdate.mockResolvedValueOnce({ upvotes: [] });
        const count = await forumService.upvoteThread('th_1', { _id: 'u1', role: 'student', college: null, blockedUsers: [] });
        expect(count).toBe(0);
        expect(Forum.findOneAndUpdate).toHaveBeenCalledWith(
            { _id: 'th_1', upvotes: 'u1' },
            { $pull: { upvotes: 'u1' }, $inc: { upvoteCount: -1 } },
            { new: true }
        );
    });

    it('MED-09: eventService.updateEvent checks role categories and rsvp/like/report use atomic Mongo operations', async () => {
        Event.findById
            .mockResolvedValueOnce({ _id: 'ev_1', createdBy: 'stu_1' }) // updateEvent
            .mockReturnValueOnce({ select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue({ _id: 'ev_1', isActive: true, college: null }) }) }); // rsvpEvent

        await expect(
            eventService.updateEvent('ev_1', { category: 'Webinar' }, { _id: 'stu_1', role: 'student' })
        ).rejects.toMatchObject({ statusCode: 400 });

        Event.findOneAndUpdate
            .mockResolvedValueOnce(null) // pull miss
            .mockResolvedValueOnce({ rsvps: ['stu_1'] }); // addToSet hit
        const rsvpRes = await eventService.rsvpEvent('ev_1', { _id: 'stu_1', role: 'student', college: null, blockedUsers: [] });
        expect(rsvpRes).toEqual({ rsvped: true, count: 1 });

        Story.findById.mockReturnValueOnce({
            select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue({ _id: 'st_1', isPublished: true, college: null }) }),
        });
        Story.findOneAndUpdate.mockResolvedValueOnce({ likes: [] });
        const likeRes = await storyService.likeStory('st_1', { _id: 'stu_1', role: 'student', college: null, blockedUsers: [] });
        expect(likeRes).toEqual({ likes: 0, liked: false });
    });

    it('MED-09: messageService fixes blockUser self-block/NotFound, editMessage blank text, and getConversation cursor/limit', async () => {
        await expect(messageService.blockUser('u1', 'u1')).rejects.toMatchObject({ statusCode: 400 });

        User.findById
            .mockReturnValueOnce({ select: jest.fn().mockResolvedValue({ _id: 'u1', blockedUsers: [] }) })
            .mockReturnValueOnce({ select: jest.fn().mockResolvedValue(null) });
        await expect(messageService.blockUser('u1', 'u_missing')).rejects.toMatchObject({ statusCode: 404 });

        await expect(messageService.editMessage('m1', 'u1', '   ')).rejects.toMatchObject({ statusCode: 400 });

        const limitMock = jest.fn().mockResolvedValue([{ _id: 'm2' }, { _id: 'm1' }]);
        const sortMock = jest.fn().mockReturnValue({ limit: limitMock });
        const popMock = jest.fn().mockReturnValue({ sort: sortMock });
        Message.find.mockReturnValue({ populate: popMock });

        const msgs = await messageService.getConversation('u1', 'u2', '25', '2026-01-01T00:00:00Z');
        expect(Message.find).toHaveBeenCalledWith(expect.objectContaining({ createdAt: { $lt: new Date('2026-01-01T00:00:00Z') } }));
        expect(limitMock).toHaveBeenCalledWith(25);
        expect(msgs.map(m => m._id)).toEqual(['m1', 'm2']);
    });

    it('LOW-06: getMyJobs and getMyReferrals support bounded pagination metadata when requested', async () => {
        Job.countDocuments.mockResolvedValue(12);
        Job.find.mockReturnValue({
            sort: jest.fn().mockReturnValue({
                skip: jest.fn().mockReturnValue({
                    limit: jest.fn().mockReturnValue({
                        lean: jest.fn().mockResolvedValue([{ _id: 'j1', title: 'SDE' }]),
                    }),
                }),
            }),
        });
        JobApplication.aggregate.mockResolvedValue([{ _id: 'j1', count: 3 }]);

        const jobPage = await jobService.getMyJobs('alum_1', { page: '2', limit: '5' });
        expect(jobPage).toMatchObject({ page: 2, total: 12, totalPages: 3 });
        expect(jobPage.jobs[0].applicationCount).toBe(3);

        Referral.countDocuments.mockResolvedValue(8);
        Referral.find.mockReturnValue({
            populate: jest.fn().mockReturnValue({
                populate: jest.fn().mockReturnValue({
                    populate: jest.fn().mockReturnValue({
                        sort: jest.fn().mockReturnValue({
                            skip: jest.fn().mockReturnValue({
                                limit: jest.fn().mockResolvedValue([{ _id: 'r1' }]),
                            }),
                        }),
                    }),
                }),
            }),
        });
        const refPage = await referralService.getMyReferrals({ _id: 'stu_1', role: 'student' }, { page: '1', limit: '5' });
        expect(refPage).toMatchObject({ page: 1, total: 8, totalPages: 2 });
    });

    it('C-02: updateProfile blocks switching/clearing linked college or changing linked roll number for non-admins', async () => {
        User.findById.mockResolvedValue({
            _id: 'u1',
            role: 'student',
            college: 'col_1',
            collegeRollNumber: '21CS001',
            verificationStatus: 'Verified',
        });

        await expect(
            profileService.updateProfile('u1', { college: 'col_2' })
        ).rejects.toMatchObject({ statusCode: 403 });

        await expect(
            profileService.updateProfile('u1', { college: null })
        ).rejects.toMatchObject({ statusCode: 403 });

        College.findById.mockResolvedValue({
            _id: 'col_1',
            name: 'MIT',
            rollNumberPattern: '^21CS\\d{3}$',
            exampleFormat: '21CS001',
        });

        await expect(
            profileService.updateProfile('u1', { collegeRollNumber: '21CS999' })
        ).rejects.toMatchObject({ statusCode: 403 });
    });

    it('C-02: updateProfile resets verificationStatus to Pending when linking a college for the first time', async () => {
        User.findById.mockResolvedValue({
            _id: 'u1',
            role: 'alumni',
            college: null,
            collegeRollNumber: '21CS001',
            verificationStatus: 'Verified',
        });
        College.findById.mockResolvedValue({
            _id: 'col_1',
            name: 'MIT',
            rollNumberPattern: '^21CS\\d{3}$',
            exampleFormat: '21CS001',
        });
        const selectMock = jest.fn().mockResolvedValue({ _id: 'u1', role: 'alumni', verificationStatus: 'Pending' });
        const populateMock = jest.fn().mockReturnValue({ select: selectMock });
        User.findByIdAndUpdate.mockReturnValue({ populate: populateMock });

        await profileService.updateProfile('u1', { college: 'col_1', collegeRollNumber: '21CS001' });

        expect(User.findByIdAndUpdate).toHaveBeenCalledWith(
            'u1',
            {
                $set: expect.objectContaining({
                    college: 'col_1',
                    collegeRollNumber: '21CS001',
                    verificationStatus: 'Pending',
                    verifiedBy: null,
                    verifiedAt: null,
                }),
            },
            { new: true, runValidators: true }
        );
    });

    it('M-01: validateUpdateEvent status enum matches Event schema (Scheduled | Cancelled)', () => {
        const { validateUpdateEvent } = require('../../middleware/validate');
        const Event = jest.requireActual('../../models/Event');
        const schemaEnum = Event.schema.path('status').enumValues;
        expect(schemaEnum).toEqual(['Scheduled', 'Cancelled']);

        const run = (body) => {
            const req = { body, query: {}, params: {} };
            const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
            const next = jest.fn();
            validateUpdateEvent(req, res, next);
            return { res, next };
        };

        expect(run({ status: 'Scheduled' }).next).toHaveBeenCalled();
        expect(run({ status: 'Cancelled' }).next).toHaveBeenCalled();
        expect(run({ status: 'Active' }).res.status).toHaveBeenCalledWith(400);
        expect(run({ status: 'Upcoming' }).res.status).toHaveBeenCalledWith(400);
    });

    it('M-07: messageService blocks suspended receivers and emits edit/delete events; validateReportUser bounds reason', async () => {
        const eventBus = require('../../shared/events/eventBus');
        const emitSpy = jest.spyOn(eventBus, 'emit');

        // Suspended receiver rejected (403)
        User.findById.mockResolvedValueOnce({ _id: 'u2', isSuspended: true, blockedUsers: [] });
        await expect(
            messageService.saveMessage('u1', 'u2', { text: 'Hello' })
        ).rejects.toMatchObject({ statusCode: 403 });

        // editMessage emits message_updated
        const editDoc = { _id: 'm1', sender: 'u1', receiver: 'u2', text: 'old', isEdited: false, save: jest.fn().mockResolvedValue(true) };
        Message.findOne.mockResolvedValueOnce(editDoc);
        await messageService.editMessage('m1', 'u1', 'new text');
        expect(emitSpy).toHaveBeenCalledWith('message_updated', {
            receiverId: 'u2',
            message: { _id: 'm1', text: 'new text', isEdited: true },
        });

        // deleteMessage emits message_deleted
        const delDoc = { _id: 'm2', sender: 'u1', receiver: 'u2', text: 'hi', save: jest.fn().mockResolvedValue(true) };
        Message.findOne.mockResolvedValueOnce(delDoc);
        await messageService.deleteMessage('m2', 'u1');
        expect(emitSpy).toHaveBeenCalledWith('message_deleted', {
            receiverId: 'u2',
            messageId: 'm2',
        });

        // validateReportUser rejects oversized reason and invalid userId
        const { validateReportUser } = require('../../middleware/validate');
        const req = { params: { userId: '507f1f77bcf86cd799439011' }, query: {}, body: { reason: 'x'.repeat(1001) } };
        const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
        const next = jest.fn();
        validateReportUser(req, res, next);
        expect(res.status).toHaveBeenCalledWith(400);
        expect(next).not.toHaveBeenCalled();

        emitSpy.mockRestore();
    });

    it('M-10a: new Zod validators reject malformed payloads and pass valid ones', () => {
        const validate = require('../../middleware/validate');
        const oid = '507f1f77bcf86cd799439011';
        const run = (mw, { body = {}, params = {}, query = {} }) => {
            const req = { body, params, query };
            const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
            const next = jest.fn();
            mw(req, res, next);
            return { res, next };
        };

        // Payments verify
        expect(run(validate.validateVerifyPayment, { body: { razorpay_order_id: 'ord_1' } }).res.status).toHaveBeenCalledWith(400);
        expect(run(validate.validateVerifyPayment, { body: { razorpay_order_id: 'ord_1', razorpay_payment_id: 'pay_1', razorpay_signature: 'sig_1' } }).next).toHaveBeenCalled();

        // Resumes upload
        expect(run(validate.validateUploadResume, { body: { name: '' } }).res.status).toHaveBeenCalledWith(400);
        expect(run(validate.validateUploadResume, { body: { name: 'My CV', fileUrl: 'javascript:alert(1)' } }).res.status).toHaveBeenCalledWith(400);
        expect(run(validate.validateUploadResume, { body: { name: 'My CV', fileUrl: 'https://res.cloudinary.com/demo/raw/upload/cv.pdf' } }).next).toHaveBeenCalled();

        // Colleges create/update/renew
        expect(run(validate.validateCreateCollege, { body: { name: 'A' } }).res.status).toHaveBeenCalledWith(400);
        expect(run(validate.validateUpdateCollege, { params: { id: 'bad' }, body: {} }).res.status).toHaveBeenCalledWith(400);
        expect(run(validate.validateRenewSubscription, { params: { id: oid }, body: { status: 'Unknown' } }).res.status).toHaveBeenCalledWith(400);
        expect(run(validate.validateRenewSubscription, { params: { id: oid }, body: { status: 'Paid', amount: 50000 } }).next).toHaveBeenCalled();

        // Interviews book/respond
        expect(run(validate.validateBookInterview, { body: { alumniId: oid, interviewType: 'Casual' } }).res.status).toHaveBeenCalledWith(400);
        expect(run(validate.validateBookInterview, { body: { alumniId: oid, interviewType: 'Technical' } }).next).toHaveBeenCalled();
        expect(run(validate.validateRespondInterview, { params: { id: oid }, body: { status: 'Maybe' } }).res.status).toHaveBeenCalledWith(400);

        // Referrals request/respond
        expect(run(validate.validateRequestReferral, { body: { alumniId: oid, jobTitle: '', company: 'Acme' } }).res.status).toHaveBeenCalledWith(400);
        expect(run(validate.validateRespondReferral, { params: { id: oid }, body: { status: 'Submitted' } }).next).toHaveBeenCalled();

        // Jobs status/report, Events report, Mentorship respond
        expect(run(validate.validateUpdateJobStatus, { params: { id: oid }, body: { status: 'Archived' } }).res.status).toHaveBeenCalledWith(400);
        expect(run(validate.validateReportJob, { params: { id: oid }, body: { reason: '   ' } }).res.status).toHaveBeenCalledWith(400);
        expect(run(validate.validateReportEvent, { params: { id: oid }, body: {} }).res.status).toHaveBeenCalledWith(400);
        expect(run(validate.validateRespondSession, { params: { id: oid }, body: { status: 'Accepted' } }).next).toHaveBeenCalled();
    });
});
