'use strict';

const mongoose = require('mongoose');
const User = require('../../models/User');
const Connection = require('../../models/Connection');
const Mentorship = require('../../models/Mentorship');
const MockInterview = require('../../models/MockInterview');
const { getRedisClient } = require('../../config/redis');

const PEER_PREFIX = 'webrtc:peer:';
const PENDING_PREFIX = 'webrtc:pending:';
const CALL_TTL_SEC = 2 * 60 * 60;
const PENDING_TTL_SEC = 5 * 60;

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
 * Tracks active and pending WebRTC peer bindings across Socket.io instances via Redis
 * (with automatic in-memory Map fallback when Redis is unavailable) so signaling
 * cannot be relayed to arbitrary users or sockets even across multiple pods.
 */
const createCallRegistry = () => {
    // Fallback local stores when Redis is unavailable/dummy
    const activePeers = new Map();
    const pendingByCallee = new Map();

    const hasRedisKV = () => {
        const rc = typeof getRedisClient === 'function' ? getRedisClient() : null;
        return rc && !rc.isDummy && typeof rc.get === 'function' && typeof rc.hset === 'function' ? rc : null;
    };

    const peerKey = (socketId) => `${PEER_PREFIX}${socketId}`;
    const pendingKey = (userId) => `${PENDING_PREFIX}${userId}`;

    const readPeer = async (rc, socketId) => {
        if (!rc) return activePeers.get(socketId) || null;
        const raw = await rc.get(peerKey(socketId));
        if (!raw) return null;
        try { return JSON.parse(raw); } catch (_) { return null; }
    };

    const writePeer = async (rc, socketId, entry) => {
        if (!rc) {
            activePeers.set(socketId, entry);
            return;
        }
        await rc.set(peerKey(socketId), JSON.stringify(entry), 'EX', CALL_TTL_SEC);
    };

    const deletePeer = async (rc, socketId) => {
        if (!rc) {
            activePeers.delete(socketId);
            return;
        }
        await rc.del(peerKey(socketId));
    };

    const removePendingLocal = (calleeUserId, callerSocketId) => {
        const pending = pendingByCallee.get(calleeUserId);
        if (!pending) return;
        pending.delete(callerSocketId);
        if (pending.size === 0) {
            pendingByCallee.delete(calleeUserId);
        }
    };

    const registerOutgoingCall = async ({ callerSocketId, callerUserId, calleeUserId }) => {
        const rc = hasRedisKV();
        if (!rc) {
            if (activePeers.has(callerSocketId)) return false;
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
        }

        const payload = JSON.stringify({
            peerUserId: calleeUserId,
            peerSocketId: null,
            status: 'calling',
        });
        const acquired = await rc.set(peerKey(callerSocketId), payload, 'EX', CALL_TTL_SEC, 'NX');
        if (!acquired) {
            return false;
        }
        await rc.hset(pendingKey(calleeUserId), callerSocketId, callerUserId);
        await rc.expire(pendingKey(calleeUserId), PENDING_TTL_SEC);
        return true;
    };

    const acceptIncomingCall = async ({ calleeSocketId, calleeUserId, callerSocketId }) => {
        if (!callerSocketId || typeof callerSocketId !== 'string') return null;
        const rc = hasRedisKV();

        if (!rc) {
            if (activePeers.has(calleeSocketId)) return null;
            const pending = pendingByCallee.get(calleeUserId);
            const callerUserId = pending?.get(callerSocketId);
            if (!callerUserId) return null;

            const callerEntry = activePeers.get(callerSocketId);
            if (!callerEntry || callerEntry.peerUserId !== calleeUserId || callerEntry.status !== 'calling') {
                removePendingLocal(calleeUserId, callerSocketId);
                return null;
            }

            removePendingLocal(calleeUserId, callerSocketId);
            activePeers.set(callerSocketId, { peerUserId: calleeUserId, peerSocketId: calleeSocketId, status: 'active' });
            activePeers.set(calleeSocketId, { peerUserId: callerUserId, peerSocketId: callerSocketId, status: 'active' });
            return { callerSocketId, callerUserId };
        }

        const existingCallee = await readPeer(rc, calleeSocketId);
        if (existingCallee) return null;

        const callerUserId = await rc.hget(pendingKey(calleeUserId), callerSocketId);
        if (!callerUserId) return null;

        const callerEntry = await readPeer(rc, callerSocketId);
        if (!callerEntry || callerEntry.peerUserId !== calleeUserId || callerEntry.status !== 'calling') {
            await rc.hdel(pendingKey(calleeUserId), callerSocketId);
            return null;
        }

        await rc.hdel(pendingKey(calleeUserId), callerSocketId);
        await Promise.all([
            writePeer(rc, callerSocketId, { peerUserId: calleeUserId, peerSocketId: calleeSocketId, status: 'active' }),
            writePeer(rc, calleeSocketId, { peerUserId: callerUserId, peerSocketId: callerSocketId, status: 'active' }),
        ]);

        return { callerSocketId, callerUserId };
    };

    const resolveAuthorizedRelay = async ({ socketId, to }) => {
        if (!to || typeof to !== 'string') return null;
        const rc = hasRedisKV();
        const entry = await readPeer(rc, socketId);
        if (!entry) return null;

        if (to === entry.peerSocketId || to === entry.peerUserId) {
            return entry.peerSocketId || entry.peerUserId;
        }
        return null;
    };

    const endOrRejectCall = async ({ socketId, userId, to }) => {
        const rc = hasRedisKV();

        // 1. Check if the caller/active participant is ending their own bound call
        const entry = await readPeer(rc, socketId);
        if (entry && (!to || to === entry.peerSocketId || to === entry.peerUserId)) {
            await deletePeer(rc, socketId);
            if (entry.peerSocketId) {
                const peerEntry = await readPeer(rc, entry.peerSocketId);
                if (peerEntry && peerEntry.peerSocketId === socketId) {
                    await deletePeer(rc, entry.peerSocketId);
                }
            }
            if (entry.status === 'calling') {
                if (!rc) removePendingLocal(entry.peerUserId, socketId);
                else await rc.hdel(pendingKey(entry.peerUserId), socketId);
            }
            return { notifyTarget: entry.peerSocketId || entry.peerUserId };
        }

        // 2. Check if a callee is rejecting (or busy-declining) a pending incoming call
        if (userId && to && typeof to === 'string') {
            if (!rc) {
                const pending = pendingByCallee.get(userId);
                if (pending) {
                    for (const [callerSocketId] of pending.entries()) {
                        if (to === callerSocketId || to === pending.get(callerSocketId)) {
                            removePendingLocal(userId, callerSocketId);
                            activePeers.delete(callerSocketId);
                            return { notifyTarget: callerSocketId };
                        }
                    }
                }
            } else if (typeof rc.hgetall === 'function') {
                const pendingObj = await rc.hgetall(pendingKey(userId));
                for (const [callerSocketId, callerUserId] of Object.entries(pendingObj || {})) {
                    if (to === callerSocketId || to === callerUserId) {
                        await rc.hdel(pendingKey(userId), callerSocketId);
                        await deletePeer(rc, callerSocketId);
                        return { notifyTarget: callerSocketId };
                    }
                }
            }
        }

        return null;
    };

    const cleanupOnDisconnect = async ({ socketId }) => {
        const rc = hasRedisKV();
        const entry = await readPeer(rc, socketId);
        if (!entry) return null;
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
    PEER_PREFIX,
    PENDING_PREFIX,
};
