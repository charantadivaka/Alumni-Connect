'use strict';

/**
 * Message Service
 * ───────────────
 * Business logic for direct messaging.
 */

const Message = require('../../models/Message');
const Connection = require('../../models/Connection');
const User = require('../../models/User');
const mongoose = require('mongoose');
const { BadRequestError, ForbiddenError, NotFoundError } = require('../../shared/utils/AppError');
const { IMAGE_MIMES, isPublicHttpUrl, validateBase64File } = require('../../shared/utils/fileValidation');
const { parsePagination } = require('../../shared/utils/pagination');
const { assertNotBlocked } = require('../../shared/utils/tenantGuard');
const eventBus = require('../../shared/events/eventBus');

const MAX_ATTACHMENT_BYTES = Math.floor(4 * 1024 * 1024);
const ATTACHMENT_MIMES = [...IMAGE_MIMES, 'application/pdf'];

const validateMessageAttachment = (url) => {
    if (!url) return;
    if (typeof url !== 'string') {
        throw new BadRequestError('Unsupported or unsafe attachment URL.');
    }
    const trimmed = url.trim();
    if (!trimmed) return;
    if (/^data:/i.test(trimmed)) {
        validateBase64File(trimmed, {
            allowedMimes: ATTACHMENT_MIMES,
            maxBytes: MAX_ATTACHMENT_BYTES,
            label: 'Attachment',
        });
        return;
    }
    if (!isPublicHttpUrl(trimmed)) {
        throw new BadRequestError('Unsupported or unsafe attachment URL.');
    }
};

/** Get conversation threads for current user (bounded pagination). */
const getThreads = async (userId, query = {}) => {
    const { page, limit, skip } = parsePagination(query, 50, 100);
    const uid = new mongoose.Types.ObjectId(userId);

    const basePipeline = [
        {
            $match: {
                $or: [{ sender: uid }, { receiver: uid }],
                deletedBy: { $ne: uid },
            },
        },
        { $sort: { createdAt: -1 } },
        {
            $group: {
                _id: {
                    $cond: [{ $eq: ['$sender', uid] }, '$receiver', '$sender'],
                },
                lastMessage: { $first: '$$ROOT' },
                unreadCount: {
                    $sum: {
                        $cond: [
                            { $and: [{ $eq: ['$receiver', uid] }, { $eq: ['$isRead', false] }] },
                            1, 0,
                        ],
                    },
                },
            },
        },
        {
            $lookup: {
                from: 'users',
                localField: '_id',
                foreignField: '_id',
                as: 'partner',
            },
        },
        { $unwind: '$partner' },
        {
            $project: {
                'partner._id': 1,
                'partner.name': 1,
                'partner.profilePicture': 1,
                'partner.role': 1,
                'partner.company': 1,
                'lastMessage.text': 1,
                'lastMessage.fileUrl': 1,
                'lastMessage.fileType': 1,
                'lastMessage.isDeleted': 1,
                'lastMessage.createdAt': 1,
                'lastMessage.isRead': 1,
                unreadCount: 1,
            },
        },
        { $sort: { 'lastMessage.createdAt': -1 } },
    ];

    const [facetRes] = await Message.aggregate([
        ...basePipeline,
        {
            $facet: {
                metadata: [{ $count: 'total' }],
                data: [{ $skip: skip }, { $limit: limit }],
            },
        },
    ]);

    const threads = facetRes?.data || [];
    const total = facetRes?.metadata?.[0]?.total || 0;

    // Fetch the current user to get their blockedUsers list
    const currentUser = await User.findById(userId).select('blockedUsers');
    const blockedIds = (currentUser?.blockedUsers || []).map(id => id.toString());

    // Flag threads that are blocked
    threads.forEach(t => {
        t.partner.isBlocked = blockedIds.includes(t.partner._id.toString());
    });

    if (query && (query.page !== undefined || query.limit !== undefined)) {
        return { threads, page, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
    }
    return threads;
};

/** Get conversation between two users (bounded limit + optional cursor pagination via `before`). */
const getConversation = async (userId1, userId2, limit = 200, before = null) => {
    const safeLimit = Math.min(200, Math.max(1, parseInt(limit, 10) || 200));
    const filter = {
        $or: [
            { sender: userId1, receiver: userId2 },
            { sender: userId2, receiver: userId1 },
        ],
        deletedBy: { $ne: userId1 },
    };
    if (before) {
        const beforeDate = new Date(before);
        if (!Number.isNaN(beforeDate.getTime())) {
            filter.createdAt = { $lt: beforeDate };
        }
    }

    const msgs = await Message.find(filter)
        .populate('replyTo', 'text sender fileUrl fileType isDeleted')
        .sort({ createdAt: -1 })
        .limit(safeLimit);

    return msgs.reverse();
};

/**
 * Save a message.
 * Enforces that sender and receiver must have an 'Accepted' connection.
 */
const saveMessage = async (senderId, receiverId, data) => {
    const { text, replyTo, fileUrl, fileType, fileName } = data;
    if ((!text || !String(text).trim()) && !fileUrl) {
        throw new BadRequestError('Message text or attachment is required.');
    }
    validateMessageAttachment(fileUrl);

    const receiver = await User.findById(receiverId);
    if (!receiver) throw new NotFoundError('Receiver not found');
    if (receiver.isSuspended) {
        throw new ForbiddenError('Cannot send messages to a suspended user.');
    }

    const connection = await Connection.findOne({
        $or: [
            { sender: senderId, receiver: receiverId },
            { sender: receiverId, receiver: senderId }
        ],
        status: 'Accepted'
    });

    if (!connection) {
        throw new ForbiddenError('You must be connected to message this person.');
    }

    // Check if blocked (string-safe ObjectId comparison)
    const sender = await User.findById(senderId);
    if (!sender) throw new NotFoundError('Sender not found');
    assertNotBlocked(sender, receiver, 'Messaging restricted due to block.');

    let validReplyTo = null;
    if (replyTo) {
        if (!mongoose.Types.ObjectId.isValid(replyTo)) {
            throw new BadRequestError('Invalid reply target message ID.');
        }
        const repliedMsg = await Message.findOne({
            _id: replyTo,
            $or: [
                { sender: senderId, receiver: receiverId },
                { sender: receiverId, receiver: senderId },
            ],
            deletedBy: { $ne: senderId },
        }).select('_id');
        if (!repliedMsg) {
            throw new BadRequestError('Referenced reply message does not belong to this conversation.');
        }
        validReplyTo = repliedMsg._id;
    }

    const msg = await Message.create({ 
        sender: senderId, 
        receiver: receiverId, 
        text: text ? String(text).trim() : '',
        replyTo: validReplyTo,
        fileUrl: fileUrl || '',
        fileType: fileType || '',
        fileName: fileName || ''
    });

    return Message.findById(msg._id).populate('replyTo', 'text sender fileUrl fileType isDeleted');
};

/** Mark conversation as read. */
const markRead = async (senderId, receiverId) => {
    await Message.updateMany(
        { sender: senderId, receiver: receiverId, isRead: false },
        { isRead: true }
    );
};

const editMessage = async (msgId, userId, newText) => {
    if (!newText || !String(newText).trim()) {
        throw new BadRequestError('Message text cannot be empty.');
    }
    const msg = await Message.findOne({ _id: msgId, sender: userId, isDeleted: false });
    if (!msg) throw new NotFoundError('Message not found or unauthorized');

    msg.text = String(newText).trim();
    msg.isEdited = true;
    await msg.save();
    eventBus.emit('message_updated', {
        receiverId: msg.receiver.toString(),
        message: { _id: msg._id.toString(), text: msg.text, isEdited: true },
    });
    return msg;
};

const deleteMessage = async (msgId, userId) => {
    const msg = await Message.findOne({ _id: msgId, sender: userId });
    if (!msg) throw Object.assign(new Error('Message not found or unauthorized'), { statusCode: 404 });
    
    msg.isDeleted = true;
    msg.text = 'This message was deleted';
    msg.fileUrl = '';
    msg.fileName = '';
    msg.fileType = '';
    await msg.save();
    eventBus.emit('message_deleted', {
        receiverId: msg.receiver.toString(),
        messageId: msg._id.toString(),
    });
    return msg;
};

const deleteConversation = async (userId, partnerId) => {
    await Message.updateMany(
        {
            $or: [
                { sender: userId, receiver: partnerId },
                { sender: partnerId, receiver: userId },
            ]
        },
        { $addToSet: { deletedBy: userId } }
    );
};

const blockUser = async (userId, targetId) => {
    if (userId.toString() === targetId.toString()) {
        throw new BadRequestError('You cannot block yourself.');
    }
    const [user, target] = await Promise.all([
        User.findById(userId).select('blockedUsers'),
        User.findById(targetId).select('_id'),
    ]);
    if (!user) throw new NotFoundError('User not found');
    if (!target) throw new NotFoundError('Target user not found');

    const pulled = await User.findOneAndUpdate(
        { _id: userId, blockedUsers: targetId },
        { $pull: { blockedUsers: targetId } },
        { new: true }
    );
    if (pulled) {
        return { blocked: false };
    }

    await User.findOneAndUpdate(
        { _id: userId },
        { $addToSet: { blockedUsers: targetId } },
        { new: true }
    );
    return { blocked: true };
};

const reportUser = async (userId, targetId, reason) => {
    if (userId.toString() === targetId.toString()) {
        throw new BadRequestError('You cannot report yourself');
    }
    const target = await User.findById(targetId).select('_id').lean();
    if (!target) throw new NotFoundError('User not found');

    const updated = await User.findOneAndUpdate(
        { _id: targetId, 'reports.reportedBy': { $ne: userId } },
        { $push: { reports: { reportedBy: userId, reason: reason || 'Reported by user' } } },
        { new: true }
    );
    if (!updated) {
        throw new BadRequestError('You have already reported this user');
    }
};

module.exports = { 
    getThreads, 
    getConversation, 
    saveMessage, 
    markRead,
    editMessage,
    deleteMessage,
    deleteConversation,
    blockUser,
    reportUser
};
