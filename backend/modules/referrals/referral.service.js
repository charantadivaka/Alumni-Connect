'use strict';

/**
 * Referral Service
 * ────────────────
 * Business logic for job referrals.
 */

const Referral = require('../../models/Referral');
const User = require('../../models/User');
const Resume = require('../../models/Resume');
const { checkAndAwardBadges } = require('../../utils/badgeService');
const { resolveActorContext, assertSameUserCollege, assertNotBlocked } = require('../../shared/utils/tenantGuard');
const { parsePagination } = require('../../shared/utils/pagination');

/**
 * Request a referral (student).
 * Validates alumni existence/verification/college scope, blocklist, and resume ownership.
 * Returns { referral, alumniId } for notifications.
 */
const requestReferral = async (data, studentUser) => {
    const { alumniId, jobTitle, company, message, resumeId } = data;

    const [student, alumni] = await Promise.all([
        resolveActorContext(studentUser),
        User.findById(alumniId).select('role isSuspended verificationStatus college blockedUsers'),
    ]);

    if (!alumni || alumni.role !== 'alumni' || alumni.isSuspended) {
        throw Object.assign(new Error('Selected alumni mentor not found'), { statusCode: 404 });
    }
    if (alumni.verificationStatus !== 'Verified') {
        throw Object.assign(new Error('Selected alumni mentor is not verified yet'), { statusCode: 403 });
    }
    assertSameUserCollege(student, alumni, 'Referrals are restricted to verified alumni from your college');
    assertNotBlocked(student, alumni, 'Cannot request a referral due to block settings');

    if (resumeId) {
        const resume = await Resume.findById(resumeId).select('student');
        if (!resume || resume.student.toString() !== studentUser._id.toString()) {
            throw Object.assign(new Error('Invalid resume selected'), { statusCode: 403 });
        }
    }

    const referral = await Referral.create({
        student:  studentUser._id,
        alumni:   alumniId,
        jobTitle, 
        company,
        message:  message || '',
        resume:   resumeId || undefined,
    });

    return { referral, alumniId };
};

/** Get referrals involving the current user (bounded pagination). */
const getMyReferrals = async (user, query = {}) => {
    const filter = user.role === 'student'
        ? { student: user._id }
        : { alumni:  user._id };

    const { page, limit, skip } = parsePagination(query, 50, 100);
    const [total, referrals] = await Promise.all([
        Referral.countDocuments(filter),
        Referral.find(filter)
            .populate('student', 'name profilePicture department skills')
            .populate('alumni', 'name profilePicture company designation')
            .populate('resume', 'name')
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit),
    ]);

    if (query && (query.page !== undefined || query.limit !== undefined)) {
        return { referrals, page, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
    }
    return referrals;
};

/**
 * Respond to a referral request (alumni).
 * Returns { referral, studentId } for notifications.
 */
const respondReferral = async (referralId, status, alumniNote, alumniUser) => {
    const validStatuses = ['Submitted', 'Rejected', 'Not Available'];
    if (!validStatuses.includes(status)) {
        throw Object.assign(new Error('Invalid status'), { statusCode: 400 });
    }

    const referral = await Referral.findById(referralId);
    if (!referral) throw Object.assign(new Error('Referral not found'), { statusCode: 404 });

    if (referral.alumni.toString() !== alumniUser._id.toString()) {
        throw Object.assign(new Error('Not authorized'), { statusCode: 403 });
    }

    referral.status = status;
    referral.alumniNote = alumniNote || '';
    await referral.save();

    if (status === 'Submitted') {
        checkAndAwardBadges(alumniUser._id.toString(), 'referral_submitted').catch(() => {});
    }

    return { referral, studentId: referral.student };
};

module.exports = { requestReferral, getMyReferrals, respondReferral };
