'use strict';

/**
 * Notification Fetching Service
 * ──────────────────────────────
 * Retrieves and updates a user's notifications.
 * (Note: The service to *send* notifications is shared/services/notificationService.js)
 */

const Notification = require('../../models/Notification');
const { invalidatePattern } = require('../../config/redis');
const { parsePagination } = require('../../shared/utils/pagination');

/** Get notifications for a user (paginated). */
const getMyNotifications = async (userId, query) => {
    const { page, limit, skip } = parsePagination(query, 20, 100);

    const [total, notifications] = await Promise.all([
        Notification.countDocuments({ user: userId }),
        Notification.find({ user: userId })
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit),
    ]);

    return {
        notifications,
        page,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
    };
};

/** Mark a specific notification as read. */
const markAsRead = async (notificationId, userId) => {
    const notification = await Notification.findOneAndUpdate(
        { _id: notificationId, user: userId },
        { isRead: true },
        { new: true }
    );
    
    if (!notification) throw Object.assign(new Error('Notification not found'), { statusCode: 404 });
    
    await invalidatePattern(`__express__:${userId}:/api/notifications*`).catch(() => {});
    return notification;
};

/** Mark all notifications for a user as read. */
const markAllAsRead = async (userId) => {
    await Notification.updateMany(
        { user: userId, isRead: false },
        { isRead: true }
    );
    
    await invalidatePattern(`__express__:${userId}:/api/notifications*`).catch(() => {});
};

module.exports = { getMyNotifications, markAsRead, markAllAsRead };
