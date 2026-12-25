'use strict';

/**
 * Event Service
 * ──────────────
 * Business logic for event creation, RSVP, deletion, and reporting.
 */

const Event = require('../../models/Event');
const User = require('../../models/User');
const Bookmark = require('../../models/Bookmark');
const { checkAndAwardBadges } = require('../../utils/badgeService');
const { escapeRegex } = require('../../shared/utils/escapeRegex');
const { parsePagination } = require('../../shared/utils/pagination');
const { resolveActorContext, assertCollegeAccess, assertNotBlocked } = require('../../shared/utils/tenantGuard');
const { IMAGE_MIMES, validateOptionalAsset } = require('../../shared/utils/fileValidation');

const MAX_BANNER_BYTES = Math.floor(3.5 * 1024 * 1024);
const STUDENT_ALLOWED_CATEGORIES = ['Hackathon', 'Coding Contest', 'Workshop', 'Other'];
const ALUMNI_ALLOWED_CATEGORIES  = ['Webinar', 'Career Fair', 'Networking', 'Seminar', 'Tech Talk', 'Workshop', 'Other'];

/** Build filter scoped to user's college (admins see all). */
const buildEventFilter = (user, query) => {
    const filter = { isActive: true };
    if (query.category) filter.category = query.category;
    if (query.status) filter.status = query.status;

    if (query.search) {
        filter.title = { $regex: escapeRegex(query.search), $options: 'i' };
    }

    if (query.timeframe) {
        const now = new Date();
        const twoHoursAgo = new Date(now.getTime() - 2 * 60 * 60 * 1000);
        if (query.timeframe === 'Upcoming') {
            filter.date = { $gte: twoHoursAgo };
        } else if (query.timeframe === 'Past') {
            filter.date = { $lt: twoHoursAgo };
        }
    } else if (query.date) {
        // Match exact date (day boundary)
        const startOfDay = new Date(query.date);
        startOfDay.setHours(0, 0, 0, 0);
        const endOfDay = new Date(query.date);
        endOfDay.setHours(23, 59, 59, 999);
        filter.date = { $gte: startOfDay, $lte: endOfDay };
    }

    if (user && user.role !== 'admin' && user.college) {
        filter.$or = [
            { college: user.college },
            { college: { $exists: false } },
            { college: null },
        ];
    }
    return filter;
};

/** Fetch paginated active events. */
const getAllEvents = async (user, query) => {
    const filter = buildEventFilter(user, query);
    const { limit, skip } = parsePagination(query, 20, 100);

    const [total, events] = await Promise.all([
        Event.countDocuments(filter),
        Event.find(filter)
            .select('-reports')
            .populate('createdBy', 'name profilePicture company')
            .sort({ date: 1 })
            .skip(skip)
            .limit(limit),
    ]);

    return { events, total };
};

const EVENT_ALLOWED_FIELDS = ['title', 'description', 'category', 'date', 'location', 'link', 'banner'];
const EVENT_UPDATE_ALLOWED_FIELDS = [...EVENT_ALLOWED_FIELDS, 'status'];

const pickFields = (data, allowed) => {
    const out = {};
    for (const key of allowed) {
        if (Object.prototype.hasOwnProperty.call(data, key) && data[key] !== undefined) {
            out[key] = data[key];
        }
    }
    return out;
};

const assertRoleEventCategory = (role, category) => {
    if (!category) return;
    if (role === 'student' && !STUDENT_ALLOWED_CATEGORIES.includes(category)) {
        throw Object.assign(
            new Error(`Students can only create: ${STUDENT_ALLOWED_CATEGORIES.join(', ')}`),
            { statusCode: 400 }
        );
    }
    if (role === 'alumni' && !ALUMNI_ALLOWED_CATEGORIES.includes(category)) {
        throw Object.assign(
            new Error(`Alumni can only create: ${ALUMNI_ALLOWED_CATEGORIES.join(', ')}`),
            { statusCode: 400 }
        );
    }
};

/**
 * Create an event.
 */
const createEvent = async (data, user) => {
    assertRoleEventCategory(user.role, data.category);
    if (data.banner) {
        validateOptionalAsset(data.banner, { allowedMimes: IMAGE_MIMES, maxBytes: MAX_BANNER_BYTES, label: 'Banner' });
    }

    const safeData = pickFields(data, EVENT_ALLOWED_FIELDS);
    const event = await Event.create({
        ...safeData,
        createdBy: user._id,
        college:   user.college || null,
    });

    checkAndAwardBadges(user._id.toString(), 'event_created').catch(() => {});
    return event;
};

/**
 * Update or Cancel an event.
 */
const updateEvent = async (eventId, data, user) => {
    const event = await Event.findById(eventId);
    if (!event) throw Object.assign(new Error('Event not found'), { statusCode: 404 });

    const isOwner = event.createdBy.toString() === user._id.toString();
    if (!isOwner && user.role !== 'admin') {
        throw Object.assign(new Error('Not authorized to edit this event'), { statusCode: 403 });
    }

    if (data.category !== undefined) {
        assertRoleEventCategory(user.role, data.category);
    }
    if (data.banner) {
        validateOptionalAsset(data.banner, { allowedMimes: IMAGE_MIMES, maxBytes: MAX_BANNER_BYTES, label: 'Banner' });
    }

    const safeData = pickFields(data, EVENT_UPDATE_ALLOWED_FIELDS);
    Object.assign(event, safeData);
    await event.save();
    return event;
};

/** Toggle RSVP atomically — returns { rsvped, count }. */
const rsvpEvent = async (eventId, userOrId) => {
    const actor = await resolveActorContext(userOrId);
    const userId = actor?._id || userOrId;

    const event = await Event.findById(eventId).select('college createdBy isActive').lean();
    if (!event || event.isActive === false) throw Object.assign(new Error('Event not found'), { statusCode: 404 });

    assertCollegeAccess(actor, event.college, 'Cannot RSVP to events from another college');
    if (event.createdBy && actor?.role !== 'admin') {
        const host = await User.findById(event.createdBy).select('blockedUsers').lean();
        if (host) assertNotBlocked(actor, host, 'Cannot RSVP to events hosted by a blocked user');
    }

    const pulled = await Event.findOneAndUpdate(
        { _id: eventId, isActive: { $ne: false }, rsvps: userId },
        { $pull: { rsvps: userId } },
        { new: true }
    );
    if (pulled) {
        return { rsvped: false, count: pulled.rsvps.length };
    }

    const added = await Event.findOneAndUpdate(
        { _id: eventId, isActive: { $ne: false } },
        { $addToSet: { rsvps: userId } },
        { new: true }
    );
    return { rsvped: true, count: added.rsvps.length };
};

/** Delete event (owner or admin). */
const deleteEvent = async (eventId, user) => {
    const event = await Event.findById(eventId);
    if (!event) throw Object.assign(new Error('Event not found'), { statusCode: 404 });

    const isOwner = event.createdBy.toString() === user._id.toString();
    if (!isOwner && user.role !== 'admin') {
        throw Object.assign(new Error('Not authorized'), { statusCode: 403 });
    }

    await event.deleteOne();
    await Bookmark.deleteMany({ refId: eventId, refModel: 'Event' });
};

const reportEvent = async (eventId, userOrId, reason) => {
    if (!reason) throw Object.assign(new Error('Report reason is required'), { statusCode: 400 });

    const actor = await resolveActorContext(userOrId);
    const userId = actor?._id || userOrId;

    const event = await Event.findById(eventId).select('college isActive').lean();
    if (!event || event.isActive === false) throw Object.assign(new Error('Event not found'), { statusCode: 404 });

    assertCollegeAccess(actor, event.college, 'Cannot report events from another college');

    const updated = await Event.findOneAndUpdate(
        { _id: eventId, 'reports.reportedBy': { $ne: userId } },
        { $push: { reports: { reportedBy: userId, reason } } },
        { new: true }
    );
    if (!updated) {
        throw Object.assign(new Error('You have already reported this event'), { statusCode: 400 });
    }
};

module.exports = { getAllEvents, createEvent, updateEvent, rsvpEvent, deleteEvent, reportEvent };
