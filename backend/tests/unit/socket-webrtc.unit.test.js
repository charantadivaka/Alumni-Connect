'use strict';

const mongoose = require('mongoose');

jest.mock('../../models/User');
jest.mock('../../models/Connection');
jest.mock('../../models/Mentorship');
jest.mock('../../models/MockInterview');

let mockRedisClient = { isDummy: true };
jest.mock('../../config/redis', () => ({
    getRedisClient: () => mockRedisClient,
}));

const mockIoInstances = [];
jest.mock('socket.io', () => {
    const EventEmitter = require('events');
    return {
        Server: jest.fn().mockImplementation(() => {
            const io = new EventEmitter();
            io._middlewares = [];
            io.use = jest.fn((fn) => io._middlewares.push(fn));
            io.to = jest.fn(() => ({ emit: jest.fn() }));
            io.emit = jest.fn();
            mockIoInstances.push(io);
            return io;
        }),
    };
});

const User = require('../../models/User');
const Connection = require('../../models/Connection');
const Mentorship = require('../../models/Mentorship');
const MockInterview = require('../../models/MockInterview');
const { authorizeWebRTCCall, createCallRegistry } = require('../../shared/events/webrtcAuth');
const { createSocketRateLimiter } = require('../../shared/middleware/socketRateLimiter');
const initSocketManager = require('../../shared/events/socketManager');

const leanChain = (value) => ({
    select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue(value),
    }),
});

describe('WebRTC Authorization, Call Registry & Socket Rate Limiter', () => {
    const callerId = new mongoose.Types.ObjectId().toString();
    const targetId = new mongoose.Types.ObjectId().toString();
    const sessionId = new mongoose.Types.ObjectId().toString();

    beforeEach(() => {
        jest.clearAllMocks();
        mockRedisClient = { isDummy: true };
        mockIoInstances.length = 0;
    });

    describe('authorizeWebRTCCall', () => {
        it('rejects invalid recipient IDs and self-calls', async () => {
            const invalid = await authorizeWebRTCCall({ callerId, targetUserId: 'bad-id' });
            expect(invalid).toMatchObject({ authorized: false, code: 'INVALID_TARGET' });

            const selfCall = await authorizeWebRTCCall({ callerId, targetUserId: callerId });
            expect(selfCall).toMatchObject({ authorized: false, code: 'INVALID_TARGET' });
        });

        it('rejects suspended or blocked users', async () => {
            User.findById
                .mockReturnValueOnce(leanChain({ _id: callerId, blockedUsers: [], isSuspended: false }))
                .mockReturnValueOnce(leanChain({ _id: targetId, blockedUsers: [], isSuspended: true }));

            const suspended = await authorizeWebRTCCall({ callerId, targetUserId: targetId });
            expect(suspended).toMatchObject({ authorized: false, code: 'USER_UNAVAILABLE' });

            User.findById
                .mockReturnValueOnce(leanChain({ _id: callerId, blockedUsers: [], isSuspended: false }))
                .mockReturnValueOnce(leanChain({ _id: targetId, blockedUsers: [callerId], isSuspended: false }));

            const blocked = await authorizeWebRTCCall({ callerId, targetUserId: targetId });
            expect(blocked).toMatchObject({ authorized: false, code: 'CALL_BLOCKED' });
        });

        it('requires an Accepted Connection when no sessionId is provided', async () => {
            User.findById
                .mockReturnValueOnce(leanChain({ _id: callerId, blockedUsers: [], isSuspended: false }))
                .mockReturnValueOnce(leanChain({ _id: targetId, blockedUsers: [], isSuspended: false }));
            Connection.findOne.mockReturnValueOnce(leanChain(null));

            const denied = await authorizeWebRTCCall({ callerId, targetUserId: targetId });
            expect(denied).toMatchObject({ authorized: false, code: 'NOT_CONNECTED' });

            User.findById
                .mockReturnValueOnce(leanChain({ _id: callerId, blockedUsers: [], isSuspended: false }))
                .mockReturnValueOnce(leanChain({ _id: targetId, blockedUsers: [], isSuspended: false }));
            Connection.findOne.mockReturnValueOnce(leanChain({ _id: 'conn1' }));

            const allowed = await authorizeWebRTCCall({ callerId, targetUserId: targetId });
            expect(allowed).toEqual({ authorized: true });
        });

        it('verifies Accepted Mentorship and MockInterview sessions when sessionId is provided', async () => {
            User.findById
                .mockReturnValueOnce(leanChain({ _id: callerId, blockedUsers: [], isSuspended: false }))
                .mockReturnValueOnce(leanChain({ _id: targetId, blockedUsers: [], isSuspended: false }));
            Mentorship.findOne.mockReturnValueOnce(leanChain(null));

            const unaccepted = await authorizeWebRTCCall({
                callerId,
                targetUserId: targetId,
                sessionId,
                sessionType: 'mentorship',
            });
            expect(unaccepted).toMatchObject({ authorized: false, code: 'SESSION_NOT_ACCEPTED' });

            User.findById
                .mockReturnValueOnce(leanChain({ _id: callerId, blockedUsers: [], isSuspended: false }))
                .mockReturnValueOnce(leanChain({ _id: targetId, blockedUsers: [], isSuspended: false }));
            MockInterview.findOne.mockReturnValueOnce(leanChain({ _id: sessionId }));

            const accepted = await authorizeWebRTCCall({
                callerId,
                targetUserId: targetId,
                sessionId,
                sessionType: 'interview',
            });
            expect(accepted).toEqual({ authorized: true });
        });
    });

    describe('createCallRegistry', () => {
        it('binds caller and callee sockets, blocks duplicate accepts, and authorizes relays', async () => {
            const registry = createCallRegistry();

            expect(await registry.registerOutgoingCall({
                callerSocketId: 'sock-a',
                callerUserId: callerId,
                calleeUserId: targetId,
            })).toBe(true);

            // Cannot start a second simultaneous call from the same socket
            expect(await registry.registerOutgoingCall({
                callerSocketId: 'sock-a',
                callerUserId: callerId,
                calleeUserId: targetId,
            })).toBe(false);

            // ICE candidate during ringing routes to callee userId, not arbitrary users
            expect(await registry.resolveAuthorizedRelay({ socketId: 'sock-a', to: targetId })).toBe(targetId);
            expect(await registry.resolveAuthorizedRelay({ socketId: 'sock-a', to: 'stranger-id' })).toBeNull();

            // Callee accepts on tab 1
            const accepted = await registry.acceptIncomingCall({
                calleeSocketId: 'sock-b1',
                calleeUserId: targetId,
                callerSocketId: 'sock-a',
            });
            expect(accepted).toEqual({ callerSocketId: 'sock-a', callerUserId: callerId });

            // Tab 2 cannot steal or re-accept the same call
            expect(await registry.acceptIncomingCall({
                calleeSocketId: 'sock-b2',
                calleeUserId: targetId,
                callerSocketId: 'sock-a',
            })).toBeNull();

            // Active relay routes strictly to paired socket
            expect(await registry.resolveAuthorizedRelay({ socketId: 'sock-a', to: 'sock-b1' })).toBe('sock-b1');
            expect(await registry.resolveAuthorizedRelay({ socketId: 'sock-b1', to: 'sock-a' })).toBe('sock-a');
            expect(await registry.resolveAuthorizedRelay({ socketId: 'sock-b1', to: 'sock-x' })).toBeNull();

            // Disconnect cleans up both sides and returns peer to notify
            expect(await registry.cleanupOnDisconnect({ socketId: 'sock-a' })).toEqual({ notifyTarget: 'sock-b1' });
            expect(await registry.resolveAuthorizedRelay({ socketId: 'sock-b1', to: 'sock-a' })).toBeNull();
        });

        it('handles busy-rejection without disturbing another active call', async () => {
            const registry = createCallRegistry();
            const thirdUser = new mongoose.Types.ObjectId().toString();

            // Active call between sock-b1 (targetId) and sock-c (thirdUser)
            await registry.registerOutgoingCall({ callerSocketId: 'sock-c', callerUserId: thirdUser, calleeUserId: targetId });
            await registry.acceptIncomingCall({ calleeSocketId: 'sock-b1', calleeUserId: targetId, callerSocketId: 'sock-c' });

            // Incoming call from sock-a (callerId) to targetId
            await registry.registerOutgoingCall({ callerSocketId: 'sock-a', callerUserId: callerId, calleeUserId: targetId });

            // Busy tab sock-b1 rejects sock-a
            const rejected = await registry.endOrRejectCall({ socketId: 'sock-b1', userId: targetId, to: 'sock-a' });
            expect(rejected).toEqual({ notifyTarget: 'sock-a' });

            // Active call with sock-c remains intact
            expect(await registry.resolveAuthorizedRelay({ socketId: 'sock-b1', to: 'sock-c' })).toBe('sock-c');
        });
    });

    describe('createSocketRateLimiter', () => {
        it('enforces local limits and isolates keys by scope', async () => {
            const limiter = createSocketRateLimiter({
                call_user: { max: 2, windowMs: 60000, scope: 'user' },
                ice_candidate: { max: 2, windowMs: 60000, scope: 'socket' },
            });

            expect((await limiter.consume('call_user', { userId: 'u1', socketId: 's1' })).allowed).toBe(true);
            expect((await limiter.consume('call_user', { userId: 'u1', socketId: 's2' })).allowed).toBe(true);

            const blocked = await limiter.consume('call_user', { userId: 'u1', socketId: 's3' });
            expect(blocked.allowed).toBe(false);
            expect(blocked.retryAfterMs).toBeGreaterThan(0);

            // Different user is unaffected
            expect((await limiter.consume('call_user', { userId: 'u2', socketId: 's4' })).allowed).toBe(true);

            // Socket-scoped clearSocket resets local hits for that socket
            expect((await limiter.consume('ice_candidate', { userId: 'u1', socketId: 's1' })).allowed).toBe(true);
            expect((await limiter.consume('ice_candidate', { userId: 'u1', socketId: 's1' })).allowed).toBe(true);
            expect((await limiter.consume('ice_candidate', { userId: 'u1', socketId: 's1' })).allowed).toBe(false);
            limiter.clearSocket('s1');
            expect((await limiter.consume('ice_candidate', { userId: 'u1', socketId: 's1' })).allowed).toBe(true);
        });

        it('uses Redis when available and falls back locally if Redis errors', async () => {
            mockRedisClient = {
                isDummy: false,
                incr: jest.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(6),
                pttl: jest.fn().mockResolvedValue(50000),
                pexpire: jest.fn().mockResolvedValue(1),
            };

            const limiter = createSocketRateLimiter({
                call_user: { max: 5, windowMs: 60000, scope: 'user' },
            });

            expect((await limiter.consume('call_user', { userId: 'u1', socketId: 's1' })).allowed).toBe(true);
            expect((await limiter.consume('call_user', { userId: 'u1', socketId: 's1' })).allowed).toBe(false);

            // Redis throws -> local fallback still works cleanly
            mockRedisClient.incr.mockRejectedValueOnce(new Error('Redis down'));
            expect((await limiter.consume('call_user', { userId: 'u1', socketId: 's1' })).allowed).toBe(true);
        });
    });

    describe('socketManager WebRTC integration', () => {
        it('rejects unauthorized call_user, rate-limits floods, and relays authorized signaling', async () => {
            const EventEmitter = require('events');
            const io = initSocketManager({});
            const roomEmits = {};
            io.to = jest.fn((target) => {
                if (!roomEmits[target]) {
                    roomEmits[target] = { emit: jest.fn() };
                }
                return roomEmits[target];
            });

            const createFakeSocket = (id, userId, role) => {
                const s = new EventEmitter();
                s.id = id;
                s.userId = userId;
                s.userRole = role;
                s.userName = `User-${userId.slice(-4)}`;
                s.join = jest.fn();
                const origEmit = s.emit.bind(s);
                s.outgoing = [];
                s.emit = (ev, payload) => {
                    s.outgoing.push({ ev, payload });
                    return origEmit(ev, payload);
                };
                return s;
            };

            const callerSocket = createFakeSocket('sock-caller', callerId, 'alumni');
            const calleeSocket = createFakeSocket('sock-callee', targetId, 'student');

            for (const listener of io.rawListeners('connection')) {
                listener(callerSocket);
                listener(calleeSocket);
            }

            // 1. Unauthorized ice_candidate without active call is ignored
            await callerSocket.listeners('ice_candidate')[0]({ to: targetId, candidate: { cand: 'x' } });
            expect(roomEmits[targetId]).toBeUndefined();

            // 2. Unauthorized call_user emits call_error
            User.findById
                .mockReturnValueOnce(leanChain({ _id: callerId, blockedUsers: [], isSuspended: false }))
                .mockReturnValueOnce(leanChain({ _id: targetId, blockedUsers: [], isSuspended: false }));
            Connection.findOne.mockReturnValueOnce(leanChain(null));

            await callerSocket.listeners('call_user')[0]({
                userToCall: targetId,
                signal: { type: 'offer' },
            });
            expect(callerSocket.outgoing.some((m) => m.ev === 'call_error' && m.payload.code === 'NOT_CONNECTED')).toBe(true);

            // 3. Authorized call_user relays incoming_call and allows answer + ice_candidate
            User.findById
                .mockReturnValueOnce(leanChain({ _id: callerId, blockedUsers: [], isSuspended: false }))
                .mockReturnValueOnce(leanChain({ _id: targetId, blockedUsers: [], isSuspended: false }));
            Connection.findOne.mockReturnValueOnce(leanChain({ _id: 'conn-ok' }));

            await callerSocket.listeners('call_user')[0]({
                userToCall: targetId,
                signal: { type: 'offer' },
            });
            expect(roomEmits[targetId].emit).toHaveBeenCalledWith(
                'incoming_call',
                expect.objectContaining({ from: callerId, callerSocket: 'sock-caller' })
            );

            await calleeSocket.listeners('answer_call')[0]({ to: 'sock-caller', signal: { type: 'answer' } });
            expect(roomEmits['sock-caller'].emit).toHaveBeenCalledWith(
                'call_accepted',
                expect.objectContaining({ answererSocket: 'sock-callee' })
            );

            await calleeSocket.listeners('ice_candidate')[0]({ to: 'sock-caller', candidate: { cand: 'y' } });
            expect(roomEmits['sock-caller'].emit).toHaveBeenCalledWith('ice_candidate', { candidate: { cand: 'y' } });

            // 4. Rate limit kicks in after 5 call_user attempts
            for (let i = 0; i < 4; i++) {
                User.findById
                    .mockReturnValueOnce(leanChain({ _id: callerId, blockedUsers: [], isSuspended: false }))
                    .mockReturnValueOnce(leanChain({ _id: targetId, blockedUsers: [], isSuspended: false }));
                Connection.findOne.mockReturnValueOnce(leanChain(null));
                await callerSocket.listeners('call_user')[0]({
                    userToCall: targetId,
                    signal: { type: 'offer' },
                });
            }
            const rateLimited = callerSocket.outgoing.filter((m) => m.ev === 'call_error' && m.payload.code === 'RATE_LIMITED');
            expect(rateLimited.length).toBe(1);
        });
    });
});
