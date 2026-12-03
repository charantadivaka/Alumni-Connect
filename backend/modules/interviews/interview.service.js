'use strict';

/**
 * Interview Service
 * ─────────────────
 * Business logic for booking and managing mock interviews.
 */

const MockInterview = require('../../models/MockInterview');
const MentorSlot = require('../../models/MentorSlot');
const User = require('../../models/User');

/**
 * Book a mock interview slot.
 * Atomically claims the slot before creating the interview record.
 * Returns { interview, alumniId } for notifications.
 */
const bookInterview = async (data, studentUser) => {
    const { alumniId, slotId, interviewType, targetRole } = data;

    if (studentUser._id.toString() === alumniId.toString()) {
        throw Object.assign(new Error('You cannot book a mock interview with yourself'), { statusCode: 400 });
    }

    const alumni = await User.findById(alumniId).select('role isSuspended');
    if (!alumni || alumni.role !== 'alumni' || alumni.isSuspended) {
        throw Object.assign(new Error('Alumni interviewer not found'), { statusCode: 404 });
    }

    if (slotId) {
        const slot = await MentorSlot.findOneAndUpdate(
            {
                _id: slotId,
                alumni: alumniId,
                isBooked: false,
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
    } catch (err) {
        if (slotId) {
            await MentorSlot.findByIdAndUpdate(slotId, { isBooked: false }).catch(() => {});
        }
        throw err;
    }

    return { interview, alumniId };
};

/** Get interviews involving the current user. */
const getMyInterviews = async (user) => {
    const filter = user.role === 'student'
        ? { student: user._id }
        : { alumni:  user._id };

    return MockInterview.find(filter)
        .populate('student', 'name profilePicture department')
        .populate('alumni',  'name profilePicture company designation')
        .populate('slot', 'date startTime duration')
        .sort({ createdAt: -1 });
};

/**
 * Respond to an interview request (alumni only).
 * Returns { interview, studentId } for notifications.
 */
const respondInterview = async (interviewId, status, slotId, alumniUser) => {
    if (!['Accepted', 'Rejected'].includes(status)) {
        throw Object.assign(new Error('Invalid status'), { statusCode: 400 });
    }

    const interview = await MockInterview.findById(interviewId);
    if (!interview) throw Object.assign(new Error('Interview not found'), { statusCode: 404 });

    if (interview.alumni.toString() !== alumniUser._id.toString()) {
        throw Object.assign(new Error('Not authorized'), { statusCode: 403 });
    }

    if (interview.status !== 'Pending') {
        throw Object.assign(new Error('Only pending interview requests can be responded to'), { statusCode: 400 });
    }

    if (status === 'Accepted' && slotId) {
        const claimed = await MentorSlot.findOneAndUpdate(
            { _id: slotId, alumni: alumniUser._id, isBooked: false, type: { $in: ['MockInterview', 'Both'] } },
            { isBooked: true },
            { new: true }
        );
        if (!claimed) {
            throw Object.assign(new Error('Selected interview slot is no longer available.'), { statusCode: 409 });
        }
        interview.slot = slotId;
    } else if (status === 'Rejected' && interview.slot) {
        await MentorSlot.findByIdAndUpdate(interview.slot, { isBooked: false });
    }

    interview.status = status;
    await interview.save();

    return { interview, studentId: interview.student };
};

/**
 * Submit feedback for a completed interview (alumni only).
 * Returns { interview, studentId } for notifications.
 */
const submitFeedback = async (interviewId, data, alumniUser) => {
    const { strengths, improvements, rating } = data;
    
    const interview = await MockInterview.findById(interviewId);
    if (!interview) throw Object.assign(new Error('Interview not found'), { statusCode: 404 });

    if (interview.status !== 'Accepted') {
        throw Object.assign(new Error('Can only submit feedback for accepted interviews'), { statusCode: 400 });
    }

    if (interview.alumni.toString() !== alumniUser._id.toString()) {
        throw Object.assign(new Error('Not authorized'), { statusCode: 403 });
    }

    interview.feedback = { strengths, improvements, rating };
    interview.status   = 'Completed';
    await interview.save();

    return { interview, studentId: interview.student };
};

module.exports = { bookInterview, getMyInterviews, respondInterview, submitFeedback };
