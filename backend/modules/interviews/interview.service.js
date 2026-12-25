'use strict';

/**
 * Interview Service
 * ─────────────────
 * Business logic for booking and managing mock interviews.
 */

const MockInterview = require('../../models/MockInterview');
const MentorSlot = require('../../models/MentorSlot');
const User = require('../../models/User');
const { parsePagination } = require('../../shared/utils/pagination');
const { resolveActorContext, assertSameUserCollege, assertNotBlocked } = require('../../shared/utils/tenantGuard');
const { invalidatePattern } = require('../../config/redis');

const ANALYTICS_CACHE_PATTERN = '__express__:*:/api/admin/analytics*';

const getTodayDateStr = () => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};

/**
 * Book a mock interview slot.
 * Atomically claims a future slot before creating the interview record.
 * Returns { interview, alumniId } for notifications.
 */
const bookInterview = async (data, studentUser) => {
    const { alumniId, slotId, interviewType, targetRole } = data;

    if (studentUser._id.toString() === alumniId.toString()) {
        throw Object.assign(new Error('You cannot book a mock interview with yourself'), { statusCode: 400 });
    }

    const [student, alumni] = await Promise.all([
        resolveActorContext(studentUser),
        User.findById(alumniId).select('role isSuspended college blockedUsers'),
    ]);
    if (!alumni || alumni.role !== 'alumni' || alumni.isSuspended) {
        throw Object.assign(new Error('Alumni interviewer not found'), { statusCode: 404 });
    }
    assertSameUserCollege(student, alumni, 'Mock interviews are restricted to alumni from your college');
    assertNotBlocked(student, alumni, 'Cannot book a mock interview due to block settings');

    if (slotId) {
        const slot = await MentorSlot.findOneAndUpdate(
            {
                _id: slotId,
                alumni: alumniId,
                isBooked: false,
                date: { $gte: getTodayDateStr() },
                type: { $in: ['MockInterview', 'Both'] },
            },
            { isBooked: true },
            { new: true }
        );
        if (!slot) {
            throw Object.assign(
                new Error('Selected interview slot is no longer available.'),
                { statusCode: 409 }
            );
        }
    }

    let interview;
    try {
        interview = await MockInterview.create({
            student:       studentUser._id,
            alumni:        alumniId,
            slot:          slotId || undefined,
            interviewType,
            targetRole,
        });
        if (interview && typeof interview.populate === 'function') {
            await interview.populate('slot', 'date startTime duration');
        }
    } catch (err) {
        if (slotId) {
            await MentorSlot.findByIdAndUpdate(slotId, { isBooked: false }).catch(() => {});
        }
        throw err;
    }

    await invalidatePattern(ANALYTICS_CACHE_PATTERN);
    return { interview, alumniId };
};

/** Get interviews involving the current user (bounded pagination). */
const getMyInterviews = async (user, query = {}) => {
    const filter = user.role === 'student'
        ? { student: user._id }
        : { alumni:  user._id };

    const { page, limit, skip } = parsePagination(query, 50, 100);
    const [total, interviews] = await Promise.all([
        MockInterview.countDocuments(filter),
        MockInterview.find(filter)
            .populate('student', 'name profilePicture department')
            .populate('alumni',  'name profilePicture company designation')
            .populate('slot', 'date startTime duration')
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit),
    ]);

    if (query && (query.page !== undefined || query.limit !== undefined)) {
        return { interviews, page, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
    }
    return interviews;
};

/**
 * Respond to an interview request (alumni only).
 * Returns { interview, studentId } for notifications.
 */
const respondInterview = async (interviewId, status, slotId, alumniUser) => {
    if (!['Accepted', 'Rejected'].includes(status)) {
        throw Object.assign(new Error('Invalid status'), { statusCode: 400 });
    }

    const existing = await MockInterview.findById(interviewId);
    if (!existing) throw Object.assign(new Error('Interview not found'), { statusCode: 404 });

    if (existing.alumni.toString() !== alumniUser._id.toString()) {
        throw Object.assign(new Error('Not authorized'), { statusCode: 403 });
    }

    if (existing.status !== 'Pending') {
        throw Object.assign(new Error('Only pending interview requests can be responded to'), { statusCode: 400 });
    }

    const oldSlotId = existing.slot ? existing.slot.toString() : null;
    let claimedNewSlot = false;

    if (status === 'Accepted' && slotId) {
        if (!oldSlotId || slotId.toString() !== oldSlotId) {
            const claimed = await MentorSlot.findOneAndUpdate(
                { _id: slotId, alumni: alumniUser._id, isBooked: false, type: { $in: ['MockInterview', 'Both'] } },
                { isBooked: true },
                { new: true }
            );
            if (!claimed) {
                throw Object.assign(new Error('Selected interview slot is no longer available.'), { statusCode: 409 });
            }
            claimedNewSlot = true;
        }
    }

    const updateFields = { status };
    if (status === 'Accepted' && slotId) {
        updateFields.slot = slotId;
    }

    const interview = await MockInterview.findOneAndUpdate(
        { _id: interviewId, alumni: alumniUser._id, status: 'Pending' },
        { $set: updateFields },
        { new: true }
    )
        .populate('student', 'name profilePicture department')
        .populate('alumni', 'name profilePicture company designation')
        .populate('slot', 'date startTime duration');

    if (!interview) {
        if (claimedNewSlot && slotId) {
            await MentorSlot.findByIdAndUpdate(slotId, { isBooked: false }).catch(() => {});
        }
        throw Object.assign(new Error('Only pending interview requests can be responded to'), { statusCode: 400 });
    }

    if (oldSlotId && (status === 'Rejected' || (status === 'Accepted' && claimedNewSlot))) {
        await MentorSlot.findByIdAndUpdate(oldSlotId, { isBooked: false }).catch(() => {});
    }

    await invalidatePattern(ANALYTICS_CACHE_PATTERN);
    return { interview, studentId: interview.student?._id || interview.student };
};

/**
 * Submit feedback for a completed interview (alumni only).
 * Returns { interview, studentId } for notifications.
 */
const submitFeedback = async (interviewId, data, alumniUser) => {
    const { strengths, improvements, rating } = data;
    const numRating = Number(rating);
    if (!Number.isInteger(numRating) || numRating < 1 || numRating > 5) {
        throw Object.assign(new Error('Rating must be an integer between 1 and 5'), { statusCode: 400 });
    }

    const existing = await MockInterview.findById(interviewId);
    if (!existing) throw Object.assign(new Error('Interview not found'), { statusCode: 404 });

    if (existing.alumni.toString() !== alumniUser._id.toString()) {
        throw Object.assign(new Error('Not authorized'), { statusCode: 403 });
    }

    const interview = await MockInterview.findOneAndUpdate(
        { _id: interviewId, alumni: alumniUser._id, status: 'Accepted' },
        { $set: { feedback: { strengths, improvements, rating: numRating }, status: 'Completed' } },
        { new: true }
    )
        .populate('student', 'name profilePicture department')
        .populate('alumni', 'name profilePicture company designation')
        .populate('slot', 'date startTime duration');

    if (!interview) {
        throw Object.assign(new Error('Can only submit feedback for accepted interviews'), { statusCode: 400 });
    }

    await invalidatePattern(ANALYTICS_CACHE_PATTERN);
    return { interview, studentId: interview.student?._id || interview.student };
};

module.exports = { bookInterview, getMyInterviews, respondInterview, submitFeedback };
