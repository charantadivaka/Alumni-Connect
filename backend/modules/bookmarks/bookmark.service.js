'use strict';

/**
 * Bookmark Service
 * ────────────────
 * Business logic for generic bookmarks (jobs, users, events, stories, forums)
 * with tenant/college isolation and field-level allowlists.
 */

const Bookmark = require('../../models/Bookmark');
const User = require('../../models/User');
const Job = require('../../models/Job');
const Event = require('../../models/Event');
const Story = require('../../models/Story');
const Forum = require('../../models/Forum');
const mongoose = require('mongoose');
const { BadRequestError, NotFoundError, ForbiddenError } = require('../../shared/utils/AppError');

const USER_PUBLIC_SELECT =
    'name profilePicture bio department skills careerInterests college graduationYear currentYear company designation industry linkedin yearsOfExperience mentorshipAvailability badges portfolio location role';

const VALID_REF_MODELS = new Set(['Job', 'User', 'Event', 'Story', 'Forum']);

const MODEL_POLICIES = {
    Job: {
        model: Job,
        select: '-reports',
        filter: { status: 'Active' },
        checkCollege: true,
        canAccess: (doc, user) => {
            if (user.role !== 'admin' && doc.status !== 'Active') {
                return 'Job is no longer active.';
            }
            if (user.role !== 'admin' && doc.college) {
                if (!user.college || doc.college.toString() !== user.college.toString()) {
                    return 'Cross-college bookmarking is not permitted.';
                }
            }
            return null;
        },
    },
    Event: {
        model: Event,
        select: '-reports',
        filter: { isActive: true },
        checkCollege: true,
        canAccess: (doc, user) => {
            if (user.role !== 'admin' && doc.isActive === false) {
                return 'Event is no longer active.';
            }
            if (user.role !== 'admin' && doc.college) {
                if (!user.college || doc.college.toString() !== user.college.toString()) {
                    return 'Cross-college bookmarking is not permitted.';
                }
            }
            return null;
        },
    },
    Forum: {
        model: Forum,
        select: '-reports -replies.reports',
        filter: {},
        checkCollege: true,
        canAccess: (doc, user) => {
            if (user.role !== 'admin' && doc.college) {
                if (!user.college || doc.college.toString() !== user.college.toString()) {
                    return 'Cross-college bookmarking is not permitted.';
                }
            }
            return null;
        },
    },
    Story: {
        model: Story,
        select: '',
        filter: { isPublished: true },
        checkCollege: true,
        canAccess: (doc, user) => {
            if (user.role !== 'admin' && doc.isPublished === false) {
                return 'Story is not published.';
            }
            if (user.role !== 'admin' && doc.college) {
                if (!user.college || doc.college.toString() !== user.college.toString()) {
                    return 'Cross-college bookmarking is not permitted.';
                }
            }
            return null;
        },
    },
    User: {
        model: User,
        select: USER_PUBLIC_SELECT,
        filter: { isSuspended: false, role: { $nin: ['admin', 'college_admin'] } },
        checkCollege: true,
        canAccess: (doc, user) => {
            if (user.role !== 'admin') {
                if (doc.role === 'admin' || doc.role === 'college_admin' || doc.isSuspended) {
                    return 'User profile is unavailable.';
                }
                if (doc.role === 'alumni' && doc.verificationStatus !== 'Verified') {
                    return 'Unverified alumni profile cannot be bookmarked.';
                }
                if (doc._id.toString() !== user._id.toString() && doc.college) {
                    if (!user.college || doc.college.toString() !== user.college.toString()) {
                        return 'Cross-college bookmarking is not permitted.';
                    }
                }
            }
            return null;
        },
    },
};

const resolveActor = async (userOrId) => {
    if (userOrId && typeof userOrId === 'object' && userOrId._id) {
        return userOrId;
    }
    const actor = await User.findById(userOrId).select('role college').lean();
    if (!actor) throw new NotFoundError('User not found');
    return actor;
};

/**
 * Toggle a bookmark for a given reference ID and model.
 * Allows removing an existing bookmark, and validates target existence, visibility,
 * and same-college tenant boundary before creating a new bookmark.
 */
const toggleBookmark = async (refId, refModel, userOrId) => {
    if (!refModel || !VALID_REF_MODELS.has(refModel)) {
        throw new BadRequestError('Invalid bookmark target model.');
    }
    if (!refId || !mongoose.Types.ObjectId.isValid(refId)) {
        throw new BadRequestError('Invalid bookmark target ID.');
    }

    const user = await resolveActor(userOrId);
    const existing = await Bookmark.findOne({ user: user._id, refId, refModel });

    if (existing) {
        await existing.deleteOne();
        return { bookmarked: false };
    }

    const policy = MODEL_POLICIES[refModel];
    const Model = policy.model;
    const target = await Model.findById(refId)
        .select('college status isActive isPublished role isSuspended verificationStatus')
        .lean();

    if (!target) {
        throw new NotFoundError(`${refModel} not found.`);
    }

    const denialReason = policy.canAccess(target, user);
    if (denialReason) {
        throw new ForbiddenError(denialReason);
    }

    try {
        await Bookmark.create({ user: user._id, refId, refModel });
        return { bookmarked: true };
    } catch (err) {
        if (err.code === 11000) return { bookmarked: true };
        throw err;
    }
};

/**
 * Get all bookmarks for a user, optionally filtered by model.
 * Re-applies tenant college isolation, visibility filters, and field allowlists
 * when hydrating details so cross-college or moderation fields are never leaked.
 */
const getBookmarks = async (userOrId, modelType) => {
    if (modelType && !VALID_REF_MODELS.has(modelType)) {
        throw new BadRequestError('Invalid bookmark filter model.');
    }

    const user = await resolveActor(userOrId);
    const filter = { user: user._id };
    if (modelType) filter.refModel = modelType;

    const bookmarks = await Bookmark.find(filter).sort({ createdAt: -1 }).lean();
    if (bookmarks.length === 0) return bookmarks;

    const idsByModel = new Map();
    for (const bm of bookmarks) {
        if (!VALID_REF_MODELS.has(bm.refModel)) continue;
        if (!idsByModel.has(bm.refModel)) idsByModel.set(bm.refModel, []);
        idsByModel.get(bm.refModel).push(bm.refId);
    }

    const detailMaps = new Map();
    await Promise.all(
        [...idsByModel.entries()].map(async ([modelName, ids]) => {
            try {
                const policy = MODEL_POLICIES[modelName];
                const Model = policy.model;
                const modelQuery = { _id: { $in: ids } };

                if (user.role !== 'admin') {
                    Object.assign(modelQuery, policy.filter);
                    if (modelName === 'User') {
                        modelQuery.$or = [
                            { role: 'student' },
                            { role: 'alumni', verificationStatus: 'Verified' },
                        ];
                    }
                    if (policy.checkCollege) {
                        const collegeScope = user.college
                            ? [{ college: user.college }, { college: null }, { college: { $exists: false } }]
                            : [{ college: null }, { college: { $exists: false } }];
                        if (modelQuery.$or) {
                            modelQuery.$and = [{ $or: modelQuery.$or }, { $or: collegeScope }];
                            delete modelQuery.$or;
                        } else {
                            modelQuery.$or = collegeScope;
                        }
                    }
                }

                const baseQuery = Model.find(modelQuery);
                const finalQuery = policy.select ? baseQuery.select(policy.select) : baseQuery;
                const docs = await finalQuery.lean();
                detailMaps.set(modelName, new Map(docs.map((d) => [d._id.toString(), d])));
            } catch (_) {
                detailMaps.set(modelName, new Map());
            }
        })
    );

    for (const bm of bookmarks) {
        bm.details = detailMaps.get(bm.refModel)?.get(bm.refId.toString()) || null;
    }

    return bookmarks;
};

module.exports = { toggleBookmark, getBookmarks };
