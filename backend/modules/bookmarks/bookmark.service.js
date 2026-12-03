'use strict';

/**
 * Bookmark Service
 * ────────────────
 * Business logic for generic bookmarks (jobs, stories, etc.).
 */

const Bookmark = require('../../models/Bookmark');
const mongoose = require('mongoose');

/**
 * Toggle a bookmark for a given reference ID and model.
 * Returns { bookmarked: boolean }.
 */
const toggleBookmark = async (refId, refModel, userId) => {
    const existing = await Bookmark.findOne({ user: userId, refId, refModel });

    if (existing) {
        await existing.deleteOne();
        return { bookmarked: false };
    }

    try {
        await Bookmark.create({ user: userId, refId, refModel });
        return { bookmarked: true };
    } catch (err) {
        if (err.code === 11000) return { bookmarked: true }; // already exists
        throw err;
    }
};

/**
 * Get all bookmarks for a user, optionally filtered by model.
 * Batches population per refModel ($in) to avoid N+1 database round-trips.
 */
const getBookmarks = async (userId, modelType) => {
    const filter = { user: userId };
    if (modelType) filter.refModel = modelType;

    const bookmarks = await Bookmark.find(filter).sort({ createdAt: -1 }).lean();
    if (bookmarks.length === 0) return bookmarks;

    const idsByModel = new Map();
    for (const bm of bookmarks) {
        if (!idsByModel.has(bm.refModel)) idsByModel.set(bm.refModel, []);
        idsByModel.get(bm.refModel).push(bm.refId);
    }

    const detailMaps = new Map();
    await Promise.all(
        [...idsByModel.entries()].map(async ([modelName, ids]) => {
            try {
                const Model = mongoose.model(modelName);
                const query = Model.find({ _id: { $in: ids } });
                if (modelName === 'User') query.select('-password -idProof -reports -blockedUsers');
                const docs = await query.lean();
                const map = new Map(docs.map(d => [d._id.toString(), d]));
                detailMaps.set(modelName, map);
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
