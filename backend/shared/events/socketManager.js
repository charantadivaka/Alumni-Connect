'use strict';

const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const eventBus = require('./eventBus');
const User = require('../../models/User');
const Connection = require('../../models/Connection');
const { jwt: jwtConfig, server: serverConfig } = require('../config');

/** Extract a named cookie from a raw Cookie header string. */
const parseCookie = (cookieHeader, name) => {
    if (!cookieHeader || typeof cookieHeader !== 'string') return null;
    for (const part of cookieHeader.split(';')) {
        const [k, ...rest] = part.trim().split('=');
        if (k === name) return decodeURIComponent(rest.join('='));
    }
    return null;
};

const initSocketManager = (server) => {
    const io = new Server(server, {
        cors: {
            origin: [
                serverConfig.clientUrl,
                'http://127.0.0.1:5173',
            ],
            methods: ['GET', 'POST'],
            credentials: true,
        },
    });

    const onlineUsers = new Map(); // userId -> Set<socketId>

    const emitOnlineUsers = () => {
        io.emit('online_users', [...onlineUsers.keys()]);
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

            const secret = jwtConfig.secret || process.env.JWT_SECRET;
            const decoded = jwt.verify(token, secret);
            const user = await User.findById(decoded.id).select('_id role name isSuspended passwordChangedAt');
            if (!user || user.isSuspended) {
                return next(new Error('Unauthorized: user invalid or suspended'));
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
            next();
        } catch (err) {
            next(new Error('Unauthorized: invalid or expired token'));
        }
    });

    // Listen to internal events from other modules
    eventBus.on('send_notification', ({ userId, notification }) => {
        io.to(userId.toString()).emit('new_notification', notification);
    });

    io.on('connection', (socket) => {
        const userId = socket.userId;
        console.log(`⚡ Socket connected: ${socket.id} (user ${userId})`);

        // Automatically bind the socket to the verified user's room & online set
        if (!onlineUsers.has(userId)) onlineUsers.set(userId, new Set());
        onlineUsers.get(userId).add(socket.id);
        socket.join(userId);
        emitOnlineUsers();

        // Keep user_online for backward compatibility with frontend, but ignore client-supplied ID
        socket.on('user_online', () => {
            if (!onlineUsers.has(userId)) onlineUsers.set(userId, new Set());
            onlineUsers.get(userId).add(socket.id);
            socket.join(userId);
            emitOnlineUsers();
        });

        socket.on('send_message', async ({ receiverId, text, senderName }) => {
            try {
                if (!receiverId || typeof receiverId !== 'string') return;
                const senderId = socket.userId;

                const [connection, sender, receiver] = await Promise.all([
                    Connection.findOne({
                        $or: [
                            { sender: senderId, receiver: receiverId },
                            { sender: receiverId, receiver: senderId }
                        ],
                        status: 'Accepted'
                    }),
                    User.findById(senderId).select('blockedUsers'),
                    User.findById(receiverId).select('blockedUsers isSuspended'),
                ]);

                if (!connection || !receiver || receiver.isSuspended) {
                    console.log(`[Socket] Blocked send_message from ${senderId} to ${receiverId} - not connected or invalid receiver.`);
                    return;
                }

                const isBlocked =
                    sender?.blockedUsers?.some(id => id.toString() === receiverId) ||
                    receiver.blockedUsers?.some(id => id.toString() === senderId);
                if (isBlocked) return;

                const payload = {
                    senderId,
                    receiverId,
                    text,
                    senderName: socket.userName || senderName,
                    timestamp: new Date().toISOString(),
                };
                io.to(receiverId).emit('receive_message', payload);
                socket.emit('message_sent', payload);
            } catch (error) {
                console.error('[Socket Error] send_message:', error);
            }
        });

        socket.on('typing', ({ receiverId }) => {
            if (!receiverId) return;
            io.to(receiverId.toString()).emit('user_typing', { senderId: socket.userId });
        });

        socket.on('stop_typing', ({ receiverId }) => {
            if (!receiverId) return;
            io.to(receiverId.toString()).emit('user_stop_typing', { senderId: socket.userId });
        });

        socket.on('call_user', ({ userToCall, signal, callerName, sessionId, sessionType }) => {
            if (!userToCall) return;
            io.to(userToCall.toString()).emit('incoming_call', {
                signal,
                from: socket.userId,
                callerSocket: socket.id,
                callerName: socket.userName || callerName,
                sessionId,
                sessionType,
            });
        });

        socket.on('answer_call', ({ to, signal }) => {
            if (!to) return;
            io.to(to.toString()).emit('call_accepted', { signal, answererSocket: socket.id });
        });

        socket.on('ice_candidate', ({ to, candidate }) => {
            if (!to) return;
            io.to(to.toString()).emit('ice_candidate', { candidate });
        });

        socket.on('renegotiate_offer', ({ to, signal }) => {
            if (!to) return;
            io.to(to.toString()).emit('renegotiate_offer', { signal });
        });

        socket.on('renegotiate_answer', ({ to, signal }) => {
            if (!to) return;
            io.to(to.toString()).emit('renegotiate_answer', { signal });
        });

        socket.on('end_call', ({ to }) => {
            if (!to) return;
            io.to(to.toString()).emit('call_ended');
        });

        socket.on('recording_started', ({ to }) => {
            if (!to) return;
            io.to(to.toString()).emit('recording_started');
        });

        socket.on('recording_stopped', ({ to }) => {
            if (!to) return;
            io.to(to.toString()).emit('recording_stopped');
        });

        socket.on('disconnect', () => {
            const sockets = onlineUsers.get(userId);
            if (sockets) {
                sockets.delete(socket.id);
                if (sockets.size === 0) {
                    onlineUsers.delete(userId);
                    emitOnlineUsers();
                    console.log(`❌ ${userId} offline`);
                }
            }
        });
    });

    return io;
};

module.exports = initSocketManager;
