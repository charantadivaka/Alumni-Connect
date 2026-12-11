'use strict';

/**
 * Forum Service
 * ─────────────
 * Business logic for forum threads, replies, and spam prevention.
 */

const Forum = require('../../models/Forum');
const User = require('../../models/User');
const { checkAndAwardBadges } = require('../../utils/badgeService');
const { escapeRegex } = require('../../shared/utils/escapeRegex');
const { parsePagination } = require('../../shared/utils/pagination');
const { resolveActorContext, assertCollegeAccess, assertNotBlocked } = require('../../shared/utils/tenantGuard');

// In-memory spam prevention map
const userSpamMap = new Map();

// Cleanup stale spam records every 15 minutes to prevent memory leaks (unref so it won't block shutdown)
const spamCleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, val] of userSpamMap.entries()) {
        const maxTs = Math.max(0, ...(val.timestamps || []));
        if (now - maxTs > 60 * 60 * 1000) { // Purge after 1 hour of inactivity
            userSpamMap.delete(key);
        }
    }
}, 15 * 60 * 1000);
if (spamCleanupTimer.unref) spamCleanupTimer.unref();

/** Build filter scoped to user's college (admins see all). */
const buildThreadFilter = (user, query) => {
    const filter = {};
    if (query.category) filter.category = query.category;

    if (query.search) {
        const regex = new RegExp(escapeRegex(query.search), 'i');
        filter.$or = [
            { title: regex },
            { content: regex }
        ];
    }

    if (user && user.role !== 'admin' && user.college) {
        if (filter.$or) {
            filter.$and = [
                { $or: filter.$or },
                { $or: [{ college: user.college }, { college: { $exists: false } }, { college: null }] }
            ];
            delete filter.$or;
        } else {
            filter.$or = [
                { college: user.college },
                { college: { $exists: false } },
                { college: null },
            ];
        }
    }
    return filter;
};

/**
 * Basic spam check.
 * Throws if the user posts the exact same content repeatedly.
 */
const checkSpam = (userId, content) => {
    const now = Date.now();
    let record = userSpamMap.get(userId);

    if (record && record.banUntil && record.banUntil > now) {
        const remainingMinutes = Math.ceil((record.banUntil - now) / 60000);
        throw Object.assign(
            new Error(`Spam detected. You are banned from the forum for ${remainingMinutes} more minute(s).`),
            { statusCode: 403 }
        );
    }

    if (!record || record.message !== content) {
        record = { message: content, timestamps: [now], banUntil: null };
    } else {
        record.timestamps = record.timestamps.filter(t => now - t < 30000);
        record.timestamps.push(now);

        if (record.timestamps.length >= 5) {
            record.banUntil = now + 30 * 60 * 1000;
            userSpamMap.set(userId, record);
            throw Object.assign(
                new Error(`Spam detected. You have been banned from the forum for 30 minutes.`),
                { statusCode: 403 }
            );
        }
    }
    userSpamMap.set(userId, record);
};

/** Get paginated threads. */
const getThreads = async (user, query) => {
    const filter = buildThreadFilter(user, query);
    const { limit, skip } = parsePagination(query, 50, 100);

    let sortObj = { isPinned: -1, createdAt: -1 };
    if (query.sort === 'upvoted') {
        sortObj = { isPinned: -1, upvoteCount: -1, createdAt: -1 };
    } else if (query.sort === 'discussed') {
        sortObj = { isPinned: -1, replyCount: -1, createdAt: -1 };
    } else if (query.sort === 'unanswered') {
        filter.replyCount = { $eq: 0 };
    }

    const [total, threads] = await Promise.all([
        Forum.countDocuments(filter),
        Forum.find(filter)
            .select('-reports -replies.reports')
            .populate('author', 'name profilePicture role company')
            .sort(sortObj)
            .skip(skip)
            .limit(limit),
    ]);

    return { threads, total };
};

/** Get thread by ID (college-scoped, omits confidential reports). */
const getThreadById = async (id, user = null) => {
    const actor = await resolveActorContext(user);
    const thread = await Forum.findById(id)
        .select('-reports -replies.reports')
        .populate('author', 'name profilePicture role company')
        .populate('replies.author', 'name profilePicture role');
    if (!thread) throw Object.assign(new Error('Thread not found'), { statusCode: 404 });
    if (actor) assertCollegeAccess(actor, thread.college, 'Cannot view forum thread from another college');
    return thread;
};

/** Create a new thread. */
const createThread = async (data, user) => {
    checkSpam(user._id.toString(), data.content);

    const { title, content, category } = data;
    const thread = await Forum.create({
        title,
        content,
        ...(category !== undefined && { category }),
        author:  user._id,
        college: user.college || null,
    });

    checkAndAwardBadges(user._id.toString(), 'thread_created').catch(() => {});
    return thread;
};

/** Add a reply to a thread. */
const addReply = async (threadId, content, user) => {
    const actor = await resolveActorContext(user);
    const thread = await Forum.findById(threadId);
    if (!thread) throw Object.assign(new Error('Thread not found'), { statusCode: 404 });

    assertCollegeAccess(actor, thread.college, 'Cannot reply to threads from another college');
    if (thread.author && actor?.role !== 'admin') {
        const author = await User.findById(thread.author).select('blockedUsers').lean();
        if (author) assertNotBlocked(actor, author, 'Cannot reply to a thread by a blocked user');
    }

    checkSpam(actor._id.toString(), content);

    thread.replies.push({ author: actor._id, content });
    thread.replyCount = thread.replies.length;
    await thread.save();
    
    // Populate the newly added reply author
    await thread.populate('replies.author', 'name profilePicture role');
    
    const reply = thread.replies[thread.replies.length - 1];
    if (reply && typeof reply.toObject === 'function') {
        const obj = reply.toObject();
        delete obj.reports;
        return obj;
    }
    return reply;
};

/** Upvote or un-upvote a thread. */
const upvoteThread = async (threadId, userOrId) => {
    const actor = await resolveActorContext(userOrId);
    const userId = actor?._id || userOrId;

    const thread = await Forum.findById(threadId);
    if (!thread) throw Object.assign(new Error('Thread not found'), { statusCode: 404 });

    assertCollegeAccess(actor, thread.college, 'Cannot upvote threads from another college');

    const idx = thread.upvotes.findIndex(id => id.toString() === userId.toString());
    if (idx === -1) {
        thread.upvotes.push(userId);
    } else {
        thread.upvotes.splice(idx, 1);
    }
    thread.upvoteCount = thread.upvotes.length;
    await thread.save();
    return thread.upvotes.length;
};

/** Delete a thread (owner or admin). */
const deleteThread = async (threadId, user) => {
    const thread = await Forum.findById(threadId);
    if (!thread) throw Object.assign(new Error('Thread not found'), { statusCode: 404 });

    if (thread.author.toString() !== user._id.toString() && user.role !== 'admin') {
        throw Object.assign(new Error('Not authorized'), { statusCode: 403 });
    }

    await thread.deleteOne();
};

const editThread = async (threadId, data, user) => {
    const thread = await Forum.findById(threadId);
    if (!thread) throw Object.assign(new Error('Thread not found'), { statusCode: 404 });
    if (thread.author.toString() !== user._id.toString() && user.role !== 'admin') {
        throw Object.assign(new Error('Not authorized'), { statusCode: 403 });
    }
    if (data.title) thread.title = data.title;
    if (data.content) thread.content = data.content;
    if (data.category) thread.category = data.category;
    await thread.save();
    return thread;
};

const editReply = async (threadId, replyId, content, user) => {
    const thread = await Forum.findById(threadId);
    if (!thread) throw Object.assign(new Error('Thread not found'), { statusCode: 404 });
    
    const reply = thread.replies.id(replyId);
    if (!reply) throw Object.assign(new Error('Reply not found'), { statusCode: 404 });
    if (reply.author.toString() !== user._id.toString() && user.role !== 'admin') {
        throw Object.assign(new Error('Not authorized'), { statusCode: 403 });
    }
    
    reply.content = content;
    await thread.save();
    await thread.populate('replies.author', 'name profilePicture role');
    return thread.replies.id(replyId);
};

const deleteReply = async (threadId, replyId, user) => {
    const thread = await Forum.findById(threadId);
    if (!thread) throw Object.assign(new Error('Thread not found'), { statusCode: 404 });
    
    const reply = thread.replies.id(replyId);
    if (!reply) throw Object.assign(new Error('Reply not found'), { statusCode: 404 });
    if (reply.author.toString() !== user._id.toString() && thread.author.toString() !== user._id.toString() && user.role !== 'admin') {
        throw Object.assign(new Error('Not authorized'), { statusCode: 403 });
    }
    
    reply.deleteOne();
    thread.replyCount = thread.replies.length;
    await thread.save();
};

const acceptReply = async (threadId, replyId, user) => {
    const thread = await Forum.findById(threadId);
    if (!thread) throw Object.assign(new Error('Thread not found'), { statusCode: 404 });
    if (thread.author.toString() !== user._id.toString()) {
        throw Object.assign(new Error('Only the author can accept an answer'), { statusCode: 403 });
    }
    
    const reply = thread.replies.id(replyId);
    if (!reply) throw Object.assign(new Error('Reply not found'), { statusCode: 404 });
    
    // Toggle accept status
    const newStatus = !reply.isAccepted;
    
    // Un-accept all others
    if (newStatus) {
        thread.replies.forEach(r => r.isAccepted = false);
    }
    
    reply.isAccepted = newStatus;
    await thread.save();
    return newStatus;
};

const toggleFollow = async (threadId, userOrId) => {
    const actor = await resolveActorContext(userOrId);
    const userId = actor?._id || userOrId;

    const thread = await Forum.findById(threadId);
    if (!thread) throw Object.assign(new Error('Thread not found'), { statusCode: 404 });

    assertCollegeAccess(actor, thread.college, 'Cannot follow threads from another college');
    
    const idx = thread.followers.findIndex(id => id.toString() === userId.toString());
    let isFollowing = false;
    if (idx === -1) {
        thread.followers.push(userId);
        isFollowing = true;
    } else {
        thread.followers.splice(idx, 1);
    }
    await thread.save();
    return { isFollowing, count: thread.followers.length };
};

const reportContent = async (threadId, replyId, userOrId, reason = 'Reported by community member') => {
    const actor = await resolveActorContext(userOrId);
    const userId = actor?._id || userOrId;

    const thread = await Forum.findById(threadId);
    if (!thread) throw Object.assign(new Error('Thread not found'), { statusCode: 404 });

    assertCollegeAccess(actor, thread.college, 'Cannot report threads from another college');
    
    if (replyId) {
        const reply = thread.replies.id(replyId);
        if (!reply) throw Object.assign(new Error('Reply not found'), { statusCode: 404 });
        if (!reply.reports.some(r => r.toString() === userId.toString())) reply.reports.push(userId);
    } else {
        const alreadyReported = thread.reports.some(
            r => (r.reportedBy ? r.reportedBy.toString() : r.toString()) === userId.toString()
        );
        if (alreadyReported) {
            throw Object.assign(new Error('You have already reported this thread'), { statusCode: 400 });
        }
        thread.reports.push({ reportedBy: userId, reason: reason || 'Reported by community member' });
    }
    await thread.save();
};

module.exports = { 
    getThreads, getThreadById, createThread, addReply, upvoteThread, deleteThread,
    editThread, editReply, deleteReply, acceptReply, toggleFollow, reportContent
};
