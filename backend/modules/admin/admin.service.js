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
const AuditLog      = require('../../models/AuditLog');
const { invalidatePattern } = require('../../config/redis');
const { escapeRegex }       = require('../../shared/utils/escapeRegex');

const ANALYTICS_CACHE_PATTERN = '__express__:*:/api/admin/analytics*';
const MATCH_CACHE_PATTERN     = '__express__:*:/api/match*';

/** Get all users with advanced filters and sorting. */
const getAllUsers = async ({ role, search, accountStatus, verificationStatus, college, department, sort }) => {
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

    return User.find(filter)
        .select('-password')
        .populate('college', 'name')
        .sort(sortConfig);
};

/** Get alumni pending verification. */
const getVerificationQueue = async () => {
    return User.find({ role: 'alumni', verificationStatus: 'Pending' })
        .select('name email department company designation graduationYear idProof college collegeRollNumber createdAt')
        .populate('college', 'name')
        .sort({ createdAt: 1 });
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
        { verificationStatus: status },
        { new: true }
    ).select('-password');

    if (!user) throw Object.assign(new Error('User not found'), { statusCode: 404 });

    await Promise.all([
        invalidatePattern(ANALYTICS_CACHE_PATTERN),
        invalidatePattern(MATCH_CACHE_PATTERN),
        AuditLog.create({
            adminId:     adminUser._id,
            action:      status === 'Verified' ? 'VERIFY_ALUMNI' : 'REJECT_ALUMNI',
            targetId:    user._id,
            targetModel: 'User',
            details:     `Alumni verification status set to ${status}`,
            ip,
        }),
    ]);

    if (user.role !== 'admin') {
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

    await Promise.all([
        invalidatePattern(ANALYTICS_CACHE_PATTERN),
        invalidatePattern(MATCH_CACHE_PATTERN),
        AuditLog.create({
            adminId:     adminUser._id,
            action:      user.isSuspended ? 'SUSPEND_USER' : 'UNSUSPEND_USER',
            targetId:    user._id,
            targetModel: 'User',
            details:     user.isSuspended ? 'Suspended user account' : 'Reactivated user account',
            ip,
        }),
    ]);

    return user;
};

const getAnalytics = async () => {
    const MockInterview = require('../../models/MockInterview');
    const College = require('../../models/College');
    const Connection = require('../../models/Connection');
    const Referral = require('../../models/Referral');
    
    const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const in7Days = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    
    const startOfMonth = new Date();
    startOfMonth.setDate(1);
    startOfMonth.setHours(0, 0, 0, 0);

    const [
        totalUsers, totalStudents, totalAlumni, totalJobs,
        totalMentorships, totalMockInterviews, totalJobApplications,
        totalStories, totalEvents, totalForums,
        pendingVerifications, recentRegistrations,
        totalColleges, reportedPosts, reportedUsers, jobsApproachingDeadline,
        expiringColleges,
        mentorshipsCompleted, connectionsCreated, activeMentorships,
        mockInterviewsCompleted, jobsPostedThisMonth, referralsCompleted
    ] = await Promise.all([
        User.countDocuments(),
        User.countDocuments({ role: 'student' }),
        User.countDocuments({ role: 'alumni' }),
        Job.countDocuments({ status: 'Active' }),
        Mentorship.countDocuments(),
        MockInterview.countDocuments(),
        JobApplication.countDocuments(),
        Story.countDocuments({ isPublished: true }),
        Event.countDocuments({ isActive: true }),
        Forum.countDocuments(),
        User.countDocuments({ role: 'alumni', verificationStatus: 'Pending' }),
        User.countDocuments({ createdAt: { $gte: weekAgo } }),
        College.countDocuments(),
        Forum.countDocuments({ 'reports.0': { $exists: true } }),
        User.countDocuments({ 'reports.0': { $exists: true } }),
        Job.countDocuments({ status: 'Active', deadline: { $gte: new Date(), $lte: in7Days } }),
        College.countDocuments({
            $or: [
                { subscriptionStatus: { $in: ['Expired', 'Payment Pending'] } },
                { subscriptionExpiry: { $gte: new Date(), $lte: new Date(Date.now() + 15 * 24 * 60 * 60 * 1000) } }
            ]
        }),
        Mentorship.countDocuments({ status: 'Completed' }),
        Connection.countDocuments({ status: 'Accepted' }),
        Mentorship.countDocuments({ status: 'Accepted' }),
        MockInterview.countDocuments({ status: 'Completed' }),
        Job.countDocuments({ createdAt: { $gte: startOfMonth } }),
        Referral.countDocuments({ status: 'Submitted' })
    ]);
    
    const averageApplicationsPerJob = totalJobs > 0 ? (totalJobApplications / totalJobs).toFixed(1) : 0;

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

/** Get jobs with at least one report. */
const getReportedJobs = async () => {
    return Job.find({ 'reports.0': { $exists: true } })
        .populate('postedBy', 'name email profilePicture')
        .populate('reports.reportedBy', 'name email')
        .sort({ createdAt: -1 });
};

/** Get events with at least one report. */
const getReportedEvents = async () => {
    return Event.find({ 'reports.0': { $exists: true } })
        .populate('createdBy', 'name email profilePicture')
        .populate('reports.reportedBy', 'name email')
        .sort({ date: -1 });
};

/** Get forum threads with at least one report. */
const getReportedForums = async () => {
    return Forum.find({ 'reports.0': { $exists: true } })
        .populate('author', 'name email profilePicture')
        .populate('reports.reportedBy', 'name email')
        .sort({ createdAt: -1 });
};

/** Get users with at least one report. */
const getReportedUsers = async () => {
    return User.find({ 'reports.0': { $exists: true } })
        .select('name email role company department profilePicture isSuspended reports createdAt')
        .populate('reports.reportedBy', 'name email')
        .sort({ createdAt: -1 });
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
    story: { model: Story, getAuthor: target => target.author,    name: 'Story' },
    user:  { model: User,  getAuthor: target => target._id,       name: 'User' },
};

/** Resolve a report by taking an action */
const resolveReport = async (type, targetId, reportId, action, adminUser, ip) => {
    const entry = REPORT_MODEL_MAP[type?.toLowerCase()];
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
        await target.deleteOne();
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
        report.status = 'Resolved';
        await target.save();
        if (author && author.role !== 'admin') {
            author.isSuspended = true;
            await author.save();
        }
    } else if (action === 'reviewing') {
        report.status = 'Under Review';
        await target.save();
    } else {
        throw Object.assign(new Error('Invalid action'), { statusCode: 400 });
    }

    await AuditLog.create({
        adminId: adminUser._id,
        action: `RESOLVE_REPORT_${action.toUpperCase()}`,
        targetId,
        targetModel: modelName,
        details: `Report ${reportId} resolved with action: ${action}`,
        ip,
    });

    return target;
};

module.exports = {
    getAllUsers, getVerificationQueue, verifyAlumni,
    toggleSuspend, getAnalytics, getAnalyticsCharts, getReportedJobs, getReportedEvents,
    getReportedForums, getReportedUsers, getUserGrowth,
    resolveReport
};
