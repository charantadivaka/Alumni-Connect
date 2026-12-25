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
        if (normalizedType === 'user' && target.role === 'admin') {
            throw Object.assign(new Error('Cannot remove admin user'), { statusCode: 400 });
        }
        await target.deleteOne();
        if (normalizedType === 'job') {
            await Promise.all([
                JobApplication.deleteMany({ job: target._id }),
                Bookmark.deleteMany({ targetId: target._id, targetModel: 'Job' }),
            ]);
            const { removeFromElasticsearch } = require('../../shared/services/searchSync');
            removeFromElasticsearch('jobs', target._id).catch(() => {});
        } else if (normalizedType === 'event' || normalizedType === 'forum') {
            const bmModel = normalizedType === 'event' ? 'Event' : 'Forum';
            await Bookmark.deleteMany({ targetId: target._id, targetModel: bmModel });
        } else if (normalizedType === 'user') {
            await RefreshToken.updateMany({ userId: target._id, isRevoked: false }, { isRevoked: true });
            const { removeFromElasticsearch } = require('../../shared/services/searchSync');
            removeFromElasticsearch('users', target._id).catch(() => {});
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

module.exports = {
    getAllUsers, getVerificationQueue, getUserIdProof, verifyAlumni,
    toggleSuspend, getAnalytics, getAnalyticsCharts, getReportedJobs, getReportedEvents,
    getReportedForums, getReportedUsers, getUserGrowth,
    resolveReport
};
