'use strict';

/**
 * Admin Service
 * ──────────────
 * Business logic for admin operations: user management,
 * verification, analytics, and reported content.
 * Extracted from adminController.js.
 */

const User          = require('../../models/User');
const Job           = require('../../models/Job');
const Mentorship    = require('../../models/Mentorship');
const Story         = require('../../models/Story');
const Event         = require('../../models/Event');
const Forum         = require('../../models/Forum');
const JobApplication = require('../../models/JobApplication');
const Bookmark      = require('../../models/Bookmark');
const RefreshToken  = require('../../models/RefreshToken');
const AuditLog      = require('../../models/AuditLog');
const crypto        = require('crypto');
const mongoose      = require('mongoose');
const College       = require('../../models/College');
const PasswordReset = require('../../models/PasswordReset');
const { server: serverConfig } = require('../../shared/config');
const logger = require('../../config/logger');
const { generateUniqueCollegeCode } = require('../../shared/utils/collegeCode');
const { sendCollegeAdminWelcomeEmail } = require('../../utils/emailService');
const { invalidatePattern } = require('../../config/redis');
const { escapeRegex }       = require('../../shared/utils/escapeRegex');
const { parsePagination }   = require('../../shared/utils/pagination');
const { recordAuditLog }    = require('../../shared/services/auditLog.service');

const ANALYTICS_CACHE_PATTERN = '__express__:*:/api/admin/analytics*';
const GROWTH_CACHE_PATTERN    = '__express__:*:/api/admin/growth*';
const MATCH_CACHE_PATTERN     = '__express__:*:/api/match*';
const JOB_CACHE_PATTERN       = '__express__:*:/api/jobs*';
const ACTIVE_REPORT_FILTER    = { reports: { $elemMatch: { status: { $in: ['Pending', 'Under Review'] } } } };

const facetCount = (res, key) => res?.[0]?.[key]?.[0]?.n || 0;

/** Get all users with advanced filters, sorting, and pagination. */
const getAllUsers = async (query = {}) => {
    const { role, search, accountStatus, verificationStatus, college, department, sort } = query;
    const filter = {};
    if (role) filter.role = role;
    
    // Account Status
    if (accountStatus === 'suspended' || accountStatus === 'banned') filter.isSuspended = true;
    else if (accountStatus === 'active') filter.isSuspended = false;

    // Verification Status
    if (verificationStatus) filter.verificationStatus = verificationStatus;

    // College
    if (college) filter.college = college;

    // Department
    if (department) filter.department = { $regex: new RegExp(escapeRegex(department), 'i') };

    // Search
    if (search) {
        const safe = escapeRegex(search);
        filter.$or = [
            { name:  { $regex: safe, $options: 'i' } },
            { email: { $regex: safe, $options: 'i' } },
        ];
    }

    // Sort
    const sortConfig = {};
    if (sort === 'oldest') {
        sortConfig.createdAt = 1;
    } else {
        // default 'newest'
        sortConfig.createdAt = -1;
    }

    const { page, limit, skip } = parsePagination(query, 25, 100);

    const [total, users] = await Promise.all([
        User.countDocuments(filter),
        User.find(filter)
            .select('-password -idProof')
            .populate('college', 'name')
            .sort(sortConfig)
            .skip(skip)
            .limit(limit),
    ]);

    return { users, page, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
};

/** Get paginated users pending verification (defaults to alumni; supports role=student|alumni|all). */
const getVerificationQueue = async (query = {}) => {
    const { role = 'alumni' } = query;
    const roleFilter = role === 'all'
        ? { $in: ['student', 'alumni'] }
        : (role === 'student' ? 'student' : 'alumni');
    const filter = { role: roleFilter, verificationStatus: 'Pending' };
    const { page, limit, skip } = parsePagination(query, 25, 100);

    const [total, queue] = await Promise.all([
        User.countDocuments(filter),
        User.find(filter)
            .select('name email role department company designation graduationYear currentYear college collegeRollNumber createdAt')
            .populate('college', 'name')
            .sort({ createdAt: 1 })
            .skip(skip)
            .limit(limit),
    ]);

    return { queue, page, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
};

/** Fetch idProof document on demand for a specific user under review. */
const getUserIdProof = async (userId) => {
    const user = await User.findById(userId).select('idProof name email verificationStatus').lean();
    if (!user) throw Object.assign(new Error('User not found'), { statusCode: 404 });
    return { _id: user._id, idProof: user.idProof || '' };
};

/**
 * Verify or reject an alumni.
 * Logs the action and invalidates relevant caches.
 */
const verifyAlumni = async (userId, status, adminUser, ip) => {
    if (!['Verified', 'Rejected'].includes(status)) {
        throw Object.assign(new Error('Status must be Verified or Rejected'), { statusCode: 400 });
    }

    const user = await User.findByIdAndUpdate(
        userId,
        {
            verificationStatus: status,
            verifiedBy: adminUser._id,
            verifiedAt: new Date(),
        },
        { new: true }
    ).select('-password');

    if (!user) throw Object.assign(new Error('User not found'), { statusCode: 404 });

    await Promise.all([
        invalidatePattern(ANALYTICS_CACHE_PATTERN),
        invalidatePattern(MATCH_CACHE_PATTERN),
        recordAuditLog({
            actor:       adminUser,
            actorRole:   'admin',
            collegeId:   user.college || null,
            action:      status === 'Verified' ? 'VERIFY_ALUMNI' : 'REJECT_ALUMNI',
            targetId:    user._id,
            targetModel: 'User',
            details:     `Verification status for ${user.role} set to ${status}`,
            ip,
        }),
    ]);

    if (user.role !== 'admin' && user.role !== 'college_admin') {
        const { syncToElasticsearch, buildUserSearchDoc } = require('../../shared/services/searchSync');
        syncToElasticsearch('users', user._id, buildUserSearchDoc(user)).catch(() => {});
    }

    return user;
};

/**
 * Toggle suspension status of a user.
 * Logs the action.
 */
const toggleSuspend = async (userId, adminUser, ip) => {
    const user = await User.findById(userId);
    if (!user) throw Object.assign(new Error('User not found'), { statusCode: 404 });
    if (user.role === 'admin') throw Object.assign(new Error('Cannot suspend admin'), { statusCode: 400 });

    user.isSuspended = !user.isSuspended;
    await user.save();

    const sideEffects = [
        invalidatePattern(ANALYTICS_CACHE_PATTERN),
        invalidatePattern(MATCH_CACHE_PATTERN),
        recordAuditLog({
            actor:       adminUser,
            actorRole:   'admin',
            collegeId:   user.college || null,
            action:      user.isSuspended ? 'SUSPEND_USER' : 'UNSUSPEND_USER',
            targetId:    user._id,
            targetModel: 'User',
            details:     user.isSuspended ? `Suspended ${user.role} account` : `Reactivated ${user.role} account`,
            ip,
        }),
    ];

    if (user.isSuspended) {
        sideEffects.push(RefreshToken.updateMany({ userId: user._id, isRevoked: false }, { isRevoked: true }));
    }

    await Promise.all(sideEffects);

    if (user.role !== 'admin' && user.role !== 'college_admin') {
        const { syncToElasticsearch, buildUserSearchDoc } = require('../../shared/services/searchSync');
        syncToElasticsearch('users', user._id, buildUserSearchDoc(user)).catch(() => {});
    }

    return user;
};

const getAnalytics = async () => {
    const MockInterview = require('../../models/MockInterview');
    const College = require('../../models/College');
    const Connection = require('../../models/Connection');
    const Referral = require('../../models/Referral');
    
    const now = new Date();
    const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const in7Days = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    const in15Days = new Date(now.getTime() + 15 * 24 * 60 * 60 * 1000);

    const startOfMonth = new Date(now);
    startOfMonth.setDate(1);
    startOfMonth.setHours(0, 0, 0, 0);

    const countStage = [{ $count: 'n' }];

    const [
        userFacets,
        jobFacets,
        mentorshipFacets,
        interviewFacets,
        forumFacets,
        collegeFacets,
        totalJobApplications,
        totalStories,
        totalEvents,
        connectionsCreated,
        referralsCompleted,
    ] = await Promise.all([
        User.aggregate([{
            $facet: {
                total: countStage,
                students: [{ $match: { role: 'student' } }, ...countStage],
                alumni: [{ $match: { role: 'alumni' } }, ...countStage],
                pendingVerifications: [{ $match: { role: 'alumni', verificationStatus: 'Pending' } }, ...countStage],
                recentRegistrations: [{ $match: { createdAt: { $gte: weekAgo } } }, ...countStage],
                reportedUsers: [{ $match: ACTIVE_REPORT_FILTER }, ...countStage],
            },
        }]),
        Job.aggregate([{
            $facet: {
                active: [{ $match: { status: 'Active' } }, ...countStage],
                approachingDeadline: [{ $match: { status: 'Active', deadline: { $gte: now, $lte: in7Days } } }, ...countStage],
                postedThisMonth: [{ $match: { createdAt: { $gte: startOfMonth } } }, ...countStage],
            },
        }]),
        Mentorship.aggregate([{
            $facet: {
                total: countStage,
                completed: [{ $match: { status: 'Completed' } }, ...countStage],
                accepted: [{ $match: { status: 'Accepted' } }, ...countStage],
            },
        }]),
        MockInterview.aggregate([{
            $facet: {
                total: countStage,
                completed: [{ $match: { status: 'Completed' } }, ...countStage],
            },
        }]),
        Forum.aggregate([{
            $facet: {
                total: countStage,
                reported: [{ $match: ACTIVE_REPORT_FILTER }, ...countStage],
            },
        }]),
        College.aggregate([{
            $facet: {
                total: countStage,
                expiring: [{
                    $match: {
                        $or: [
                            { subscriptionStatus: { $in: ['Expired', 'Payment Pending'] } },
                            { subscriptionExpiry: { $gte: now, $lte: in15Days } },
                        ],
                    },
                }, ...countStage],
            },
        }]),
        JobApplication.countDocuments(),
        Story.countDocuments({ isPublished: true }),
        Event.countDocuments({ isActive: true }),
        Connection.countDocuments({ status: 'Accepted' }),
        Referral.countDocuments({ status: 'Submitted' }),
    ]);

    const totalUsers = facetCount(userFacets, 'total');
    const totalStudents = facetCount(userFacets, 'students');
    const totalAlumni = facetCount(userFacets, 'alumni');
    const pendingVerifications = facetCount(userFacets, 'pendingVerifications');
    const recentRegistrations = facetCount(userFacets, 'recentRegistrations');
    const reportedUsers = facetCount(userFacets, 'reportedUsers');

    const totalJobs = facetCount(jobFacets, 'active');
    const jobsApproachingDeadline = facetCount(jobFacets, 'approachingDeadline');
    const jobsPostedThisMonth = facetCount(jobFacets, 'postedThisMonth');

    const totalMentorships = facetCount(mentorshipFacets, 'total');
    const mentorshipsCompleted = facetCount(mentorshipFacets, 'completed');
    const activeMentorships = facetCount(mentorshipFacets, 'accepted');

    const totalMockInterviews = facetCount(interviewFacets, 'total');
    const mockInterviewsCompleted = facetCount(interviewFacets, 'completed');

    const totalForums = facetCount(forumFacets, 'total');
    const reportedPosts = facetCount(forumFacets, 'reported');

    const totalColleges = facetCount(collegeFacets, 'total');
    const expiringColleges = facetCount(collegeFacets, 'expiring');

    const averageApplicationsPerJob = totalJobs > 0 ? Number((totalJobApplications / totalJobs).toFixed(1)) : 0;

    return {
        totalUsers, totalStudents, totalAlumni, totalJobs,
        totalMentorships, totalMockInterviews, totalJobApplications,
        totalStories, totalEvents, totalForums,
        pendingVerifications, recentRegistrations,
        totalColleges, reportedPosts, reportedUsers, jobsApproachingDeadline,
        expiringColleges,
        mentorshipsCompleted, connectionsCreated, activeMentorships,
        mockInterviewsCompleted, jobsPostedThisMonth, referralsCompleted,
        averageApplicationsPerJob
    };
};

/** Paginated helper for active moderation report queues. */
const fetchReportedQueue = async (Model, { select = null, populateAuthor, sort, query = {} }) => {
    const { page, limit, skip } = parsePagination(query, 20, 100);
    let listQuery = Model.find(ACTIVE_REPORT_FILTER);
    if (select) listQuery = listQuery.select(select);
    if (populateAuthor) listQuery = listQuery.populate(populateAuthor.path, populateAuthor.fields);
    listQuery = listQuery.populate('reports.reportedBy', 'name email').sort(sort).skip(skip).limit(limit);

    const [total, items] = await Promise.all([
        Model.countDocuments(ACTIVE_REPORT_FILTER),
        listQuery,
    ]);

    return { items, page, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
};

/** Get jobs with at least one pending/under-review report. */
const getReportedJobs = async (query = {}) => {
    return fetchReportedQueue(Job, {
        populateAuthor: { path: 'postedBy', fields: 'name email profilePicture' },
        sort: { createdAt: -1 },
        query,
    });
};

/** Get events with at least one pending/under-review report. */
const getReportedEvents = async (query = {}) => {
    return fetchReportedQueue(Event, {
        populateAuthor: { path: 'createdBy', fields: 'name email profilePicture' },
        sort: { date: -1 },
        query,
    });
};

/** Get forum threads with at least one pending/under-review report. */
const getReportedForums = async (query = {}) => {
    return fetchReportedQueue(Forum, {
        populateAuthor: { path: 'author', fields: 'name email profilePicture' },
        sort: { createdAt: -1 },
        query,
    });
};

/** Get users with at least one pending/under-review report. */
const getReportedUsers = async (query = {}) => {
    return fetchReportedQueue(User, {
        select: 'name email role company department profilePicture isSuspended reports createdAt',
        sort: { createdAt: -1 },
        query,
    });
};

/** Get user growth analytics grouped by UTC date, zero-filling missing calendar days. */
const getUserGrowth = async (days = 30) => {
    const parsed = parseInt(days, 10);
    const windowDays = Number.isFinite(parsed) ? Math.min(Math.max(parsed, 1), 365) : 30;

    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);

    const startDate = new Date(today);
    startDate.setUTCDate(startDate.getUTCDate() - (windowDays - 1));

    const growth = await User.aggregate([
        {
            $match: {
                role: { $in: ['student', 'alumni'] },
                createdAt: { $gte: startDate },
            },
        },
        {
            $group: {
                _id: {
                    date: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
                    role: '$role',
                },
                count: { $sum: 1 },
            },
        },
        { $sort: { '_id.date': 1 } },
    ]);

    const dateMap = new Map();
    for (let i = 0; i < windowDays; i++) {
        const d = new Date(startDate);
        d.setUTCDate(startDate.getUTCDate() + i);
        const key = d.toISOString().slice(0, 10);
        dateMap.set(key, { date: key, students: 0, alumni: 0, total: 0 });
    }

    growth.forEach((item) => {
        const key = item._id.date;
        const entry = dateMap.get(key);
        if (!entry) return;
        if (item._id.role === 'student') entry.students = item.count;
        if (item._id.role === 'alumni') entry.alumni = item.count;
        entry.total = entry.students + entry.alumni;
    });

    return [...dateMap.values()];
};

/** Get aggregated chart breakdown datasets for the Admin Analytics dashboard. */
const getAnalyticsCharts = async () => {
    const MockInterview = require('../../models/MockInterview');

    const [mentorshipRaw, interviewRaw, jobTypesRaw, verificationRaw] = await Promise.all([
        Mentorship.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
        MockInterview.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
        Job.aggregate([
            { $match: { status: 'Active' } },
            { $group: { _id: '$jobType', count: { $sum: 1 } } },
            { $sort: { count: -1 } },
        ]),
        User.aggregate([
            { $match: { role: 'alumni' } },
            { $group: { _id: '$verificationStatus', count: { $sum: 1 } } },
        ]),
    ]);

    const toCountMap = (rows) => new Map(rows.map((r) => [r._id || 'Other', r.count]));

    const mentorshipMap = toCountMap(mentorshipRaw);
    const mentorshipFunnel = ['Pending', 'Accepted', 'Completed', 'Rejected', 'Cancelled'].map((stage) => ({
        stage,
        count: mentorshipMap.get(stage) || 0,
    }));

    const interviewMap = toCountMap(interviewRaw);
    const interviewFunnel = ['Pending', 'Accepted', 'Completed', 'Rejected'].map((stage) => ({
        stage,
        count: interviewMap.get(stage) || 0,
    }));

    const jobTypes = jobTypesRaw.map((item) => ({
        name: item._id || 'Other',
        value: item.count,
    }));

    const verificationMap = toCountMap(verificationRaw);
    const verificationBreakdown = ['Verified', 'Pending', 'Rejected'].map((status) => ({
        name: status,
        value: verificationMap.get(status) || 0,
    }));

    return {
        mentorshipFunnel,
        interviewFunnel,
        jobTypes,
        verificationBreakdown,
    };
};

const REPORT_MODEL_MAP = {
    job:   { model: Job,   getAuthor: target => target.postedBy,  name: 'Job' },
    event: { model: Event, getAuthor: target => target.createdBy, name: 'Event' },
    forum: { model: Forum, getAuthor: target => target.author,    name: 'Forum' },
    user:  { model: User,  getAuthor: target => target._id,       name: 'User' },
};

/** Resolve a report by taking an action */
const resolveReport = async (type, targetId, reportId, action, adminUser, ip) => {
    const normalizedType = type?.toLowerCase();
    const entry = REPORT_MODEL_MAP[normalizedType];
    if (!entry) throw Object.assign(new Error(`Invalid report type: ${type}`), { statusCode: 400 });

    const { model: Model, getAuthor, name: modelName } = entry;
    const target = await Model.findById(targetId);
    if (!target) throw Object.assign(new Error(`${type} not found`), { statusCode: 404 });

    const report = target.reports?.id(reportId);
    if (!report) throw Object.assign(new Error('Report not found'), { statusCode: 404 });

    const authorId = getAuthor(target);
    const author = authorId ? await User.findById(authorId) : null;
    const Message = require('../../models/Message');

    if (action === 'dismiss') {
        report.status = 'Dismissed';
        await target.save();
    } else if (action === 'remove') {
        if (normalizedType === 'user') {
            if (target.role === 'admin') {
                throw Object.assign(new Error('Cannot remove admin user'), { statusCode: 400 });
            }
            const { deleteAccount } = require('../profile/profile.service');
            await deleteAccount(target._id);
        } else {
            await target.deleteOne();
            if (normalizedType === 'job') {
                await Promise.all([
                    JobApplication.deleteMany({ job: target._id }),
                    Bookmark.deleteMany({ refId: target._id, refModel: 'Job' }),
                ]);
                const { removeFromElasticsearch } = require('../../shared/services/searchSync');
                removeFromElasticsearch('jobs', target._id).catch(() => {});
            } else if (normalizedType === 'event' || normalizedType === 'forum') {
                const bmModel = normalizedType === 'event' ? 'Event' : 'Forum';
                await Bookmark.deleteMany({ refId: target._id, refModel: bmModel });
            }
        }
    } else if (action === 'warn') {
        report.status = 'Resolved';
        await target.save();
        if (author) {
            // NOTE: Admin system messages intentionally bypass the Connection
            // requirement enforced in message.service.js. This is a privileged
            // admin action — the admin does not need an Accepted connection to
            // send warnings to users.
            await Message.create({
                sender: adminUser._id,
                receiver: author._id,
                text: `[Admin Warning] Your ${type} has been reviewed due to reports and was found to violate community guidelines. Please ensure future posts comply with our rules.`
            });
        }
    } else if (action === 'suspend') {
        if (author && author.role === 'admin') {
            throw Object.assign(new Error('Cannot suspend admin'), { statusCode: 400 });
        }
        report.status = 'Resolved';
        await target.save();
        if (author) {
            author.isSuspended = true;
            await author.save();
            await RefreshToken.updateMany({ userId: author._id, isRevoked: false }, { isRevoked: true });
            const { syncToElasticsearch, buildUserSearchDoc } = require('../../shared/services/searchSync');
            syncToElasticsearch('users', author._id, buildUserSearchDoc(author)).catch(() => {});
        }
    } else if (action === 'reviewing') {
        report.status = 'Under Review';
        await target.save();
    } else {
        throw Object.assign(new Error('Invalid action'), { statusCode: 400 });
    }

    await Promise.all([
        invalidatePattern(ANALYTICS_CACHE_PATTERN),
        invalidatePattern(GROWTH_CACHE_PATTERN),
        invalidatePattern(MATCH_CACHE_PATTERN),
        invalidatePattern(JOB_CACHE_PATTERN),
        recordAuditLog({
            actor:       adminUser,
            actorRole:   'admin',
            collegeId:   target.college || null,
            action:      `RESOLVE_REPORT_${action.toUpperCase()}`,
            targetId,
            targetModel: modelName,
            details:     `Report ${reportId} resolved with action: ${action}`,
            ip,
        }),
    ]);

    return target;
};

const buildDateRangeFilter = (from, to) => {
    const range = {};
    if (from) {
        const start = new Date(from);
        if (!Number.isNaN(start.getTime())) range.$gte = start;
    }
    if (to) {
        const end = new Date(to);
        if (!Number.isNaN(end.getTime())) range.$lte = end;
    }
    return Object.keys(range).length > 0 ? range : null;
};

/** List all college sub-admin accounts with college metadata and action summary counts. */
const getSubAdmins = async (query = {}) => {
    const { college, search, status } = query;
    const filter = { role: 'college_admin' };

    if (college && mongoose.Types.ObjectId.isValid(college)) {
        filter.college = new mongoose.Types.ObjectId(college);
    }
    if (status === 'suspended') filter.isSuspended = true;
    else if (status === 'active') filter.isSuspended = false;

    if (search && String(search).trim()) {
        const safe = escapeRegex(String(search).trim());
        filter.$or = [
            { name: { $regex: safe, $options: 'i' } },
            { email: { $regex: safe, $options: 'i' } },
            { collegeLoginId: { $regex: safe, $options: 'i' } },
        ];
    }

    const { page, limit, skip } = parsePagination(query, 25, 100);

    const [total, subAdmins] = await Promise.all([
        User.countDocuments(filter),
        User.find(filter)
            .select('-password -idProof')
            .populate('college', 'name collegeCode subscriptionStatus isActive')
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .lean(),
    ]);

    const ids = subAdmins.map((u) => u._id);
    const statsMap = new Map();

    if (ids.length > 0) {
        const agg = await AuditLog.aggregate([
            { $match: { adminId: { $in: ids }, actorRole: 'college_admin' } },
            {
                $group: {
                    _id: '$adminId',
                    totalActions: { $sum: 1 },
                    verificationsCount: {
                        $sum: { $cond: [{ $in: ['$action', ['VERIFY_STUDENT', 'VERIFY_ALUMNI']] }, 1, 0] },
                    },
                    rejectionsCount: {
                        $sum: { $cond: [{ $in: ['$action', ['REJECT_STUDENT', 'REJECT_ALUMNI']] }, 1, 0] },
                    },
                    suspensionsCount: {
                        $sum: { $cond: [{ $in: ['$action', ['SUSPEND_USER', 'UNSUSPEND_USER']] }, 1, 0] },
                    },
                    lastActionAt: { $max: '$createdAt' },
                },
            },
        ]);
        agg.forEach((row) => statsMap.set(row._id.toString(), row));
    }

    const enriched = subAdmins.map((u) => {
        const stats = statsMap.get(u._id.toString());
        return {
            ...u,
            stats: {
                totalActions: stats?.totalActions || 0,
                verificationsCount: stats?.verificationsCount || 0,
                rejectionsCount: stats?.rejectionsCount || 0,
                suspensionsCount: stats?.suspensionsCount || 0,
                lastActionAt: stats?.lastActionAt || null,
            },
        };
    });

    return { subAdmins: enriched, page, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
};

/** Get paginated AuditLog entries for a specific sub-admin (works even after deletion). */
const getSubAdminActivity = async (subAdminId, query = {}) => {
    if (!mongoose.Types.ObjectId.isValid(subAdminId)) {
        throw Object.assign(new Error('Invalid sub-admin ID'), { statusCode: 400 });
    }

    const filter = { adminId: new mongoose.Types.ObjectId(subAdminId) };
    if (query.action && String(query.action).trim()) {
        filter.action = String(query.action).trim().toUpperCase();
    }
    const dateRange = buildDateRangeFilter(query.from, query.to);
    if (dateRange) filter.createdAt = dateRange;

    const { page, limit, skip } = parsePagination(query, 25, 100);

    const [total, logs] = await Promise.all([
        AuditLog.countDocuments(filter),
        AuditLog.find(filter)
            .populate('collegeId', 'name collegeCode')
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .lean(),
    ]);

    return { logs, page, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
};

/** Get platform-wide AuditLog entries filterable by actorRole, collegeId, actorId, action, date range, and search. */
const getActivityLogs = async (query = {}) => {
    const { actorRole, collegeId, actorId, action, search, from, to } = query;
    const filter = {};

    if (actorRole === 'college_admin' || actorRole === 'admin') {
        filter.actorRole = actorRole;
    }
    if (collegeId && mongoose.Types.ObjectId.isValid(collegeId)) {
        filter.collegeId = new mongoose.Types.ObjectId(collegeId);
    }
    if (actorId && mongoose.Types.ObjectId.isValid(actorId)) {
        filter.adminId = new mongoose.Types.ObjectId(actorId);
    }
    if (action && String(action).trim()) {
        filter.action = String(action).trim().toUpperCase();
    }
    const dateRange = buildDateRangeFilter(from, to);
    if (dateRange) filter.createdAt = dateRange;

    if (search && String(search).trim()) {
        const safe = escapeRegex(String(search).trim());
        filter.$or = [
            { actorName: { $regex: safe, $options: 'i' } },
            { actorEmail: { $regex: safe, $options: 'i' } },
            { actorCollegeCode: { $regex: safe, $options: 'i' } },
            { details: { $regex: safe, $options: 'i' } },
            { action: { $regex: safe, $options: 'i' } },
        ];
    }

    const { page, limit, skip } = parsePagination(query, 25, 100);

    const [total, logs] = await Promise.all([
        AuditLog.countDocuments(filter),
        AuditLog.find(filter)
            .populate('collegeId', 'name collegeCode')
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .lean(),
    ]);

    return { logs, page, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
};

/** Toggle suspension on a college sub-admin account. */
const toggleSubAdminSuspend = async (subAdminId, adminUser, ip) => {
    if (!mongoose.Types.ObjectId.isValid(subAdminId)) {
        throw Object.assign(new Error('Invalid sub-admin ID'), { statusCode: 400 });
    }

    const user = await User.findById(subAdminId);
    if (!user) throw Object.assign(new Error('Sub-admin not found'), { statusCode: 404 });
    if (user.role !== 'college_admin') {
        throw Object.assign(new Error('Target user is not a college sub-admin'), { statusCode: 400 });
    }

    user.isSuspended = !user.isSuspended;
    await user.save();

    const sideEffects = [
        recordAuditLog({
            actor: adminUser,
            actorRole: 'admin',
            collegeId: user.college || null,
            actorCollegeCode: user.collegeLoginId || '',
            action: user.isSuspended ? 'SUSPEND_SUB_ADMIN' : 'UNSUSPEND_SUB_ADMIN',
            targetId: user._id,
            targetModel: 'User',
            details: `${user.isSuspended ? 'Suspended' : 'Reactivated'} sub-admin ${user.email} (${user.collegeLoginId || 'N/A'})`,
            ip,
        }),
    ];

    if (user.isSuspended) {
        sideEffects.push(RefreshToken.updateMany({ userId: user._id, isRevoked: false }, { isRevoked: true }));
    }

    await Promise.all(sideEffects);
    const sanitized = typeof user.toObject === 'function' ? user.toObject() : { ...user };
    delete sanitized.password;
    return sanitized;
};

/**
 * Hard-delete a college sub-admin account while preserving all historical AuditLog records.
 */
const deleteSubAdmin = async (subAdminId, adminUser, ip) => {
    if (!mongoose.Types.ObjectId.isValid(subAdminId)) {
        throw Object.assign(new Error('Invalid sub-admin ID'), { statusCode: 400 });
    }

    const subAdmin = await User.findById(subAdminId).populate('college', 'name collegeCode');
    if (!subAdmin) throw Object.assign(new Error('Sub-admin not found'), { statusCode: 404 });
    if (subAdmin.role !== 'college_admin') {
        throw Object.assign(
            new Error('Only college sub-admin accounts can be deleted via this endpoint.'),
            { statusCode: 400 }
        );
    }

    const snapshot = {
        deletedId: subAdmin._id,
        name: subAdmin.name,
        email: subAdmin.email,
        collegeCode: subAdmin.collegeLoginId || subAdmin.college?.collegeCode || '',
        collegeId: subAdmin.college?._id || subAdmin.college || null,
        collegeName: subAdmin.college?.name || 'Unknown college',
    };

    await Promise.all([
        RefreshToken.updateMany({ userId: subAdmin._id, isRevoked: false }, { isRevoked: true }),
        PasswordReset.deleteMany({ userId: subAdmin._id }),
    ]);

    await subAdmin.deleteOne();

    await recordAuditLog({
        actor: adminUser,
        actorRole: 'admin',
        collegeId: snapshot.collegeId,
        actorCollegeCode: snapshot.collegeCode,
        action: 'DELETE_SUB_ADMIN',
        targetId: snapshot.deletedId,
        targetModel: 'User',
        details: `Deleted sub-admin ${snapshot.email} (${snapshot.collegeCode || 'N/A'}) for ${snapshot.collegeName}. Audit history preserved.`,
        ip,
    });

    return snapshot;
};

/**
 * Issue a fresh college_admin account for a college without an existing sub-admin
 * (e.g. after deleting a compromised sub-admin) and email onboarding instructions.
 */
const issueCollegeSubAdmin = async (collegeId, { email, name }, adminUser, ip) => {
    if (!mongoose.Types.ObjectId.isValid(collegeId)) {
        throw Object.assign(new Error('Invalid college ID'), { statusCode: 400 });
    }

    const college = await College.findById(collegeId);
    if (!college) throw Object.assign(new Error('College not found'), { statusCode: 404 });

    const normalizedEmail = String(email || '').trim().toLowerCase();
    const [existingSubAdmin, existingEmail] = await Promise.all([
        User.findOne({ college: college._id, role: 'college_admin' }).select('_id'),
        User.findOne({ email: normalizedEmail }).select('_id'),
    ]);

    if (existingSubAdmin) {
        throw Object.assign(
            new Error('This college already has a sub-admin account. Delete it first to issue a new one.'),
            { statusCode: 409 }
        );
    }
    if (existingEmail) {
        throw Object.assign(
            new Error('This email is already registered to another account.'),
            { statusCode: 400 }
        );
    }

    if (!college.collegeCode) {
        college.collegeCode = await generateUniqueCollegeCode(College);
        await college.save();
    }

    const subAdmin = await User.create({
        name: name?.trim() || `${college.name} Admin`,
        email: normalizedEmail,
        password: crypto.randomBytes(32).toString('hex'),
        role: 'college_admin',
        college: college._id,
        collegeLoginId: college.collegeCode,
        mustChangePassword: true,
        verificationStatus: 'Verified',
    });

    try {
        const rawToken = crypto.randomBytes(32).toString('hex');
        const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');

        await PasswordReset.deleteMany({ userId: subAdmin._id });
        await PasswordReset.create({
            userId: subAdmin._id,
            tokenHash,
            expiresAt: new Date(Date.now() + 48 * 60 * 60 * 1000),
        });

        const clientUrl = serverConfig.clientUrl || 'http://localhost:5173';
        await sendCollegeAdminWelcomeEmail(
            normalizedEmail,
            college.name,
            college.collegeCode,
            `${clientUrl}/reset-password?token=${rawToken}`,
            `${clientUrl}/college-admin/login`
        );
    } catch (err) {
        logger.error('[AdminService] Failed to send sub-admin welcome email', {
            collegeId: college?._id ? String(college._id) : undefined,
            subAdminId: subAdmin?._id ? String(subAdmin._id) : undefined,
            error: err.message,
        });
    }

    await recordAuditLog({
        actor: adminUser,
        actorRole: 'admin',
        collegeId: college._id,
        actorCollegeCode: college.collegeCode,
        action: 'ISSUE_SUB_ADMIN',
        targetId: subAdmin._id,
        targetModel: 'User',
        details: `Issued new sub-admin ${normalizedEmail} (${college.collegeCode}) for ${college.name}`,
        ip,
    });

    const sanitized = typeof subAdmin.toObject === 'function' ? subAdmin.toObject() : { ...subAdmin };
    delete sanitized.password;
    return { user: sanitized, collegeCode: college.collegeCode };
};

module.exports = {
    getAllUsers, getVerificationQueue, getUserIdProof, verifyAlumni,
    toggleSuspend, getAnalytics, getAnalyticsCharts, getReportedJobs, getReportedEvents,
    getReportedForums, getReportedUsers, getUserGrowth,
    resolveReport,
    getSubAdmins, getSubAdminActivity, getActivityLogs,
    toggleSubAdminSuspend, deleteSubAdmin, issueCollegeSubAdmin,
};
