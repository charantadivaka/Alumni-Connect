'use strict';

/**
 * Story Service
 * ─────────────
 * Business logic for success stories.
 */

const Story = require('../../models/Story');
const User = require('../../models/User');
const Bookmark = require('../../models/Bookmark');
const { checkAndAwardBadges } = require('../../utils/badgeService');
const { escapeRegex } = require('../../shared/utils/escapeRegex');
const { parsePagination } = require('../../shared/utils/pagination');
const { resolveActorContext, assertCollegeAccess, assertNotBlocked } = require('../../shared/utils/tenantGuard');
const { IMAGE_MIMES, validateOptionalAsset } = require('../../shared/utils/fileValidation');

const MAX_COVER_BYTES = Math.floor(3.5 * 1024 * 1024);

/** Get all published stories (filtered by college if user is student/alumni). */
const getStories = async (user, query) => {
    const filter = { isPublished: true };

    if (user && user.role !== 'admin' && user.college) {
        filter.$or = [
            { college: user.college },
            { college: { $exists: false } },
            { college: null },
        ];
    }

    if (query.category) {
        filter.category = query.category;
    }

    if (query.search) {
        const regex = new RegExp(escapeRegex(query.search), 'i');
        const searchFilter = { $or: [{ title: regex }, { content: regex }, { tags: regex }] };
        if (filter.$or) {
            filter.$and = [ searchFilter, { $or: filter.$or } ];
            delete filter.$or;
        } else {
            Object.assign(filter, searchFilter);
        }
    }

    const { limit, skip } = parsePagination(query, 20, 100);

    let sortObj = { createdAt: -1 };
    if (query.sort === 'trending') {
        sortObj = { likeCount: -1, createdAt: -1 };
    }

    const [total, stories] = await Promise.all([
        Story.countDocuments(filter),
        Story.find(filter)
            .populate('author', 'name profilePicture company designation graduationYear department role')
            .sort(sortObj)
            .skip(skip)
            .limit(limit),
    ]);

    return { stories, total };
};

/** Get stories created by the requester. */
const getMyStories = async (userId) => {
    return Story.find({ author: userId }).sort({ createdAt: -1 });
};

/** Create a new story. */
const createStory = async (data, user) => {
    const { title, content, company, role, coverImage, tags, category } = data;
    if (coverImage) {
        validateOptionalAsset(coverImage, { allowedMimes: IMAGE_MIMES, maxBytes: MAX_COVER_BYTES, label: 'Cover image' });
    }
    const story = await Story.create({
        title,
        content,
        ...(company !== undefined && { company }),
        ...(role !== undefined && { role }),
        ...(coverImage !== undefined && { coverImage }),
        ...(tags !== undefined && { tags }),
        ...(category !== undefined && { category }),
        author:  user._id,
        college: user.college || null,
    });

    checkAndAwardBadges(user._id.toString(), 'story_created').catch(() => {});
    return story;
};

/** Atomically like or unlike a published story (college-scoped & block-checked). */
const likeStory = async (storyId, userOrId) => {
    const actor = await resolveActorContext(userOrId);
    const userId = actor?._id || userOrId;

    const story = await Story.findById(storyId).select('college author isPublished').lean();
    if (!story || story.isPublished === false) throw Object.assign(new Error('Story not found'), { statusCode: 404 });

    assertCollegeAccess(actor, story.college, 'Cannot interact with stories from another college');
    if (story.author && actor?.role !== 'admin') {
        const author = await User.findById(story.author).select('blockedUsers').lean();
        if (author) assertNotBlocked(actor, author, 'Cannot interact with stories by a blocked user');
    }

    const unliked = await Story.findOneAndUpdate(
        { _id: storyId, likes: userId },
        { $pull: { likes: userId }, $inc: { likeCount: -1 } },
        { new: true }
    );
    if (unliked) return { likes: unliked.likes.length, liked: false };

    const liked = await Story.findOneAndUpdate(
        { _id: storyId, likes: { $ne: userId } },
        { $addToSet: { likes: userId }, $inc: { likeCount: 1 } },
        { new: true }
    );
    if (liked) return { likes: liked.likes.length, liked: true };

    const current = await Story.findById(storyId).select('likes').lean();
    return { likes: current?.likes?.length || 0, liked: true };
};

/** Delete a story (owner or admin). */
const deleteStory = async (storyId, user) => {
    const story = await Story.findById(storyId);
    if (!story) throw Object.assign(new Error('Story not found'), { statusCode: 404 });

    if (story.author.toString() !== user._id.toString() && user.role !== 'admin') {
        throw Object.assign(new Error('Not authorized'), { statusCode: 403 });
    }

    await story.deleteOne();
    await Bookmark.deleteMany({ refId: storyId, refModel: 'Story' });
};

module.exports = { getStories, getMyStories, createStory, likeStory, deleteStory };
