'use strict';

/**
 * College Service
 * ───────────────
 * Business logic for college management, validation, and fee checks.
 */

const College = require('../../models/College');
const { compileSafePattern } = require('../../shared/utils/safeRegex');
const { getRedisClient } = require('../../config/redis');

const invalidateCollegeStatusCache = async (collegeId) => {
    const rc = getRedisClient();
    if (rc && !rc.isDummy) {
        await rc.del(`college:status:${collegeId}`).catch(() => {});
    }
};

/** Get all active colleges (public use). */
const getActiveColleges = async () => {
    return College.find({ isActive: true })
        .select('name rollNumberPattern exampleFormat patternDescription')
        .sort({ name: 1 });
};

/** Get all colleges (admin use). */
const getAllCollegesAdmin = async () => {
    return College.find().sort({ name: 1 });
};

/**
 * Admin create college manually.
 * Validates regex pattern and example.
 */
const createCollege = async (data) => {
    const { name, rollNumberPattern, exampleFormat, patternDescription } = data;

    const compiled = compileSafePattern(rollNumberPattern);
    if (!compiled) {
        throw Object.assign(new Error('Invalid or unsafe regex pattern. Please check the syntax.'), { statusCode: 400 });
    }
    if (!compiled.test(exampleFormat)) {
        throw Object.assign(new Error('The example format does not match the provided pattern.'), { statusCode: 400 });
    }

    const college = await College.create({ name, rollNumberPattern, exampleFormat, patternDescription });
    return college;
};

const ALLOWED_SUBSCRIPTION_STATUSES = new Set(['Active', 'Payment Pending', 'Expired', 'Suspended']);

/**
 * Admin update college.
 * Validates regex if provided and supports updating subscriptionStatus.
 */
const updateCollege = async (collegeId, data) => {
    const {
        name,
        rollNumberPattern,
        exampleFormat,
        patternDescription,
        isActive,
        subscriptionStatus,
    } = data;

    if (subscriptionStatus !== undefined && !ALLOWED_SUBSCRIPTION_STATUSES.has(subscriptionStatus)) {
        throw Object.assign(new Error('Invalid subscription status.'), { statusCode: 400 });
    }

    if (rollNumberPattern) {
        const compiled = compileSafePattern(rollNumberPattern);
        if (!compiled) {
            throw Object.assign(new Error('Invalid or unsafe regex pattern. Please check the syntax.'), { statusCode: 400 });
        }

        const existingCollege = await College.findById(collegeId);
        if (!existingCollege) throw Object.assign(new Error('College not found'), { statusCode: 404 });

        const exampleToTest = exampleFormat || existingCollege.exampleFormat;
        if (exampleToTest && !compiled.test(exampleToTest)) {
            throw Object.assign(new Error('The example format does not match the pattern.'), { statusCode: 400 });
        }
    }

    const updateFields = {};
    if (name !== undefined) updateFields.name = name;
    if (rollNumberPattern !== undefined) updateFields.rollNumberPattern = rollNumberPattern;
    if (exampleFormat !== undefined) updateFields.exampleFormat = exampleFormat;
    if (patternDescription !== undefined) updateFields.patternDescription = patternDescription;
    if (isActive !== undefined) updateFields.isActive = isActive;
    if (subscriptionStatus !== undefined) updateFields.subscriptionStatus = subscriptionStatus;

    const college = await College.findByIdAndUpdate(
        collegeId,
        updateFields,
        { new: true, runValidators: true }
    );

    if (!college) throw Object.assign(new Error('College not found'), { statusCode: 404 });
    await invalidateCollegeStatusCache(collegeId);
    return college;
};

/** Admin delete college — blocks deletion if any users or community content remain linked. */
const deleteCollege = async (collegeId) => {
    const college = await College.findById(collegeId);
    if (!college) throw Object.assign(new Error('College not found'), { statusCode: 404 });

    const User  = require('../../models/User');
    const Event = require('../../models/Event');
    const Forum = require('../../models/Forum');
    const Story = require('../../models/Story');

    const [userCount, eventCount, forumCount, storyCount] = await Promise.all([
        User.countDocuments({ college: collegeId }),
        Event.countDocuments({ college: collegeId }),
        Forum.countDocuments({ college: collegeId }),
        Story.countDocuments({ college: collegeId }),
    ]);

    const contentCount = eventCount + forumCount + storyCount;
    if (userCount > 0 || contentCount > 0) {
        throw Object.assign(
            new Error(
                `Cannot delete college with ${userCount} associated user(s) and ${contentCount} community item(s). ` +
                'Deactivate the college instead.'
            ),
            { statusCode: 400 }
        );
    }

    await college.deleteOne();
    await invalidateCollegeStatusCache(collegeId);
};

/** Validate a roll number against a college's pattern (utility). */
const validateRollNumber = async (collegeId, rollNumber) => {
    if (typeof rollNumber !== 'string' || !rollNumber.trim()) {
        throw Object.assign(new Error('rollNumber must be a non-empty string.'), { statusCode: 400 });
    }

    const college = await College.findById(collegeId);
    if (!college) throw Object.assign(new Error('College not found'), { statusCode: 404 });
    if (college.isActive === false) {
        throw Object.assign(new Error('College is currently inactive.'), { statusCode: 400 });
    }

    const compiled = compileSafePattern(college.rollNumberPattern);
    if (!compiled) throw Object.assign(new Error('Stored pattern is invalid — contact admin'), { statusCode: 500 });

    const valid = compiled.test(rollNumber.trim());
    return { valid, exampleFormat: college.exampleFormat, patternDescription: college.patternDescription };
};

/** Check a college's fee/subscription status by name (public). */
const getCollegeFeeStatus = async (name) => {
    const escapedName = name.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const college = await College.findOne({
        name: { $regex: new RegExp(`^${escapedName}$`, 'i') },
    }).select('name feesPaid feePaidUntil isActive subscriptionStatus subscriptionPlan subscriptionExpiry');

    if (!college) {
        return { found: false };
    }

    const now = new Date();
    const expiry = college.subscriptionExpiry ? new Date(college.subscriptionExpiry) : null;
    const isExpired = college.subscriptionStatus === 'Expired' || (expiry && expiry < now);
    const daysRemaining = expiry
        ? Math.max(0, Math.ceil((expiry - now) / (1000 * 60 * 60 * 24)))
        : 0;

    return {
        found: true,
        collegeName: college.name,
        isActive: college.isActive,
        feesPaid: Boolean(college.feesPaid ?? (college.subscriptionStatus === 'Active')),
        feePaidUntil: college.feePaidUntil
            ? new Date(college.feePaidUntil).toISOString()
            : (expiry ? expiry.toISOString() : null),
        subscriptionStatus: college.subscriptionStatus,
        subscriptionPlan: college.subscriptionPlan,
        subscriptionExpiry: expiry ? expiry.toISOString() : null,
        isExpired,
        daysRemaining,
    };
};

/**
 * Get full details of a single college, including aggregated stats.
 */
const getCollegeDetails = async (id) => {
    const college = await College.findById(id);
    if (!college) throw Object.assign(new Error('College not found'), { statusCode: 404 });

    const mongoose = require('mongoose');
    const User = require('../../models/User');
    const Job = require('../../models/Job');
    const Connection = require('../../models/Connection');
    const collegeObjId = new mongoose.Types.ObjectId(id);

    const [userStats, collegeUsers] = await Promise.all([
        User.aggregate([
            { $match: { college: collegeObjId, role: { $in: ['student', 'alumni'] } } },
            {
                $group: {
                    _id: null,
                    studentsCount: { $sum: { $cond: [{ $eq: ['$role', 'student'] }, 1, 0] } },
                    alumniCount: { $sum: { $cond: [{ $eq: ['$role', 'alumni'] }, 1, 0] } },
                    activeUsersCount: { $sum: { $cond: [{ $eq: ['$isSuspended', false] }, 1, 0] } },
                    mentorshipsCount: {
                        $sum: {
                            $cond: [{ $eq: ['$role', 'alumni'] }, { $ifNull: ['$studentsHelped', 0] }, 0],
                        },
                    },
                },
            },
        ]),
        User.find({ college: id, role: { $in: ['student', 'alumni'] } }).select('_id role').lean(),
    ]);

    const summary = userStats[0] || {
        studentsCount: 0,
        alumniCount: 0,
        activeUsersCount: 0,
        mentorshipsCount: 0,
    };

    const alumniIds = collegeUsers.filter(u => u.role === 'alumni').map(u => u._id);
    const allUserIds = collegeUsers.map(u => u._id);

    const [jobsCount, connectionsCount] = await Promise.all([
        alumniIds.length > 0 ? Job.countDocuments({ postedBy: { $in: alumniIds } }) : 0,
        allUserIds.length > 0
            ? Connection.countDocuments({
                $or: [{ sender: { $in: allUserIds } }, { receiver: { $in: allUserIds } }],
                status: 'Accepted',
            })
            : 0,
    ]);

    return {
        college,
        stats: {
            studentsCount: summary.studentsCount,
            alumniCount: summary.alumniCount,
            activeUsersCount: summary.activeUsersCount,
            mentorshipsCount: summary.mentorshipsCount,
            jobsCount,
            connectionsCount,
        },
    };
};

/**
 * Renew or update subscription for a college.
 */
const renewSubscription = async (id, renewalData) => {
    const college = await College.findById(id);
    if (!college) throw Object.assign(new Error('College not found'), { statusCode: 404 });

    const { plan, amount, expiryDate, status = 'Paid', notes = '' } = renewalData;
    const allowedHistoryStatuses = ['Paid', 'Pending', 'Failed'];
    if (!allowedHistoryStatuses.includes(status)) {
        throw Object.assign(new Error('Invalid payment history status.'), { statusCode: 400 });
    }

    college.subscriptionStatus = 'Active';
    college.feesPaid = true;
    if (plan) college.subscriptionPlan = plan;
    if (expiryDate) {
        const parsedExpiry = new Date(expiryDate);
        if (Number.isNaN(parsedExpiry.getTime())) {
            throw Object.assign(new Error('Invalid expiry date.'), { statusCode: 400 });
        }
        college.subscriptionExpiry = parsedExpiry;
        college.feePaidUntil = parsedExpiry;
    }
    
    college.subscriptionHistory.push({
        plan: plan || college.subscriptionPlan,
        amount: Number(amount) || 0,
        status,
        paymentDate: new Date(),
        notes
    });

    await college.save();
    await invalidateCollegeStatusCache(id);
    return college;
};

module.exports = {
    getActiveColleges, getAllCollegesAdmin, createCollege, updateCollege,
    deleteCollege, validateRollNumber, getCollegeFeeStatus,
    getCollegeDetails, renewSubscription
};
