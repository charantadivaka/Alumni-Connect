'use strict';

/**
 * Forum Service
 * ─────────────
 * Business logic for forum threads, replies, and spam prevention.
 */

const Forum = require('../../models/Forum');
const User = require('../../models/User');
const Bookmark = require('../../models/Bookmark');
const { checkAndAwardBadges } = require('../../utils/badgeService');
const { escapeRegex } = require('../../shared/utils/escapeRegex');
const { parsePagination } = require('../../shared/utils/pagination');
const { resolveActorContext, assertCollegeAccess, assertNotBlocked } = require('../../shared/utils/tenantGuard');
const { getRedisClient } = require('../../config/redis');

const SPAM_KEY_PREFIX = 'forum:spam:';
const SPAM_WINDOW_SEC = 30;
const SPAM_BAN_SEC = 30 * 60;
const SPAM_THRESHOLD = 5;

// In-memory spam prevention fallback (used when Redis is disabled/unavailable)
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
 * Basic spam check backed by Redis TTL when available (graceful in-memory fallback).
 * Throws if the user posts the exact same content repeatedly.
 */
const checkSpam = async (userId, content) => {
    const now = Date.now();
    const rc = getRedisClient();

    if (rc && !rc.isDummy && typeof rc.get === 'function' && typeof rc.setex === 'function') {
        const key = `${SPAM_KEY_PREFIX}${userId}`;
        try {
            const raw = await rc.get(key);
            let record = raw ? JSON.parse(raw) : null;

            if (record && record.banUntil && record.banUntil > now) {
                const remainingMinutes = Math.ceil((record.banUntil - now) / 60000);
                throw Object.assign(
                    new Error(`Spam detected. You are banned from the forum for ${remainingMinutes} more minute(s).`),
                    { statusCode: 403 }
                );
            }

            if (!record || record.message !== content) {
                record = { message: content, count: 1, banUntil: null };
                await rc.setex(key, SPAM_WINDOW_SEC, JSON.stringify(record));
                return;
            }

            record.count = (record.count || 1) + 1;
            if (record.count >= SPAM_THRESHOLD) {
                record.banUntil = now + SPAM_BAN_SEC * 1000;
                await rc.setex(key, SPAM_BAN_SEC, JSON.stringify(record));
                throw Object.assign(
                    new Error('Spam detected. You have been banned from the forum for 30 minutes.'),
                    { statusCode: 403 }
                );
            }

            await rc.setex(key, SPAM_WINDOW_SEC, JSON.stringify(record));
            return;
        } catch (err) {
            if (err?.statusCode === 403) throw err;
            // Fall through to local in-memory tracker if Redis errors transiently
        }
    }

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
        record.timestamps = record.timestamps.filter(t => now - t < SPAM_WINDOW_SEC * 1000);
        record.timestamps.push(now);

        if (record.timestamps.length >= SPAM_THRESHOLD) {
            record.banUntil = now + SPAM_BAN_SEC * 1000;
            userSpamMap.set(userId, record);
            throw Object.assign(
                new Error('Spam detected. You have been banned from the forum for 30 minutes.'),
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

/** Create a new thread (validates required non-empty fields before spam check). */
const createThread = async (data, user) => {
    const { title, content, category } = data || {};
    if (!title || !String(title).trim() || !content || !String(content).trim()) {
        throw Object.assign(new Error('Title and content are required'), { statusCode: 400 });
    }
    await checkSpam(user._id.toString(), String(content).trim());

    const thread = await Forum.create({
        title: String(title).trim(),
        content: String(content).trim(),
        ...(category !== undefined && { category }),
        author:  user._id,
        college: user.college || null,
    });

    checkAndAwardBadges(user._id.toString(), 'thread_created').catch(() => {});
    return thread;
};

/** Add a reply to a thread (validates payload & tenant access before spam check). */
const addReply = async (threadId, content, user) => {
    if (!content || !String(content).trim()) {
        throw Object.assign(new Error('Reply content is required'), { statusCode: 400 });
    }
    const cleanContent = String(content).trim();

    const actor = await resolveActorContext(user);
    const thread = await Forum.findById(threadId);
    if (!thread) throw Object.assign(new Error('Thread not found'), { statusCode: 404 });

    assertCollegeAccess(actor, thread.college, 'Cannot reply to threads from another college');
    if (thread.author && actor?.role !== 'admin') {
        const author = await User.findById(thread.author).select('blockedUsers').lean();
        if (author) assertNotBlocked(actor, author, 'Cannot reply to a thread by a blocked user');
    }

    await checkSpam(actor._id.toString(), cleanContent);

    thread.replies.push({ author: actor._id, content: cleanContent });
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

/** Atomically upvote or un-upvote a thread. */
const upvoteThread = async (threadId, userOrId) => {
    const actor = await resolveActorContext(userOrId);
    const userId = actor?._id || userOrId;

    const thread = await Forum.findById(threadId).select('college').lean();
    if (!thread) throw Object.assign(new Error('Thread not found'), { statusCode: 404 });

    assertCollegeAccess(actor, thread.college, 'Cannot upvote threads from another college');

    const pulled = await Forum.findOneAndUpdate(
        { _id: threadId, upvotes: userId },
        { $pull: { upvotes: userId }, $inc: { upvoteCount: -1 } },
        { new: true }
    );
    if (pulled) return pulled.upvotes.length;

    const added = await Forum.findOneAndUpdate(
        { _id: threadId, upvotes: { $ne: userId } },
        { $addToSet: { upvotes: userId }, $inc: { upvoteCount: 1 } },
        { new: true }
    );
    if (added) return added.upvotes.length;

    const current = await Forum.findById(threadId).select('upvotes').lean();
    return current?.upvotes?.length || 0;
};

/** Delete a thread (owner or admin). */
const deleteThread = async (threadId, user) => {
    const thread = await Forum.findById(threadId);
    if (!thread) throw Object.assign(new Error('Thread not found'), { statusCode: 404 });

    if (thread.author.toString() !== user._id.toString() && user.role !== 'admin') {
        throw Object.assign(new Error('Not authorized'), { statusCode: 403 });
    }

    await thread.deleteOne();
    await Bookmark.deleteMany({ refId: threadId, refModel: 'Forum' });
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

    const thread = await Forum.findById(threadId).select('college').lean();
    if (!thread) throw Object.assign(new Error('Thread not found'), { statusCode: 404 });

    assertCollegeAccess(actor, thread.college, 'Cannot follow threads from another college');

    const pulled = await Forum.findOneAndUpdate(
        { _id: threadId, followers: userId },
        { $pull: { followers: userId } },
        { new: true }
    );
    if (pulled) return { isFollowing: false, count: pulled.followers.length };

    const added = await Forum.findOneAndUpdate(
        { _id: threadId },
        { $addToSet: { followers: userId } },
        { new: true }
    );
    return { isFollowing: true, count: added.followers.length };
};

const reportContent = async (threadId, replyId, userOrId, reason = 'Reported by community member') => {
    const actor = await resolveActorContext(userOrId);
    const userId = actor?._id || userOrId;

    const thread = await Forum.findById(threadId).select('college replies._id').lean();
    if (!thread) throw Object.assign(new Error('Thread not found'), { statusCode: 404 });

    assertCollegeAccess(actor, thread.college, 'Cannot report threads from another college');

    if (replyId) {
        const replyExists = (thread.replies || []).some(r => r._id.toString() === replyId.toString());
        if (!replyExists) throw Object.assign(new Error('Reply not found'), { statusCode: 404 });
        await Forum.findOneAndUpdate(
            { _id: threadId, 'replies._id': replyId },
            { $addToSet: { 'replies.$.reports': userId } },
            { new: true }
        );
        return;
    }

    const updated = await Forum.findOneAndUpdate(
        { _id: threadId, 'reports.reportedBy': { $ne: userId } },
        { $push: { reports: { reportedBy: userId, reason: reason || 'Reported by community member' } } },
        { new: true }
    );
    if (!updated) {
        throw Object.assign(new Error('You have already reported this thread'), { statusCode: 400 });
    }
};

module.exports = { 
    getThreads, getThreadById, createThread, addReply, upvoteThread, deleteThread,
    editThread, editReply, deleteReply, acceptReply, toggleFollow, reportContent
};
