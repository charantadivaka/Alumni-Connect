'use strict';

/**
 * Story Service
 * ─────────────
 * Business logic for success stories.
 */

const Story = require('../../models/Story');
const User = require('../../models/User');
const { checkAndAwardBadges } = require('../../utils/badgeService');
const { escapeRegex } = require('../../shared/utils/escapeRegex');
const { parsePagination } = require('../../shared/utils/pagination');
const { resolveActorContext, assertCollegeAccess, assertNotBlocked } = require('../../shared/utils/tenantGuard');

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

/** Like or unlike a published story (college-scoped & block-checked). */
const likeStory = async (storyId, userOrId) => {
    const actor = await resolveActorContext(userOrId);
    const userId = actor?._id || userOrId;

    const story = await Story.findById(storyId);
    if (!story || story.isPublished === false) throw Object.assign(new Error('Story not found'), { statusCode: 404 });

    assertCollegeAccess(actor, story.college, 'Cannot interact with stories from another college');
    if (story.author && actor?.role !== 'admin') {
        const author = await User.findById(story.author).select('blockedUsers').lean();
        if (author) assertNotBlocked(actor, author, 'Cannot interact with stories by a blocked user');
    }

    const idx = story.likes.findIndex(id => id.toString() === userId.toString());
    if (idx === -1) {
        story.likes.push(userId);
    } else {
        story.likes.splice(idx, 1);
    }
    
    story.likeCount = story.likes.length;
    await story.save();
    return { likes: story.likes.length, liked: idx === -1 };
};

/** Delete a story (owner or admin). */
const deleteStory = async (storyId, user) => {
    const story = await Story.findById(storyId);
    if (!story) throw Object.assign(new Error('Story not found'), { statusCode: 404 });

    if (story.author.toString() !== user._id.toString() && user.role !== 'admin') {
        throw Object.assign(new Error('Not authorized'), { statusCode: 403 });
    }

    await story.deleteOne();
};

module.exports = { getStories, getMyStories, createStory, likeStory, deleteStory };
