'use strict';

/**
 * Connection Service
 * ───────────────────
 * Business logic for connection requests and the student directory.
 * Extracted from connectionController.js.
 */

const Connection = require('../../models/Connection');
const User = require('../../models/User');
const College = require('../../models/College');
const { escapeRegex } = require('../../shared/utils/escapeRegex');
const { parsePagination } = require('../../shared/utils/pagination');
const { assertSameUserCollege, assertNotBlocked } = require('../../shared/utils/tenantGuard');

/**
 * Send a connection request.
 * Enforces target existence, active status, same-college scope, and blocklists.
 * Throws if the user tries to connect with themselves or a request already exists.
 */
const sendRequest = async (senderId, receiverId) => {
    if (receiverId === senderId.toString()) {
        throw Object.assign(new Error('Cannot connect with yourself.'), { statusCode: 400 });
    }

    const [sender, receiver] = await Promise.all([
        User.findById(senderId).select('college blockedUsers isSuspended role'),
        User.findById(receiverId).select('role college blockedUsers isSuspended verificationStatus'),
    ]);

    if (!receiver || receiver.isSuspended || receiver.role === 'admin' || receiver.role === 'college_admin') {
        throw Object.assign(new Error('Target user not found.'), { statusCode: 404 });
    }
    if (receiver.role === 'alumni' && receiver.verificationStatus && receiver.verificationStatus !== 'Verified') {
        throw Object.assign(new Error('Cannot connect with an unverified alumni profile.'), { statusCode: 403 });
    }

    assertSameUserCollege(sender, receiver, 'Connections are restricted to members of your college.');
    assertNotBlocked(sender, receiver, 'Cannot send connection request due to block settings.');

    const pairKey = [senderId.toString(), receiverId.toString()].sort().join(':');
    const existing = await Connection.findOne({
        $or: [
            { sender: senderId, receiver: receiverId },
            { sender: receiverId, receiver: senderId }
        ]
    });
    if (existing) {
        throw Object.assign(
            new Error(`Connection already ${existing.status.toLowerCase()}.`),
            { statusCode: 400 }
        );
    }

    try {
        return await Connection.create({ sender: senderId, receiver: receiverId, pairKey });
    } catch (err) {
        if (err?.code === 11000) {
            throw Object.assign(new Error('Connection request already exists.'), { statusCode: 409 });
        }
        throw err;
    }
};

/** Get all connections (sent and received) for a user. */
const getMyConnections = async (userId) => {
    return Connection.find({
        $or: [{ sender: userId }, { receiver: userId }],
    })
        .populate('sender',   'name role company designation profilePicture bio skills department currentYear collegeRollNumber graduationYear yearsOfExperience')
        .populate('receiver', 'name role company designation profilePicture bio skills department currentYear collegeRollNumber graduationYear yearsOfExperience');
};

/**
 * Accept or reject a connection request.
 * Only the receiver can respond.
 * Returns the updated connection document.
 */
const respondToRequest = async (connectionId, status, respondingUserId) => {
    if (!['Accepted', 'Rejected'].includes(status)) {
        throw Object.assign(new Error('Invalid status.'), { statusCode: 400 });
    }

    const updated = await Connection.findOneAndUpdate(
        { _id: connectionId, receiver: respondingUserId, status: 'Pending' },
        { $set: { status } },
        { new: true }
    );
    if (updated) return updated;

    const connection = await Connection.findById(connectionId);
    if (!connection) throw Object.assign(new Error('Connection request not found.'), { statusCode: 404 });

    if (connection.receiver.toString() !== respondingUserId.toString()) {
        throw Object.assign(new Error('Not authorized to respond to this request.'), { statusCode: 403 });
    }

    throw Object.assign(new Error('Only pending connection requests can be responded to.'), { statusCode: 400 });
};

/** Remove a connection — either party can remove. */
const removeConnection = async (connectionId, userId) => {
    const connection = await Connection.findById(connectionId);
    if (!connection) throw Object.assign(new Error('Connection not found.'), { statusCode: 404 });

    const isMember =
        connection.sender.toString()   === userId.toString() ||
        connection.receiver.toString() === userId.toString();

    if (!isMember) {
        throw Object.assign(new Error('Not authorized.'), { statusCode: 403 });
    }

    await connection.deleteOne();
};

/**
 * Get paginated students from the same college (for Network → Students tab).
 * Supports search, skill, currentYear, page, limit filters.
 * Returns { students, collegeName, noCollege, page, total, totalPages }.
 */
const getStudentsDirectory = async (requestingUser, query = {}) => {
    const me = await User.findById(requestingUser._id).select('college');

    if (!me || !me.college) {
        return { noCollege: true, students: [], collegeName: '', page: 1, total: 0, totalPages: 1 };
    }

    const { page, limit, skip } = parsePagination(query, 24, 100);
    const filter = {
        role:        'student',
        college:     me.college,
        isSuspended: { $ne: true },
        _id:         { $ne: requestingUser._id },
    };

    const { search, skill, currentYear } = query;
    if (search && String(search).trim()) {
        const re = { $regex: escapeRegex(String(search).trim()), $options: 'i' };
        filter.$or = [{ name: re }, { department: re }];
    }
    if (skill && String(skill).trim()) {
        filter.skills = { $in: [new RegExp(escapeRegex(String(skill).trim()), 'i')] };
    }
    const parsedYear = parseInt(currentYear, 10);
    if (currentYear !== undefined && currentYear !== '' && !Number.isNaN(parsedYear)) {
        filter.currentYear = parsedYear;
    }

    const [total, students, col] = await Promise.all([
        User.countDocuments(filter),
        User.find(filter)
            .select('name department currentYear collegeRollNumber bio skills profilePicture college')
            .sort({ currentYear: 1, name: 1 })
            .skip(skip)
            .limit(limit),
        College.findById(me.college).select('name'),
    ]);

    return {
        students,
        collegeName: col?.name || '',
        noCollege: false,
        page,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
    };
};

module.exports = {
    sendRequest,
    getMyConnections,
    respondToRequest,
    removeConnection,
    getStudentsDirectory,
};
