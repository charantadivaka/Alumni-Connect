'use strict';

const { Server } = require('socket.io');
const { createAdapter } = require('@socket.io/redis-adapter');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const eventBus = require('./eventBus');
const User = require('../../models/User');
const Connection = require('../../models/Connection');
const Message = require('../../models/Message');
const { getRedisClient } = require('../../config/redis');
const logger = require('../../config/logger');
const { jwt: jwtConfig, server: serverConfig } = require('../config');
const { authorizeWebRTCCall, createCallRegistry } = require('./webrtcAuth');
const { createSocketRateLimiter } = require('../middleware/socketRateLimiter');
const { createPresenceStore } = require('./presenceStore');
const {
    incSocketConnections,
    decSocketConnections,
    recordSocketEvent,
} = require('../../config/metrics');

let adapterClients = null;

/**
 * Attach @socket.io/redis-adapter when a live Redis client is available.
 * Falls back silently to the default in-memory adapter in dev/tests.
 */
const attachRedisAdapter = (io) => {
    const rc = getRedisClient();
    if (!rc || rc.isDummy || typeof rc.duplicate !== 'function') {
        return null;
    }

    try {
        const pubClient = rc.duplicate();
        const subClient = rc.duplicate();

        pubClient.on('error', (err) => {
            logger.warn('[SocketAdapter] Redis pubClient error', { error: err.message });
        });
        subClient.on('error', (err) => {
            logger.warn('[SocketAdapter] Redis subClient error', { error: err.message });
        });

        io.adapter(createAdapter(pubClient, subClient));
        adapterClients = { pubClient, subClient };
        logger.info('Socket.IO Redis adapter attached');
        return adapterClients;
    } catch (err) {
        logger.warn('[SocketAdapter] Failed to attach Redis adapter, using in-memory adapter', { error: err.message });
        return null;
    }
};

/** Close duplicated pub/sub Redis clients used by the Socket.IO adapter. */
const closeSocketAdapter = async () => {
    if (!adapterClients) return;
    const { pubClient, subClient } = adapterClients;
    adapterClients = null;

    await Promise.all([
        typeof pubClient?.quit === 'function' ? pubClient.quit().catch(() => {}) : Promise.resolve(),
        typeof subClient?.quit === 'function' ? subClient.quit().catch(() => {}) : Promise.resolve(),
    ]);
};

/** Extract a named cookie from a raw Cookie header string. */
const parseCookie = (cookieHeader, name) => {
    if (!cookieHeader || typeof cookieHeader !== 'string') return null;
    for (const part of cookieHeader.split(';')) {
        const [k, ...rest] = part.trim().split('=');
        if (k === name) return decodeURIComponent(rest.join('='));
    }
    return null;
};

const isValidObjectId = (val) => typeof val === 'string' && mongoose.Types.ObjectId.isValid(val);

const canUsersCommunicate = async (senderId, receiverId) => {
    if (!isValidObjectId(receiverId)) return false;
    const [connection, sender, receiver] = await Promise.all([
        Connection.findOne({
            $or: [
                { sender: senderId, receiver: receiverId },
                { sender: receiverId, receiver: senderId },
            ],
            status: 'Accepted',
        }),
        User.findById(senderId).select('blockedUsers'),
        User.findById(receiverId).select('blockedUsers isSuspended'),
    ]);
    if (!connection || !receiver || receiver.isSuspended) return false;
    const isBlocked =
        sender?.blockedUsers?.some(id => id.toString() === receiverId) ||
        receiver.blockedUsers?.some(id => id.toString() === senderId);
    return !isBlocked;
};

const initSocketManager = (server) => {
    const allowedOrigins = serverConfig.allowedOrigins || [serverConfig.clientUrl].filter(Boolean);
    const io = new Server(server, {
        cors: {
            origin: allowedOrigins,
            methods: ['GET', 'POST'],
            credentials: true,
        },
    });

    const presenceStore = createPresenceStore();
    const callRegistry = createCallRegistry();
    const socketLimiter = createSocketRateLimiter();

    attachRedisAdapter(io);

    const emitOnlineUsers = async (scopeKey = null) => {
        const users = await presenceStore.getOnlineUsers(scopeKey);
        if (scopeKey) {
            io.to(`college:${scopeKey}`).emit('online_users', users);
            return;
        }
        io.emit('online_users', users);
    };

    // ── Authenticate every Socket.io connection via JWT cookie or handshake token ──
    io.use(async (socket, next) => {
        try {
            let token = socket.handshake.auth?.token;
            if (!token && socket.handshake.headers?.authorization?.startsWith('Bearer ')) {
                token = socket.handshake.headers.authorization.split(' ')[1];
            }
            if (!token) {
                token = parseCookie(socket.handshake.headers?.cookie, 'jwt');
            }
            if (!token) {
                return next(new Error('Unauthorized: authentication token required'));
            }

            const secret = jwtConfig.secret;
            const decoded = jwt.verify(token, secret);
            if (decoded.purpose && decoded.purpose !== 'socket') {
                return next(new Error('Unauthorized: invalid token purpose'));
            }
            const user = await User.findById(decoded.id).select('_id role name college isSuspended passwordChangedAt');
            if (!user || user.isSuspended) {
                return next(new Error('Unauthorized: user invalid or suspended'));
            }
            if (user.role === 'student' && user.college) {
                const { getCollegeStatus, isCollegeSubscriptionBlocked } = require('../../middleware/authMiddleware');
                const college = await getCollegeStatus(user.college);
                if (isCollegeSubscriptionBlocked(college)) {
                    return next(new Error('Unauthorized: college subscription inactive'));
                }
            }
            if (user.passwordChangedAt && decoded.iat) {
                const changedAtSec = Math.floor(user.passwordChangedAt.getTime() / 1000);
                if (decoded.iat < changedAtSec) {
                    return next(new Error('Unauthorized: session expired after password change'));
                }
            }

            socket.userId = user._id.toString();
            socket.userRole = user.role;
            socket.userName = user.name;
            socket.userCollegeId = user.college ? user.college.toString() : null;
            next();
        } catch (err) {
            next(new Error('Unauthorized: invalid or expired token'));
        }
    });

    // Listen to internal events from other modules
    const onNotification = ({ userId, notification }) => {
        io.to(userId.toString()).emit('new_notification', notification);
    };
    const onMessageUpdated = ({ receiverId, message }) => {
        if (receiverId) io.to(receiverId.toString()).emit('message_updated', message);
    };
    const onMessageDeleted = ({ receiverId, messageId }) => {
        if (receiverId) io.to(receiverId.toString()).emit('message_deleted', { messageId });
    };
    eventBus.on('send_notification', onNotification);
    eventBus.on('message_updated', onMessageUpdated);
    eventBus.on('message_deleted', onMessageDeleted);

    // Periodically prune ghost presence entries left by ungracefully terminated instances
    const pruneTimer = setInterval(() => {
        presenceStore.pruneStaleOnlineUsers().catch(() => {});
    }, 5 * 60 * 1000);
    if (pruneTimer.unref) pruneTimer.unref();

    const cleanupResources = () => {
        eventBus.off('send_notification', onNotification);
        eventBus.off('message_updated', onMessageUpdated);
        eventBus.off('message_deleted', onMessageDeleted);
        clearInterval(pruneTimer);
    };
    if (typeof io.close === 'function') {
        const origClose = io.close.bind(io);
        io.close = (cb) => {
            cleanupResources();
            return origClose(cb);
        };
    }

    const getPresenceScope = (socket) => socket.userCollegeId || 'global';

    const handlePresenceConnect = (socket, userId) => {
        const scope = getPresenceScope(socket);
        const room = `college:${scope}`;
        socket.join(userId);
        socket.join(room);
        presenceStore.markSocketOnline(userId, socket.id, scope)
            .then(({ becameOnline, onlineUsers }) => {
                socket.emit('online_users', onlineUsers);
                if (becameOnline) {
                    io.to(room).emit('presence_delta', { userId, online: true });
                }
            })
            .catch(() => {});
    };

    io.on('connection', (socket) => {
        const userId = socket.userId;
        incSocketConnections();
        logger.debug('Socket connected', { socketId: socket.id, userId });

        // Automatically bind the socket to the verified user's room & distributed presence
        handlePresenceConnect(socket, userId);

        // Keep user_online for backward compatibility with frontend, but ignore client-supplied ID
        socket.on('user_online', () => {
            handlePresenceConnect(socket, userId);
        });

        socket.on('send_message', async ({ receiverId, messageId, senderName } = {}) => {
            try {
                if (!isValidObjectId(receiverId)) return;
                const rl = await socketLimiter.consume('send_message', { userId: socket.userId, socketId: socket.id });
                if (!rl.allowed) {
                    socket.emit('message_error', { code: 'RATE_LIMITED', message: 'Sending messages too fast. Please slow down.' });
                    return;
                }
                const senderId = socket.userId;

                if (!(await canUsersCommunicate(senderId, receiverId))) {
                    logger.debug('[Socket] Blocked send_message — not connected or invalid receiver', {
                        senderId,
                        receiverId,
                    });
                    return;
                }

                // Require a persisted Message record so unvalidated raw client text is never relayed
                if (!isValidObjectId(messageId)) {
                    socket.emit('message_error', {
                        code: 'MESSAGE_NOT_PERSISTED',
                        message: 'Message must be saved before sending in real time.',
                    });
                    return;
                }

                const savedMsg = await Message.findOne({
                    _id: messageId,
                    sender: senderId,
                    receiver: receiverId,
                })
                    .populate('replyTo', 'text sender fileUrl fileType isDeleted')
                    .lean();

                if (!savedMsg) {
                    socket.emit('message_error', {
                        code: 'MESSAGE_NOT_FOUND',
                        message: 'Persisted message record not found.',
                    });
                    return;
                }

                const createdIso = savedMsg.createdAt
                    ? new Date(savedMsg.createdAt).toISOString()
                    : new Date().toISOString();
                const payload = {
                    _id: savedMsg._id.toString(),
                    messageId: savedMsg._id.toString(),
                    senderId,
                    receiverId,
                    text: savedMsg.text || '',
                    fileUrl: savedMsg.fileUrl || '',
                    fileType: savedMsg.fileType || '',
                    fileName: savedMsg.fileName || '',
                    replyTo: savedMsg.replyTo || null,
                    senderName: socket.userName || senderName,
                    createdAt: createdIso,
                    timestamp: createdIso,
                };

                io.to(receiverId).emit('receive_message', payload);
                socket.emit('message_sent', payload);
                recordSocketEvent('send_message', 'ok');
            } catch (error) {
                recordSocketEvent('send_message', 'error');
                logger.error('[Socket] send_message failed', {
                    socketId: socket.id,
                    userId: socket.userId,
                    error: error.message,
                    stack: error.stack,
                });
            }
        });

        socket.on('typing', async ({ receiverId } = {}) => {
            if (!isValidObjectId(receiverId)) return;
            const rl = await socketLimiter.consume('typing', { userId: socket.userId, socketId: socket.id });
            if (!rl.allowed) return;
            if (!(await canUsersCommunicate(socket.userId, receiverId))) return;
            io.to(receiverId.toString()).emit('user_typing', { senderId: socket.userId });
        });

        socket.on('stop_typing', async ({ receiverId } = {}) => {
            if (!isValidObjectId(receiverId)) return;
            const rl = await socketLimiter.consume('typing', { userId: socket.userId, socketId: socket.id });
            if (!rl.allowed) return;
            if (!(await canUsersCommunicate(socket.userId, receiverId))) return;
            io.to(receiverId.toString()).emit('user_stop_typing', { senderId: socket.userId });
        });

        socket.on('call_user', async ({ userToCall, signal, callerName, sessionId, sessionType } = {}) => {
            try {
                const rl = await socketLimiter.consume('call_user', { userId: socket.userId, socketId: socket.id });
                if (!rl.allowed) {
                    socket.emit('call_error', { code: 'RATE_LIMITED', message: 'Too many call attempts. Please wait a moment.' });
                    return;
                }

                if (!signal || typeof signal !== 'object') {
                    socket.emit('call_error', { code: 'INVALID_SIGNAL', message: 'Invalid call signal payload.' });
                    return;
                }

                const authResult = await authorizeWebRTCCall({
                    callerId: socket.userId,
                    targetUserId: userToCall,
                    sessionId,
                    sessionType,
                });

                if (!authResult.authorized) {
                    recordSocketEvent('call_user', 'unauthorized');
                    socket.emit('call_error', { code: authResult.code, message: authResult.message });
                    return;
                }

                const registered = await callRegistry.registerOutgoingCall({
                    callerSocketId: socket.id,
                    callerUserId: socket.userId,
                    calleeUserId: userToCall,
                });

                if (!registered) {
                    recordSocketEvent('call_user', 'conflict');
                    socket.emit('call_error', { code: 'CALL_IN_PROGRESS', message: 'You already have an active call.' });
                    return;
                }

                recordSocketEvent('call_user', 'ok');
                io.to(userToCall).emit('incoming_call', {
                    signal,
                    from: socket.userId,
                    callerSocket: socket.id,
                    callerName: socket.userName || callerName,
                    sessionId,
                    sessionType,
                });
            } catch (error) {
                logger.error('[Socket] call_user failed', {
                    socketId: socket.id,
                    userId: socket.userId,
                    error: error.message,
                    stack: error.stack,
                });
                socket.emit('call_error', { code: 'CALL_FAILED', message: 'Unable to initiate call.' });
            }
        });

        socket.on('answer_call', async ({ to, signal } = {}) => {
            if (!signal || typeof signal !== 'object') return;
            const accepted = await callRegistry.acceptIncomingCall({
                calleeSocketId: socket.id,
                calleeUserId: socket.userId,
                callerSocketId: to,
            });
            if (!accepted) {
                socket.emit('call_error', { code: 'INVALID_CALL', message: 'Call is no longer available or unauthorized.' });
                return;
            }
            io.to(accepted.callerSocketId).emit('call_accepted', { signal, answererSocket: socket.id });
        });

        socket.on('ice_candidate', async ({ to, candidate } = {}) => {
            if (!candidate) return;
            const rl = await socketLimiter.consume('ice_candidate', { userId: socket.userId, socketId: socket.id });
            if (!rl.allowed) return;
            const target = await callRegistry.resolveAuthorizedRelay({ socketId: socket.id, to });
            if (!target) return;
            io.to(target).emit('ice_candidate', { candidate });
        });

        socket.on('renegotiate_offer', async ({ to, signal } = {}) => {
            if (!signal) return;
            const rl = await socketLimiter.consume('renegotiate_offer', { userId: socket.userId, socketId: socket.id });
            if (!rl.allowed) return;
            const target = await callRegistry.resolveAuthorizedRelay({ socketId: socket.id, to });
            if (!target) return;
            io.to(target).emit('renegotiate_offer', { signal });
        });

        socket.on('renegotiate_answer', async ({ to, signal } = {}) => {
            if (!signal) return;
            const target = await callRegistry.resolveAuthorizedRelay({ socketId: socket.id, to });
            if (!target) return;
            io.to(target).emit('renegotiate_answer', { signal });
        });

        socket.on('end_call', async ({ to } = {}) => {
            const ended = await callRegistry.endOrRejectCall({
                socketId: socket.id,
                userId: socket.userId,
                to,
            });
            if (!ended) return;
            io.to(ended.notifyTarget).emit('call_ended');
        });

        socket.on('recording_started', async ({ to } = {}) => {
            if (socket.userRole !== 'alumni') return;
            const target = await callRegistry.resolveAuthorizedRelay({ socketId: socket.id, to });
            if (!target) return;
            io.to(target).emit('recording_started');
        });

        socket.on('recording_stopped', async ({ to } = {}) => {
            if (socket.userRole !== 'alumni') return;
            const target = await callRegistry.resolveAuthorizedRelay({ socketId: socket.id, to });
            if (!target) return;
            io.to(target).emit('recording_stopped');
        });

        socket.on('disconnect', () => {
            decSocketConnections();
            socketLimiter.clearSocket(socket.id);
            callRegistry.cleanupOnDisconnect({ socketId: socket.id })
                .then((ended) => {
                    if (ended) io.to(ended.notifyTarget).emit('call_ended');
                })
                .catch(() => {});
            const scope = getPresenceScope(socket);
            const room = `college:${scope}`;
            presenceStore.removeConnection(userId, socket.id, scope)
                .then(({ wentOffline }) => {
                    if (wentOffline) {
                        io.to(room).emit('presence_delta', { userId, online: false });
                        logger.debug('Socket user went offline', { socketId: socket.id, userId });
                    }
                })
                .catch(() => {});
        });
    });

    io.presenceStore = presenceStore;
    io.emitOnlineUsers = emitOnlineUsers;
    io.cleanupResources = cleanupResources;
    return io;
};

initSocketManager.closeSocketAdapter = closeSocketAdapter;
initSocketManager.attachRedisAdapter = attachRedisAdapter;

module.exports = initSocketManager;
