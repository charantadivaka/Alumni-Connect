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

const isSafeAttachmentUrl = (url) => {
    if (!url) return true;
    if (typeof url !== 'string') return false;
    return (
        /^https?:\/\/.+/i.test(url) ||
        /^data:image\/(jpeg|png|webp|gif);base64,/i.test(url) ||
        /^data:application\/pdf;base64,/i.test(url)
    );
};

/** Get all conversation threads for current user (aggregated). */
const getThreads = async (userId) => {
    const threads = await Message.aggregate([
        {
            $match: {
                $or: [
                    { sender: new mongoose.Types.ObjectId(userId) },
                    { receiver: new mongoose.Types.ObjectId(userId) },
                ],
                deletedBy: { $ne: new mongoose.Types.ObjectId(userId) }
            },
        },
        { $sort: { createdAt: -1 } },
        {
            $group: {
                _id: {
                    $cond: [
                        { $eq: ['$sender', new mongoose.Types.ObjectId(userId)] },
                        '$receiver',
                        '$sender',
                    ],
                },
                lastMessage: { $first: '$$ROOT' },
                unreadCount: {
                    $sum: {
                        $cond: [
                            { $and: [{ $eq: ['$receiver', new mongoose.Types.ObjectId(userId)] }, { $eq: ['$isRead', false] }] },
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
    ]);

    // Fetch the current user to get their blockedUsers list
    const currentUser = await User.findById(userId).select('blockedUsers');
    const blockedIds = (currentUser.blockedUsers || []).map(id => id.toString());

    // Flag threads that are blocked
    threads.forEach(t => {
        t.partner.isBlocked = blockedIds.includes(t.partner._id.toString());
    });

    return threads;
};

/** Get full conversation between two users (bounded to latest 200 messages). */
const getConversation = async (userId1, userId2, limit = 200) => {
    const safeLimit = Math.min(200, Math.max(1, parseInt(limit, 10) || 200));
    const msgs = await Message.find({
        $or: [
            { sender: userId1, receiver: userId2 },
            { sender: userId2, receiver: userId1 },
        ],
        deletedBy: { $ne: userId1 }
    })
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
    if (!isSafeAttachmentUrl(fileUrl)) {
        throw new BadRequestError('Unsupported or unsafe attachment URL.');
    }

    const receiver = await User.findById(receiverId);
    if (!receiver) throw new NotFoundError('Receiver not found');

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

    // Check if blocked
    const sender = await User.findById(senderId);
    if (sender.blockedUsers?.includes(receiverId) || receiver.blockedUsers?.includes(senderId)) {
        throw new ForbiddenError('Messaging restricted due to block.');
    }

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
    const msg = await Message.findOne({ _id: msgId, sender: userId, isDeleted: false });
    if (!msg) throw Object.assign(new Error('Message not found or unauthorized'), { statusCode: 404 });
    
    msg.text = newText;
    msg.isEdited = true;
    await msg.save();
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
    const user = await User.findById(userId);
    if (!user) throw new Error('User not found');

    const targetIdStr = targetId.toString();
    const isBlocked = user.blockedUsers.some(id => id.toString() === targetIdStr);

    if (isBlocked) {
        // Remove from blocked list
        user.blockedUsers = user.blockedUsers.filter(id => id.toString() !== targetIdStr);
    } else {
        user.blockedUsers.push(targetId);
    }

    await user.save();
    return { blocked: !isBlocked };
};

const reportUser = async (userId, targetId, reason) => {
    if (userId.toString() === targetId.toString()) {
        throw Object.assign(new Error('You cannot report yourself'), { statusCode: 400 });
    }
    const user = await User.findById(targetId);
    if (!user) throw Object.assign(new Error('User not found'), { statusCode: 404 });
    
    const alreadyReported = user.reports && user.reports.some(
        r => r.reportedBy && r.reportedBy.toString() === userId.toString()
    );
    if (alreadyReported) {
        throw Object.assign(new Error('You have already reported this user'), { statusCode: 400 });
    }

    user.reports.push({ reportedBy: userId, reason });
    await user.save();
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
