'use strict';

/**
 * College Sub-Admin Service
 * ─────────────────────────
 * College-scoped operations for college_admin accounts:
 * dashboard stats, student & alumni verification, suspension,
 * ID proof review, and own activity history.
 */

const mongoose = require('mongoose');
const User = require('../../models/User');
const College = require('../../models/College');
const AuditLog = require('../../models/AuditLog');
const RefreshToken = require('../../models/RefreshToken');
const { invalidatePattern } = require('../../config/redis');
const { escapeRegex } = require('../../shared/utils/escapeRegex');
const { parsePagination } = require('../../shared/utils/pagination');
const { sendNotification } = require('../../shared/services/notificationService');

const ANALYTICS_CACHE_PATTERN = '__express__:*:/api/admin/analytics*';
const MATCH_CACHE_PATTERN = '__express__:*:/api/match*';
const MEMBER_ROLES = ['student', 'alumni'];
const ALLOWED_VERIFICATION_STATUSES = ['Pending', 'Verified', 'Rejected'];

const toIdStr = (val) => {
    if (!val) return null;
    if (typeof val === 'object' && val._id) return val._id.toString();
    return val.toString();
};

const requireCollegeScope = (actor) => {
    const collegeId = toIdStr(actor?.college);
    if (!collegeId || !mongoose.Types.ObjectId.isValid(collegeId)) {
        throw Object.assign(
            new Error('No valid college is assigned to this sub-admin account.'),
            { statusCode: 403 }
        );
    }
    return collegeId;
};

const sanitizeMember = (user) => {
    const obj = typeof user.toObject === 'function' ? user.toObject() : { ...user };
    delete obj.password;
    delete obj.idProof;
    return obj;
};

const assertScopedMember = async (targetUserId, collegeId, selectFields = null) => {
    if (!mongoose.Types.ObjectId.isValid(targetUserId)) {
        throw Object.assign(new Error('Invalid user ID'), { statusCode: 400 });
    }

    let query = User.findById(targetUserId);
    if (selectFields) query = query.select(selectFields);
    const user = await query;

    if (!user) {
        throw Object.assign(new Error('User not found'), { statusCode: 404 });
    }
    if (!MEMBER_ROLES.includes(user.role)) {
        throw Object.assign(
            new Error('Action is restricted to student and alumni accounts.'),
            { statusCode: 403 }
        );
    }
    if (!user.college || user.college.toString() !== collegeId) {
        throw Object.assign(
            new Error('Access restricted to members of your own college.'),
            { statusCode: 403 }
        );
    }

    return user;
};

const writeSubAdminAudit = async ({
    actor,
    collegeId,
    action,
    targetId = null,
    targetModel = 'User',
    details = '',
    ip = '',
}) => {
    try {
        await AuditLog.create({
            adminId: actor._id,
            actorRole: 'college_admin',
            actorName: actor.name || '',
            actorEmail: actor.email || '',
            actorCollegeCode: actor.collegeLoginId || '',
            collegeId,
            action,
            targetId,
            targetModel,
            details,
            ip,
        });
    } catch (err) {
        console.error('[CollegeAdminService] Failed to write audit log:', err.message);
    }
};

/**
 * Get college metadata, member verification counts, and recent activity for the sub-admin dashboard.
 */
const getDashboard = async (actor) => {
    const collegeId = requireCollegeScope(actor);
    const collegeObjId = new mongoose.Types.ObjectId(collegeId);

    const [college, facets, recentActivity] = await Promise.all([
        College.findById(collegeId)
            .select('name collegeCode subscriptionStatus subscriptionPlan subscriptionExpiry isActive rollNumberPattern exampleFormat')
            .lean(),
        User.aggregate([
            { $match: { college: collegeObjId, role: { $in: MEMBER_ROLES } } },
            {
                $group: {
                    _id: null,
                    totalStudents: { $sum: { $cond: [{ $eq: ['$role', 'student'] }, 1, 0] } },
                    totalAlumni: { $sum: { $cond: [{ $eq: ['$role', 'alumni'] }, 1, 0] } },
                    pendingStudents: {
                        $sum: {
                            $cond: [
                                { $and: [{ $eq: ['$role', 'student'] }, { $eq: ['$verificationStatus', 'Pending'] }] },
                                1,
                                0,
                            ],
                        },
                    },
                    pendingAlumni: {
                        $sum: {
                            $cond: [
                                { $and: [{ $eq: ['$role', 'alumni'] }, { $eq: ['$verificationStatus', 'Pending'] }] },
                                1,
                                0,
                            ],
                        },
                    },
                    verifiedCount: { $sum: { $cond: [{ $eq: ['$verificationStatus', 'Verified'] }, 1, 0] } },
                    rejectedCount: { $sum: { $cond: [{ $eq: ['$verificationStatus', 'Rejected'] }, 1, 0] } },
                    suspendedCount: { $sum: { $cond: [{ $eq: ['$isSuspended', true] }, 1, 0] } },
                },
            },
        ]),
        AuditLog.find({ collegeId, adminId: actor._id })
            .sort({ createdAt: -1 })
            .limit(5)
            .lean(),
    ]);

    if (!college) {
        throw Object.assign(new Error('Assigned college not found'), { statusCode: 404 });
    }

    const stats = facets[0] || {
        totalStudents: 0,
        totalAlumni: 0,
        pendingStudents: 0,
        pendingAlumni: 0,
        verifiedCount: 0,
        rejectedCount: 0,
        suspendedCount: 0,
    };
    delete stats._id;

    return { college, stats, recentActivity };
};

/**
 * Get paginated verification queue for students and/or alumni of the sub-admin's college.
 */
const getVerificationQueue = async (actor, query = {}) => {
    const collegeId = requireCollegeScope(actor);
    const { role = 'all', status = 'Pending', search } = query;

    const filter = {
        college: collegeId,
        role: MEMBER_ROLES.includes(role) ? role : { $in: MEMBER_ROLES },
        verificationStatus: ALLOWED_VERIFICATION_STATUSES.includes(status) ? status : 'Pending',
    };

    if (search && String(search).trim()) {
        const safe = escapeRegex(String(search).trim());
        filter.$or = [
            { name: { $regex: safe, $options: 'i' } },
            { email: { $regex: safe, $options: 'i' } },
            { collegeRollNumber: { $regex: safe, $options: 'i' } },
        ];
    }

    const { page, limit, skip } = parsePagination(query, 25, 100);

    const [total, queue] = await Promise.all([
        User.countDocuments(filter),
        User.find(filter)
            .select('name email role department collegeRollNumber currentYear company designation graduationYear verificationStatus isSuspended createdAt verifiedAt')
            .sort({ createdAt: 1 })
            .skip(skip)
            .limit(limit)
            .lean(),
    ]);

    return { queue, page, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
};

/**
 * Get paginated directory of all students and alumni belonging to the sub-admin's college.
 */
const getCollegeUsers = async (actor, query = {}) => {
    const collegeId = requireCollegeScope(actor);
    const { role, verificationStatus, accountStatus, department, search, sort } = query;

    const filter = {
        college: collegeId,
        role: MEMBER_ROLES.includes(role) ? role : { $in: MEMBER_ROLES },
    };

    if (verificationStatus && ALLOWED_VERIFICATION_STATUSES.includes(verificationStatus)) {
        filter.verificationStatus = verificationStatus;
    }
    if (accountStatus === 'suspended') filter.isSuspended = true;
    else if (accountStatus === 'active') filter.isSuspended = false;

    if (department && String(department).trim()) {
        filter.department = { $regex: new RegExp(escapeRegex(String(department).trim()), 'i') };
    }
    if (search && String(search).trim()) {
        const safe = escapeRegex(String(search).trim());
        filter.$or = [
            { name: { $regex: safe, $options: 'i' } },
            { email: { $regex: safe, $options: 'i' } },
            { collegeRollNumber: { $regex: safe, $options: 'i' } },
        ];
    }

    const sortConfig = sort === 'oldest' ? { createdAt: 1 } : { createdAt: -1 };
    const { page, limit, skip } = parsePagination(query, 25, 100);

    const [total, users] = await Promise.all([
        User.countDocuments(filter),
        User.find(filter)
            .select('-password -idProof')
            .populate('verifiedBy', 'name email')
            .sort(sortConfig)
            .skip(skip)
            .limit(limit)
            .lean(),
    ]);

    return { users, page, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
};

/**
 * Retrieve a college member's ID proof document for review and log access.
 */
const getUserIdProof = async (actor, targetUserId, ip = '') => {
    const collegeId = requireCollegeScope(actor);
    const user = await assertScopedMember(
        targetUserId,
        collegeId,
        'name email role college verificationStatus idProof'
    );

    await writeSubAdminAudit({
        actor,
        collegeId,
        action: 'VIEW_ID_PROOF',
        targetId: user._id,
        targetModel: 'User',
        details: `Viewed ID proof for ${user.role} ${user.email}`,
        ip,
    });

    return {
        _id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        verificationStatus: user.verificationStatus,
        idProof: user.idProof || '',
    };
};

/**
 * Verify or reject a student or alumni belonging to the sub-admin's college.
 */
const verifyMember = async (actor, targetUserId, status, note = '', ip = '') => {
    if (!['Verified', 'Rejected'].includes(status)) {
        throw Object.assign(new Error('Status must be Verified or Rejected'), { statusCode: 400 });
    }

    const collegeId = requireCollegeScope(actor);
    const user = await assertScopedMember(targetUserId, collegeId);

    user.verificationStatus = status;
    user.verifiedBy = actor._id;
    user.verifiedAt = new Date();
    await user.save();

    const action = `${status === 'Verified' ? 'VERIFY' : 'REJECT'}_${user.role.toUpperCase()}`;
    const trimmedNote = String(note || '').trim();
    const details = trimmedNote
        ? `${user.role} ${user.email} marked as ${status}. Note: ${trimmedNote}`
        : `${user.role} ${user.email} marked as ${status}`;

    await Promise.all([
        invalidatePattern(ANALYTICS_CACHE_PATTERN),
        invalidatePattern(MATCH_CACHE_PATTERN),
        writeSubAdminAudit({
            actor,
            collegeId,
            action,
            targetId: user._id,
            targetModel: 'User',
            details,
            ip,
        }),
    ]);

    const { syncToElasticsearch, buildUserSearchDoc } = require('../../shared/services/searchSync');
    syncToElasticsearch('users', user._id, buildUserSearchDoc(user)).catch(() => {});

    const message = status === 'Verified'
        ? 'Your account has been verified by your college administrator.'
        : `Your account verification was rejected by your college administrator.${trimmedNote ? ` Reason: ${trimmedNote}` : ''}`;
    sendNotification(user._id, 'account_verification', message, `/${user.role}/profile`).catch(() => {});

    return sanitizeMember(user);
};

/**
 * Suspend or unsuspend a student or alumni belonging to the sub-admin's college.
 */
const toggleSuspendMember = async (actor, targetUserId, note = '', ip = '') => {
    const collegeId = requireCollegeScope(actor);
    const user = await assertScopedMember(targetUserId, collegeId);

    user.isSuspended = !user.isSuspended;
    await user.save();

    const action = user.isSuspended ? 'SUSPEND_USER' : 'UNSUSPEND_USER';
    const trimmedNote = String(note || '').trim();
    const baseDetail = user.isSuspended
        ? `Suspended ${user.role} ${user.email}`
        : `Unsuspended ${user.role} ${user.email}`;
    const details = trimmedNote ? `${baseDetail}. Note: ${trimmedNote}` : baseDetail;

    const sideEffects = [
        invalidatePattern(ANALYTICS_CACHE_PATTERN),
        invalidatePattern(MATCH_CACHE_PATTERN),
        writeSubAdminAudit({
            actor,
            collegeId,
            action,
            targetId: user._id,
            targetModel: 'User',
            details,
            ip,
        }),
    ];

    if (user.isSuspended) {
        sideEffects.push(RefreshToken.updateMany({ userId: user._id, isRevoked: false }, { isRevoked: true }));
    }

    await Promise.all(sideEffects);

    const { syncToElasticsearch, buildUserSearchDoc } = require('../../shared/services/searchSync');
    syncToElasticsearch('users', user._id, buildUserSearchDoc(user)).catch(() => {});

    return sanitizeMember(user);
};

/**
 * Get paginated activity history performed by the authenticated sub-admin.
 */
const getMyActivity = async (actor, query = {}) => {
    const collegeId = requireCollegeScope(actor);
    const filter = { collegeId, adminId: actor._id };

    if (query.action && String(query.action).trim()) {
        filter.action = String(query.action).trim().toUpperCase();
    }

    const { page, limit, skip } = parsePagination(query, 25, 100);

    const [total, logs] = await Promise.all([
        AuditLog.countDocuments(filter),
        AuditLog.find(filter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .lean(),
    ]);

    return { logs, page, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
};

module.exports = {
    getDashboard,
    getVerificationQueue,
    getCollegeUsers,
    getUserIdProof,
    verifyMember,
    toggleSuspendMember,
    getMyActivity,
};
