'use strict';

/**
 * Mentorship Service
 * ───────────────────
 * Business logic for mentorship sessions, slot booking,
 * completion, feedback, and rating aggregation.
 * Extracted from mentorshipController.js.
 */

const Mentorship = require('../../models/Mentorship');
const MentorSlot = require('../../models/MentorSlot');
const User = require('../../models/User');
const { checkAndAwardBadges } = require('../../utils/badgeService');
const { sendMentorshipAcceptedEmail } = require('../../utils/emailService');
const { parsePagination } = require('../../shared/utils/pagination');
const { invalidatePattern } = require('../../config/redis');
const { syncToElasticsearch, buildUserSearchDoc } = require('../../shared/services/searchSync');
const { resolveActorContext, assertSameUserCollege, assertNotBlocked } = require('../../shared/utils/tenantGuard');

const MATCH_CACHE_PATTERN = '__express__:*:/api/match*';
const ANALYTICS_CACHE_PATTERN = '__express__:*:/api/admin/analytics*';

const getTodayDateStr = () => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};

/**
 * Create a new mentorship session request.
 * Returns { session, alumniId } so the caller can trigger notifications.
 */
const requestSession = async (data, studentUser) => {
    const { alumniId, slotId, topic, goals } = data;

    if (studentUser._id.toString() === alumniId.toString()) {
        throw Object.assign(new Error('You cannot request mentorship from yourself'), { statusCode: 400 });
    }

    const [student, alumni] = await Promise.all([
        resolveActorContext(studentUser),
        User.findById(alumniId).select('role isSuspended college blockedUsers'),
    ]);
    if (!alumni || alumni.role !== 'alumni' || alumni.isSuspended) {
        throw Object.assign(new Error('Alumni mentor not found'), { statusCode: 404 });
    }
    assertSameUserCollege(student, alumni, 'Mentorship requests are restricted to alumni from your college');
    assertNotBlocked(student, alumni, 'Cannot request mentorship due to block settings');

    // Check for existing pending or accepted mentorship request with this mentor
    const existing = await Mentorship.findOne({
        student: studentUser._id,
        alumni: alumniId,
        status: { $in: ['Pending', 'Accepted'] }
    });
    if (existing) {
        throw Object.assign(
            new Error('You already have a pending or active mentorship session with this mentor.'),
            { statusCode: 400 }
        );
    }

    // Atomically claim a future slot belonging to this alumni: only succeeds if isBooked is false.
    if (slotId) {
        const slot = await MentorSlot.findOneAndUpdate(
            {
                _id: slotId,
                alumni: alumniId,
                isBooked: false,
                date: { $gte: getTodayDateStr() },
                type: { $in: ['Mentorship', 'Both'] },
            },
            { isBooked: true },
            { new: true }
        );
        if (!slot) {
            throw Object.assign(
                new Error('Selected mentorship slot is no longer available.'),
                { statusCode: 409 }
            );
        }
    }

    let session;
    try {
        session = await Mentorship.create({
            student: studentUser._id,
            alumni:  alumniId,
            slot:    slotId || undefined,
            topic,
            goals,
        });
        if (session && typeof session.populate === 'function') {
            await session.populate('slot', 'date startTime duration');
        }
    } catch (err) {
        // Compensating rollback so the slot is never leaked on validation/DB failure
        if (slotId) {
            await MentorSlot.findByIdAndUpdate(slotId, { isBooked: false }).catch(() => {});
        }
        throw err;
    }

    await invalidatePattern(ANALYTICS_CACHE_PATTERN);
    return { session, alumniId };
};

/** Get sessions for the current user (filtered by role, bounded pagination). */
const getMySessions = async (user, query = {}) => {
    const filter = user.role === 'student'
        ? { student: user._id }
        : { alumni:  user._id };

    const { page, limit, skip } = parsePagination(query, 50, 100);
    const [total, sessions] = await Promise.all([
        Mentorship.countDocuments(filter),
        Mentorship.find(filter)
            .populate('student', 'name profilePicture department skills')
            .populate('alumni',  'name profilePicture company designation')
            .populate('slot',    'date startTime duration')
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit),
    ]);

    if (query && (query.page !== undefined || query.limit !== undefined)) {
        return { sessions, page, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
    }
    return sessions;
};

/**
 * Accept or reject a mentorship session (alumni).
 * Returns the updated session.
 * If accepted, also fires an acceptance email (synchronously — no queue needed here
 * because the email utility is already non-blocking with its own try/catch).
 */
const respondToSession = async (sessionId, status, slotId, alumniUser) => {
    if (!['Accepted', 'Rejected'].includes(status)) {
        throw Object.assign(new Error('Status must be Accepted or Rejected'), { statusCode: 400 });
    }

    const existing = await Mentorship.findById(sessionId);
    if (!existing) throw Object.assign(new Error('Session not found'), { statusCode: 404 });

    if (existing.alumni.toString() !== alumniUser._id.toString()) {
        throw Object.assign(new Error('Not authorized'), { statusCode: 403 });
    }

    if (existing.status !== 'Pending') {
        throw Object.assign(new Error('Only pending mentorship requests can be responded to'), { statusCode: 400 });
    }

    const oldSlotId = existing.slot ? existing.slot.toString() : null;
    let claimedNewSlot = false;

    if (status === 'Accepted' && slotId) {
        if (!oldSlotId || slotId.toString() !== oldSlotId) {
            const claimed = await MentorSlot.findOneAndUpdate(
                { _id: slotId, alumni: alumniUser._id, isBooked: false, type: { $in: ['Mentorship', 'Both'] } },
                { isBooked: true },
                { new: true }
            );
            if (!claimed) {
                throw Object.assign(new Error('Selected mentorship slot is no longer available.'), { statusCode: 409 });
            }
            claimedNewSlot = true;
        }
    }

    const updateFields = { status };
    if (status === 'Accepted' && slotId) {
        updateFields.slot = slotId;
    }

    const session = await Mentorship.findOneAndUpdate(
        { _id: sessionId, alumni: alumniUser._id, status: 'Pending' },
        { $set: updateFields },
        { new: true }
    )
        .populate('student', 'name email profilePicture department skills')
        .populate('alumni', 'name profilePicture company designation')
        .populate('slot', 'date startTime duration');

    if (!session) {
        if (claimedNewSlot && slotId) {
            await MentorSlot.findByIdAndUpdate(slotId, { isBooked: false }).catch(() => {});
        }
        throw Object.assign(new Error('Only pending mentorship requests can be responded to'), { statusCode: 400 });
    }

    // Release previously held slot on rejection or when replaced by a different slot on accept
    if (oldSlotId && (status === 'Rejected' || (status === 'Accepted' && claimedNewSlot))) {
        await MentorSlot.findByIdAndUpdate(oldSlotId, { isBooked: false }).catch(() => {});
    }

    // Send email if accepted (non-blocking — wrapped in try/catch inside the util)
    if (status === 'Accepted' && session.student?.email) {
        await sendMentorshipAcceptedEmail(
            session.student.email,
            session.student.name,
            session.alumni?.name || 'Alumni Mentor',
            session.topic
        );
    }

    await invalidatePattern(ANALYTICS_CACHE_PATTERN);
    return session;
};

/**
 * Mark a session as complete and add session notes (alumni).
 * Updates alumni's mentorship counts and awards badge if threshold met.
 */
const completeSession = async (sessionId, sessionNotes, alumniUser) => {
    const existing = await Mentorship.findById(sessionId);
    if (!existing) throw Object.assign(new Error('Session not found'), { statusCode: 404 });

    if (existing.alumni.toString() !== alumniUser._id.toString()) {
        throw Object.assign(new Error('Not authorized'), { statusCode: 403 });
    }

    const session = await Mentorship.findOneAndUpdate(
        { _id: sessionId, alumni: alumniUser._id, status: 'Accepted' },
        { $set: { status: 'Completed', sessionNotes: sessionNotes || '' } },
        { new: true }
    );
    if (!session) {
        throw Object.assign(new Error('Only accepted mentorship sessions can be marked completed'), { statusCode: 400 });
    }

    // Update alumni mentorship stats and sync ES + caches
    const updatedAlumni = await User.findByIdAndUpdate(
        session.alumni,
        { $inc: { mentorshipsCount: 1, studentsHelped: 1 } },
        { new: true }
    );
    if (updatedAlumni && updatedAlumni.role !== 'admin') {
        syncToElasticsearch('users', updatedAlumni._id, buildUserSearchDoc(updatedAlumni)).catch(() => {});
    }
    await Promise.all([
        invalidatePattern(MATCH_CACHE_PATTERN),
        invalidatePattern(ANALYTICS_CACHE_PATTERN),
    ]);

    // Non-blocking badge check
    checkAndAwardBadges(session.alumni.toString(), 'mentorship_complete').catch(() => {});

    return session;
};

/**
 * Submit student feedback and update alumni's average rating.
 */
const submitFeedback = async (sessionId, rating, comment, studentUser) => {
    const numRating = Number(rating);
    if (!Number.isInteger(numRating) || numRating < 1 || numRating > 5) {
        throw Object.assign(new Error('Rating must be an integer between 1 and 5'), { statusCode: 400 });
    }

    const session = await Mentorship.findById(sessionId);
    if (!session) throw Object.assign(new Error('Session not found'), { statusCode: 404 });

    if (session.status !== 'Completed') {
        throw Object.assign(new Error('Can only submit feedback for completed sessions'), { statusCode: 400 });
    }

    if (session.student.toString() !== studentUser._id.toString()) {
        throw Object.assign(new Error('Not authorized'), { statusCode: 403 });
    }

    session.studentFeedback = { rating: numRating, comment: comment || '' };
    await session.save();

    // Recalculate and persist the alumni's average rating
    const allFeedback = await Mentorship.find({
        alumni: session.alumni,
        'studentFeedback.rating': { $exists: true, $ne: null },
    }).select('studentFeedback.rating');

    if (allFeedback.length > 0) {
        const avg = allFeedback.reduce((sum, s) => sum + s.studentFeedback.rating, 0) / allFeedback.length;
        const updatedAlumni = await User.findByIdAndUpdate(
            session.alumni,
            { rating: Math.round(avg * 10) / 10 },
            { new: true }
        );
        if (updatedAlumni && updatedAlumni.role !== 'admin') {
            syncToElasticsearch('users', updatedAlumni._id, buildUserSearchDoc(updatedAlumni)).catch(() => {});
        }
        await invalidatePattern(MATCH_CACHE_PATTERN);
    }

    return session;
};

module.exports = {
    requestSession,
    getMySessions,
    respondToSession,
    completeSession,
    submitFeedback,
};
