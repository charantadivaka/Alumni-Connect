'use strict';

const mongoose = require('mongoose');
const User = require('../../models/User');
const Connection = require('../../models/Connection');
const Mentorship = require('../../models/Mentorship');
const MockInterview = require('../../models/MockInterview');

const SESSION_MODELS = {
    mentorship: Mentorship,
    interview: MockInterview,
};

/**
 * Verify that `callerId` is permitted to place a WebRTC call to `targetUserId`.
 * Requires non-suspended, unblocked participants and either:
 *  - a valid `Accepted` Mentorship / MockInterview session (when `sessionId` is supplied), or
 *  - an `Accepted` Connection between the two users.
 */
const authorizeWebRTCCall = async ({ callerId, targetUserId, sessionId, sessionType }) => {
    if (
        !targetUserId ||
        typeof targetUserId !== 'string' ||
        !mongoose.Types.ObjectId.isValid(targetUserId) ||
        targetUserId === callerId
    ) {
        return { authorized: false, code: 'INVALID_TARGET', message: 'Invalid call recipient.' };
    }

    const [caller, receiver] = await Promise.all([
        User.findById(callerId).select('blockedUsers isSuspended').lean(),
        User.findById(targetUserId).select('blockedUsers isSuspended').lean(),
    ]);

    if (!caller || caller.isSuspended || !receiver || receiver.isSuspended) {
        return { authorized: false, code: 'USER_UNAVAILABLE', message: 'Call recipient is unavailable.' };
    }

    const isBlocked =
        caller.blockedUsers?.some((id) => id.toString() === targetUserId) ||
        receiver.blockedUsers?.some((id) => id.toString() === callerId);

    if (isBlocked) {
        return { authorized: false, code: 'CALL_BLOCKED', message: 'Cannot place a call to this user.' };
    }

    if (sessionId) {
        if (typeof sessionId !== 'string' || !mongoose.Types.ObjectId.isValid(sessionId)) {
            return { authorized: false, code: 'INVALID_SESSION', message: 'Invalid session reference.' };
        }
        const SessionModel = SESSION_MODELS[sessionType];
        if (!SessionModel) {
            return { authorized: false, code: 'INVALID_SESSION', message: 'Invalid session type.' };
        }

        const session = await SessionModel.findOne({
            _id: sessionId,
            status: 'Accepted',
            $or: [
                { student: callerId, alumni: targetUserId },
                { student: targetUserId, alumni: callerId },
            ],
        })
            .select('_id')
            .lean();

        if (!session) {
            return {
                authorized: false,
                code: 'SESSION_NOT_ACCEPTED',
                message: 'Video calls are only permitted for accepted sessions.',
            };
        }

        return { authorized: true };
    }

    const connection = await Connection.findOne({
        $or: [
            { sender: callerId, receiver: targetUserId },
            { sender: targetUserId, receiver: callerId },
        ],
        status: 'Accepted',
    })
        .select('_id')
        .lean();

    if (!connection) {
        return {
            authorized: false,
            code: 'NOT_CONNECTED',
            message: 'You must be connected or have an accepted session to call this user.',
        };
    }

    return { authorized: true };
};

/**
 * Tracks active and pending WebRTC peer bindings per Socket.io server instance
 * so signaling events cannot be relayed to arbitrary users or sockets.
 */
const createCallRegistry = () => {
    // socketId -> { peerUserId, peerSocketId, status: 'calling' | 'active' }
    const activePeers = new Map();
    // calleeUserId -> Map<callerSocketId, callerUserId>
    const pendingByCallee = new Map();

    const removePending = (calleeUserId, callerSocketId) => {
        const pending = pendingByCallee.get(calleeUserId);
        if (!pending) return;
        pending.delete(callerSocketId);
        if (pending.size === 0) {
            pendingByCallee.delete(calleeUserId);
        }
    };

    const registerOutgoingCall = ({ callerSocketId, callerUserId, calleeUserId }) => {
        if (activePeers.has(callerSocketId)) {
            return false;
        }
        activePeers.set(callerSocketId, {
            peerUserId: calleeUserId,
            peerSocketId: null,
            status: 'calling',
        });
        if (!pendingByCallee.has(calleeUserId)) {
            pendingByCallee.set(calleeUserId, new Map());
        }
        pendingByCallee.get(calleeUserId).set(callerSocketId, callerUserId);
        return true;
    };

    const acceptIncomingCall = ({ calleeSocketId, calleeUserId, callerSocketId }) => {
        if (!callerSocketId || typeof callerSocketId !== 'string') return null;
        if (activePeers.has(calleeSocketId)) return null;

        const pending = pendingByCallee.get(calleeUserId);
        const callerUserId = pending?.get(callerSocketId);
        if (!callerUserId) return null;

        const callerEntry = activePeers.get(callerSocketId);
        if (!callerEntry || callerEntry.peerUserId !== calleeUserId || callerEntry.status !== 'calling') {
            removePending(calleeUserId, callerSocketId);
            return null;
        }

        removePending(calleeUserId, callerSocketId);

        activePeers.set(callerSocketId, {
            peerUserId: calleeUserId,
            peerSocketId: calleeSocketId,
            status: 'active',
        });
        activePeers.set(calleeSocketId, {
            peerUserId: callerUserId,
            peerSocketId: callerSocketId,
            status: 'active',
        });

        return { callerSocketId, callerUserId };
    };

    const resolveAuthorizedRelay = ({ socketId, to }) => {
        const entry = activePeers.get(socketId);
        if (!entry || !to || typeof to !== 'string') return null;

        if (to === entry.peerSocketId || to === entry.peerUserId) {
            return entry.peerSocketId || entry.peerUserId;
        }
        return null;
    };

    const endOrRejectCall = ({ socketId, userId, to }) => {
        // 1. Check if the caller/active participant is ending their own bound call
        const entry = activePeers.get(socketId);
        if (entry && (!to || to === entry.peerSocketId || to === entry.peerUserId)) {
            activePeers.delete(socketId);
            if (entry.peerSocketId) {
                const peerEntry = activePeers.get(entry.peerSocketId);
                if (peerEntry && peerEntry.peerSocketId === socketId) {
                    activePeers.delete(entry.peerSocketId);
                }
            }
            if (entry.status === 'calling') {
                removePending(entry.peerUserId, socketId);
            }
            return { notifyTarget: entry.peerSocketId || entry.peerUserId };
        }

        // 2. Check if a callee is rejecting (or busy-declining) a pending incoming call
        if (userId && to && typeof to === 'string') {
            const pending = pendingByCallee.get(userId);
            if (pending) {
                for (const [callerSocketId, callerUserId] of pending.entries()) {
                    if (to === callerSocketId || to === callerUserId) {
                        removePending(userId, callerSocketId);
                        activePeers.delete(callerSocketId);
                        return { notifyTarget: callerSocketId };
                    }
                }
            }
        }

        return null;
    };

    const cleanupOnDisconnect = ({ socketId }) => {
        if (!activePeers.has(socketId)) return null;
        return endOrRejectCall({ socketId });
    };

    return {
        registerOutgoingCall,
        acceptIncomingCall,
        resolveAuthorizedRelay,
        endOrRejectCall,
        cleanupOnDisconnect,
    };
};

module.exports = {
    authorizeWebRTCCall,
    createCallRegistry,
};
