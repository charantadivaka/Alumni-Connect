'use strict';

/**
 * Profile Service
 * ────────────────
 * Business logic for user profile operations.
 * Extracted from profileController.js.
 */

const User = require('../../models/User');
const College = require('../../models/College');
const { invalidatePattern } = require('../../config/redis');
const logger = require('../../config/logger');
const { cloudinary: cloudinaryConfig } = require('../../shared/config');
const { syncToElasticsearch, removeFromElasticsearch, buildUserSearchDoc } = require('../../shared/services/searchSync');
const { IMAGE_MIMES, ID_PROOF_MIMES, validateBase64File, validateOptionalAsset } = require('../../shared/utils/fileValidation');
const { resolveActorContext, assertSameUserCollege, assertNotBlocked } = require('../../shared/utils/tenantGuard');
const { withTransaction, sessionOpts } = require('../../shared/utils/withTransaction');

const MATCH_CACHE_PATTERN = '__express__:*:/api/match*';
const JOB_CACHE_PATTERN = '__express__:*:/api/jobs*';
const ANALYTICS_CACHE_PATTERN = '__express__:*:/api/admin/analytics*';
const MAX_IMAGE_BYTES = Math.floor(3.5 * 1024 * 1024);

const PUBLIC_PROFILE_FIELDS = [
    'name', 'role', 'profilePicture', 'bio', 'department', 'skills', 'careerInterests',
    'graduationYear', 'company', 'designation', 'industry', 'linkedin',
    'yearsOfExperience', 'mentorshipsCount', 'studentsHelped', 'rating',
    'mentorshipAvailability', 'verificationStatus', 'currentYear', 'portfolio',
    'location.city', 'location.country', 'badges', 'college', 'createdAt',
].join(' ');

const PROFILE_ALLOWED_FIELDS = [
    'name', 'bio', 'department', 'skills', 'careerInterests',
    'college', 'collegeRollNumber',
    'graduationYear', 'company', 'designation', 'industry', 'linkedin',
    'yearsOfExperience', 'mentorshipAvailability', 'idProof',
    'currentYear', 'gpa', 'portfolio', 'location',
];

/** Get the requesting user's full profile. */
const getMyProfile = async (userId) => {
    return User.findById(userId)
        .populate('college', 'name rollNumberPattern exampleFormat patternDescription')
        .select('-password');
};

/** Get a peer user's public profile by ID with strict field allowlists, college scoping, and block checks. */
const getProfileById = async (id, requestingUser = null) => {
    const [requester, user] = await Promise.all([
        resolveActorContext(requestingUser),
        User.findById(id)
            .populate('college', 'name')
            .select(`${PUBLIC_PROFILE_FIELDS} isSuspended blockedUsers`)
            .lean(),
    ]);

    if (!user) throw Object.assign(new Error('User not found'), { statusCode: 404 });

    const isAdmin = requester?.role === 'admin';
    const isSelf = requester?._id && requester._id.toString() === user._id.toString();

    if (!isAdmin && !isSelf) {
        if (user.isSuspended || user.role === 'admin' || user.role === 'college_admin') {
            throw Object.assign(new Error('User not found'), { statusCode: 404 });
        }
        assertSameUserCollege(requester, user, 'Access restricted to profiles within your college');
        assertNotBlocked(requester, user, 'Not authorized to view this profile');
    }

    delete user.isSuspended;
    delete user.blockedUsers;
    return user;
};

/**
 * Update the requesting user's profile.
 * Validates college roll-number pattern if college changes.
 * Never allows updating password, role, email, or verificationStatus.
 */
const updateProfile = async (userId, updates) => {
    const safeUpdates = {};
    for (const key of PROFILE_ALLOWED_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(updates, key) && updates[key] !== undefined) {
            safeUpdates[key] = updates[key];
        }
    }

    if (safeUpdates.idProof) {
        validateOptionalAsset(safeUpdates.idProof, {
            allowedMimes: ID_PROOF_MIMES,
            maxBytes: Math.floor(4 * 1024 * 1024),
            label: 'ID proof',
        });
    }

    // Enforce college & roll-number lock once linked, and validate roll-number pattern
    const hasCollegeUpdate = Object.prototype.hasOwnProperty.call(safeUpdates, 'college');
    const hasRollUpdate = safeUpdates.collegeRollNumber !== undefined;

    if (hasCollegeUpdate || hasRollUpdate) {
        const currentUser = await User.findById(userId);
        const isAdmin = currentUser?.role === 'admin';
        const currentCollegeId = currentUser?.college ? (currentUser.college._id || currentUser.college).toString() : null;
        const incomingCollegeId = safeUpdates.college ? safeUpdates.college.toString() : null;

        // Once a non-admin user is linked to a college, prevent switching to another college or clearing it
        if (!isAdmin && currentCollegeId && hasCollegeUpdate && incomingCollegeId !== currentCollegeId) {
            throw Object.assign(
                new Error('College cannot be changed once linked. Contact an administrator.'),
                { statusCode: 403 }
            );
        }

        const targetCollegeId = hasCollegeUpdate
            ? incomingCollegeId
            : currentCollegeId;

        if (targetCollegeId) {
            const collegeDoc = await College.findById(targetCollegeId);
            if (!collegeDoc) throw Object.assign(new Error('Selected college not found'), { statusCode: 400 });

            const rollToTest = (
                hasRollUpdate
                    ? safeUpdates.collegeRollNumber
                    : currentUser?.collegeRollNumber || ''
            ).trim();

            const { compileSafePattern } = require('../../shared/utils/safeRegex');
            const pattern = compileSafePattern(collegeDoc.rollNumberPattern);
            if (!pattern) {
                logger.error('[ProfileService] Malformed rollNumberPattern', {
                    collegeId: String(collegeDoc._id),
                });
            } else if (!pattern.test(rollToTest)) {
                throw Object.assign(
                    new Error(
                        `Your roll number "${rollToTest}" doesn't match the ${collegeDoc.name} format. ` +
                        `Expected: ${collegeDoc.exampleFormat}` +
                        (collegeDoc.patternDescription ? ` — ${collegeDoc.patternDescription}` : '')
                    ),
                    { statusCode: 400 }
                );
            }
        }

        // Prevent changing roll number after a college is already linked (non-admin)
        if (!isAdmin && currentCollegeId && hasRollUpdate) {
            const currentRoll = (currentUser?.collegeRollNumber || '').trim();
            const incomingRoll = String(safeUpdates.collegeRollNumber || '').trim();
            if (incomingRoll !== currentRoll) {
                throw Object.assign(
                    new Error('College roll number cannot be changed once linked. Contact an administrator.'),
                    { statusCode: 403 }
                );
            }
        }

        // Linking a college for the first time must require re-verification
        if (!isAdmin && !currentCollegeId && incomingCollegeId) {
            safeUpdates.verificationStatus = 'Pending';
            safeUpdates.verifiedBy = null;
            safeUpdates.verifiedAt = null;
        }
    }

    let user;
    try {
        user = await User.findByIdAndUpdate(
            userId,
            { $set: safeUpdates },
            { new: true, runValidators: true }
        )
            .populate('college', 'name rollNumberPattern exampleFormat patternDescription')
            .select('-password');
    } catch (err) {
        if (err?.code === 11000) {
            throw Object.assign(new Error('Roll number already registered for this college'), { statusCode: 400 });
        }
        throw err;
    }

    if (user && user.role !== 'admin' && user.role !== 'college_admin') {
        syncToElasticsearch('users', user._id, buildUserSearchDoc(user)).catch(() => {});
    }

    await invalidatePattern(MATCH_CACHE_PATTERN);
    return user;
};

/**
 * Upload or update the user's profile picture.
 * Uses Cloudinary if configured, otherwise stores base64 directly.
 * Deletes the old Cloudinary image to prevent orphaned files.
 */
const uploadPicture = async (userId, imageData) => {
    validateBase64File(imageData, {
        allowedMimes: IMAGE_MIMES,
        maxBytes: MAX_IMAGE_BYTES,
        label: 'Image',
    });

    let finalImageUrl = imageData;

    if (cloudinaryConfig.isConfigured) {
        const cloudinary = require('../../config/cloudinary');

        // Delete the old Cloudinary image (if one exists) before uploading new one
        const existingUser = await User.findById(userId).select('profilePicture');
        if (existingUser?.profilePicture && existingUser.profilePicture.includes('cloudinary.com')) {
            try {
                // Extract the public_id from the Cloudinary URL
                // URL format: https://res.cloudinary.com/<cloud>/image/upload/<version>/<folder>/<public_id>.<ext>
                const urlParts = existingUser.profilePicture.split('/');
                const uploadIndex = urlParts.indexOf('upload');
                if (uploadIndex !== -1) {
                    // Everything after 'upload/<version>/' is the public_id (without extension)
                    const pathAfterUpload = urlParts.slice(uploadIndex + 2).join('/');
                    const publicId = pathAfterUpload.replace(/\.[^/.]+$/, ''); // remove extension
                    await cloudinary.uploader.destroy(publicId);
                }
            } catch (cleanupErr) {
                // Non-fatal: log but don't block the upload
                logger.warn('[Cloudinary] Failed to delete old profile image', { error: cleanupErr.message });
            }
        }

        const result = await cloudinary.uploader.upload(imageData, {
            folder: 'alumniconnect/profiles',
            width:  300,
            crop:   'scale',
        });
        finalImageUrl = result.secure_url;
    }

    const user = await User.findByIdAndUpdate(
        userId,
        { profilePicture: finalImageUrl },
        { new: true }
    ).select('-password');

    await invalidatePattern(MATCH_CACHE_PATTERN);
    return user;
};

/**
 * Cascade-delete user account and all associated data.
 * Returns the user ID so the caller can clear the auth cookie.
 */
const deleteAccount = async (userId) => {
    const Job           = require('../../models/Job');
    const Event         = require('../../models/Event');
    const Mentorship    = require('../../models/Mentorship');
    const MockInterview = require('../../models/MockInterview');
    const Story         = require('../../models/Story');
    const Forum         = require('../../models/Forum');
    const Connection    = require('../../models/Connection');
    const Message       = require('../../models/Message');
    const Notification  = require('../../models/Notification');
    const JobApplication = require('../../models/JobApplication');
    const MentorSlot    = require('../../models/MentorSlot');
    const Resume        = require('../../models/Resume');
    const Referral      = require('../../models/Referral');
    const Bookmark      = require('../../models/Bookmark');
    const PasswordReset = require('../../models/PasswordReset');
    const RefreshToken  = require('../../models/RefreshToken');
    const { destroyCloudinaryResumeAsset } = require('../resumes/resume.service');

    const mongoose      = require('mongoose');
    const [mentorshipDocs, interviewDocs, userResumes, targetUser, userJobs, userEvents, userStories, userForums] = await Promise.all([
        Mentorship.find({ student: userId, slot: { $ne: null } }).select('slot').lean(),
        MockInterview.find({ student: userId, slot: { $ne: null } }).select('slot').lean(),
        Resume.find({ student: userId }).select('fileData cloudinaryPublicId').lean(),
        User.findById(userId).select('profilePicture').lean(),
        Job.find({ postedBy: userId }).select('_id').lean(),
        Event.find({ createdBy: userId }).select('_id').lean(),
        Story.find({ author: userId }).select('_id').lean(),
        Forum.find({ author: userId }).select('_id').lean(),
    ]);

    const userJobIds = (userJobs || []).map(j => j._id);
    const userEventIds = (userEvents || []).map(e => e._id);
    const userStoryIds = (userStories || []).map(s => s._id);
    const userForumIds = (userForums || []).map(f => f._id);
    const userIdMatch = mongoose.Types.ObjectId.isValid(userId)
        ? new mongoose.Types.ObjectId(userId)
        : userId;

    const bookmarkOr = [
        { user: userId },
        { refId: userId, refModel: 'User' },
    ];
    if (userJobIds.length > 0) bookmarkOr.push({ refId: { $in: userJobIds }, refModel: 'Job' });
    if (userEventIds.length > 0) bookmarkOr.push({ refId: { $in: userEventIds }, refModel: 'Event' });
    if (userStoryIds.length > 0) bookmarkOr.push({ refId: { $in: userStoryIds }, refModel: 'Story' });
    if (userForumIds.length > 0) bookmarkOr.push({ refId: { $in: userForumIds }, refModel: 'Forum' });

    const bookedSlotIds = [
        ...(mentorshipDocs || []).map(m => m.slot),
        ...(interviewDocs || []).map(i => i.slot),
    ].filter(Boolean);

    // Clean up Cloudinary assets (profile picture + uploaded resumes)
    if (cloudinaryConfig.isConfigured) {
        const cloudinary = require('../../config/cloudinary');
        if (targetUser?.profilePicture && targetUser.profilePicture.includes('cloudinary.com')) {
            try {
                const urlParts = targetUser.profilePicture.split('/');
                const uploadIndex = urlParts.indexOf('upload');
                if (uploadIndex !== -1) {
                    const pathAfterUpload = urlParts.slice(uploadIndex + 2).join('/');
                    const publicId = pathAfterUpload.replace(/\.[^/.]+$/, '');
                    await cloudinary.uploader.destroy(publicId);
                }
            } catch (err) {
                logger.warn('[Cloudinary] Failed to delete profile picture on account deletion', {
                    userId: String(userId),
                    error: err.message,
                });
            }
        }
        if (Array.isArray(userResumes) && userResumes.length > 0) {
            await Promise.all(userResumes.map(r => destroyCloudinaryResumeAsset(r)));
        }
    }

    await withTransaction(async (session) => {
        const opts = sessionOpts(session);
        const call = (model, method, ...args) => (opts ? model[method](...args, opts) : model[method](...args));
        const cleanupOps = [
            call(Job, 'deleteMany', { postedBy: userId }),
            call(JobApplication, 'deleteMany', { $or: [{ applicant: userId }, { job: { $in: userJobIds } }] }),
            call(Event, 'deleteMany', { createdBy: userId }),
            call(Mentorship, 'deleteMany', { $or: [{ student: userId }, { alumni: userId }] }),
            call(MockInterview, 'deleteMany', { $or: [{ student: userId }, { alumni: userId }] }),
            call(Story, 'deleteMany', { author: userId }),
            call(Forum, 'deleteMany', { author: userId }),
            call(Connection, 'deleteMany', { $or: [{ sender: userId }, { receiver: userId }] }),
            call(Message, 'deleteMany', { $or: [{ sender: userId }, { receiver: userId }] }),
            call(Notification, 'deleteMany', { user: userId }),
            call(MentorSlot, 'deleteMany', { alumni: userId }),
            call(Resume, 'deleteMany', { student: userId }),
            call(Referral, 'deleteMany', { $or: [{ student: userId }, { alumni: userId }] }),
            call(Bookmark, 'deleteMany', { $or: bookmarkOr }),
            call(PasswordReset, 'deleteMany', { userId }),
            call(RefreshToken, 'deleteMany', { userId }),
            // Remove stale userId references & keep denormalized engagement counters accurate
            call(User, 'updateMany', { blockedUsers: userId }, { $pull: { blockedUsers: userId } }),
            call(Event, 'updateMany', { rsvps: userId }, { $pull: { rsvps: userId } }),
            call(Forum, 'updateMany', { upvotes: userId }, { $pull: { upvotes: userId }, $inc: { upvoteCount: -1 } }),
            call(Forum, 'updateMany', { followers: userId }, { $pull: { followers: userId } }),
            call(
                Forum,
                'updateMany',
                { 'replies.author': userId },
                [
                    {
                        $set: {
                            replies: {
                                $filter: {
                                    input: '$replies',
                                    as: 'r',
                                    cond: { $ne: ['$$r.author', userIdMatch] },
                                },
                            },
                        },
                    },
                    { $set: { replyCount: { $size: '$replies' } } },
                ]
            ),
            call(Story, 'updateMany', { likes: userId }, { $pull: { likes: userId }, $inc: { likeCount: -1 } }),
        ];

        if (bookedSlotIds.length > 0) {
            cleanupOps.push(call(MentorSlot, 'updateMany', { _id: { $in: bookedSlotIds } }, { isBooked: false }));
        }

        await Promise.all(cleanupOps);
        await call(User, 'findByIdAndDelete', userId);
    }, { label: 'profile.deleteAccount' });
    removeFromElasticsearch('users', userId).catch(() => {});
    if (userJobIds.length > 0) {
        await Promise.all(
            userJobIds.map((jobId) => removeFromElasticsearch('jobs', jobId).catch(() => {}))
        );
    }
    await Promise.all([
        invalidatePattern(MATCH_CACHE_PATTERN),
        invalidatePattern(JOB_CACHE_PATTERN),
        invalidatePattern(ANALYTICS_CACHE_PATTERN),
    ]);
};

module.exports = { getMyProfile, getProfileById, updateProfile, uploadPicture, deleteAccount };
