'use strict';

const mongoose = require('mongoose');

describe('Task 5.2 Distributed WebRTC, Delta Presence & Analytics $facet Unit Suite (MED-03, MED-09)', () => {
    afterEach(() => {
        jest.resetModules();
        jest.clearAllMocks();
        jest.restoreAllMocks();
    });

    it('callRegistry distributes WebRTC peer state across separate instances via Redis (MED-03)', async () => {
        const kv = new Map();
        const hashes = new Map();
        const sharedRedis = {
            isDummy: false,
            get: jest.fn(async (k) => (kv.has(k) ? kv.get(k) : null)),
            set: jest.fn(async (k, v, _ex, _ttl, mode) => {
                if (mode === 'NX' && kv.has(k)) return null;
                kv.set(k, v);
                return 'OK';
            }),
            del: jest.fn(async (k) => (kv.delete(k) ? 1 : 0)),
            hset: jest.fn(async (k, f, v) => {
                if (!hashes.has(k)) hashes.set(k, new Map());
                hashes.get(k).set(f, v);
                return 1;
            }),
            hget: jest.fn(async (k, f) => hashes.get(k)?.get(f) ?? null),
            hdel: jest.fn(async (k, f) => (hashes.get(k)?.delete(f) ? 1 : 0)),
            hgetall: jest.fn(async (k) => Object.fromEntries(hashes.get(k)?.entries() || [])),
            expire: jest.fn(async () => 1),
        };

        jest.doMock('../../config/redis', () => ({ getRedisClient: () => sharedRedis }));
        const { createCallRegistry } = require('../../shared/events/webrtcAuth');

        const podA = createCallRegistry();
        const podB = createCallRegistry();

        const callerId = new mongoose.Types.ObjectId().toString();
        const calleeId = new mongoose.Types.ObjectId().toString();

        expect(await podA.registerOutgoingCall({
            callerSocketId: 'sock-podA',
            callerUserId: callerId,
            calleeUserId: calleeId,
        })).toBe(true);

        // Pod B accepts incoming call initiated on Pod A
        const accepted = await podB.acceptIncomingCall({
            calleeSocketId: 'sock-podB',
            calleeUserId: calleeId,
            callerSocketId: 'sock-podA',
        });
        expect(accepted).toEqual({ callerSocketId: 'sock-podA', callerUserId: callerId });

        // Both pods authorize ICE relays symmetrically
        expect(await podA.resolveAuthorizedRelay({ socketId: 'sock-podA', to: 'sock-podB' })).toBe('sock-podB');
        expect(await podB.resolveAuthorizedRelay({ socketId: 'sock-podB', to: 'sock-podA' })).toBe('sock-podA');

        // Pod B disconnect clears both sides and notifies Pod A socket
        expect(await podB.cleanupOnDisconnect({ socketId: 'sock-podB' })).toEqual({ notifyTarget: 'sock-podA' });
        expect(await podA.resolveAuthorizedRelay({ socketId: 'sock-podA', to: 'sock-podB' })).toBeNull();
    });

    it('presenceStore tracks becameOnline deltas and pruneStaleOnlineUsers clears ghost entries (MED-03)', async () => {
        const sets = new Map([
            ['presence:online_users', new Set(['ghost-user'])],
        ]);
        const sharedRedis = {
            isDummy: false,
            sadd: jest.fn(async (k, v) => {
                if (!sets.has(k)) sets.set(k, new Set());
                const before = sets.get(k).size;
                sets.get(k).add(v);
                return sets.get(k).size - before;
            }),
            srem: jest.fn(async (k, v) => (sets.get(k)?.delete(v) ? 1 : 0)),
            scard: jest.fn(async (k) => sets.get(k)?.size || 0),
            smembers: jest.fn(async (k) => [...(sets.get(k) || [])]),
            del: jest.fn(async (k) => (sets.delete(k) ? 1 : 0)),
            expire: jest.fn(async () => 1),
        };
        jest.doMock('../../config/redis', () => ({ getRedisClient: () => sharedRedis }));
        const { createPresenceStore } = require('../../shared/events/presenceStore');

        const store = createPresenceStore();
        const firstTab = await store.markSocketOnline('real-user', 'sock-1');
        const secondTab = await store.markSocketOnline('real-user', 'sock-2');
        expect(firstTab.becameOnline).toBe(true);
        expect(secondTab.becameOnline).toBe(false);

        const pruned = await store.pruneStaleOnlineUsers();
        expect(pruned).toEqual(['ghost-user']);
        expect(await store.getOnlineUsers()).toEqual(['real-user']);
    });

    it('socketManager blocks expired college handshakes, guards typing, and removes eventBus listeners on close (MED-03)', async () => {
        const EventEmitter = require('events');
        jest.doMock('socket.io', () => ({
            Server: jest.fn().mockImplementation(() => {
                const io = new EventEmitter();
                io._middlewares = [];
                io.use = (fn) => io._middlewares.push(fn);
                io.to = jest.fn(() => ({ emit: jest.fn() }));
                io.emit = jest.fn();
                io.close = jest.fn((cb) => cb?.());
                return io;
            }),
        }));
        jest.doMock('../../config/redis', () => ({ getRedisClient: () => ({ isDummy: true }) }));
        jest.doMock('jsonwebtoken', () => ({ verify: () => ({ id: 'u-expired' }) }));

        const userFind = jest.fn().mockReturnValue({
            select: jest.fn().mockResolvedValue({
                _id: 'u-expired',
                role: 'student',
                name: 'Expired User',
                college: 'col-expired',
                isSuspended: false,
            }),
        });
        const collegeFind = jest.fn().mockReturnValue({
            select: jest.fn().mockReturnValue({
                lean: jest.fn().mockResolvedValue({
                    isActive: true,
                    subscriptionStatus: 'Expired',
                }),
            }),
        });

        jest.doMock('../../models/User', () => ({ findById: userFind }));
        jest.doMock('../../models/College', () => ({ findById: collegeFind }));

        const eventBus = require('../../shared/events/eventBus');
        const beforeListeners = eventBus.listenerCount('send_notification');
        const initSocketManager = require('../../shared/events/socketManager');

        const io = initSocketManager({});
        expect(eventBus.listenerCount('send_notification')).toBe(beforeListeners + 1);

        const nextFn = jest.fn();
        await io._middlewares[0]({ handshake: { auth: { token: 'tok' }, headers: {} } }, nextFn);
        expect(nextFn).toHaveBeenCalledWith(expect.objectContaining({
            message: 'Unauthorized: college subscription inactive',
        }));

        await new Promise((resolve) => io.close(resolve));
        expect(eventBus.listenerCount('send_notification')).toBe(beforeListeners);
    });

    it('admin.service getAnalytics uses $facet aggregations and admin.routes caches /growth (MED-09)', async () => {
        jest.doMock('../../config/redis', () => ({
            invalidatePattern: jest.fn().mockResolvedValue(null),
            cacheMiddleware: jest.fn((ttl) => (_req, _res, next) => next?.(ttl)),
        }));
        const mockCount = jest.fn().mockResolvedValue(3);
        const mockAgg = (obj) => jest.fn().mockResolvedValue([obj]);

        jest.doMock('../../models/User', () => ({
            aggregate: mockAgg({
                total: [{ n: 20 }],
                students: [{ n: 12 }],
                alumni: [{ n: 8 }],
                pendingVerifications: [{ n: 2 }],
                recentRegistrations: [{ n: 5 }],
                reportedUsers: [{ n: 1 }],
            }),
        }));
        jest.doMock('../../models/Job', () => ({
            aggregate: mockAgg({
                active: [{ n: 4 }],
                approachingDeadline: [{ n: 1 }],
                postedThisMonth: [{ n: 2 }],
            }),
        }));
        jest.doMock('../../models/Mentorship', () => ({
            aggregate: mockAgg({ total: [{ n: 10 }], completed: [{ n: 6 }], accepted: [{ n: 3 }] }),
        }));
        jest.doMock('../../models/MockInterview', () => ({
            aggregate: mockAgg({ total: [{ n: 5 }], completed: [{ n: 2 }] }),
        }));
        jest.doMock('../../models/Forum', () => ({
            aggregate: mockAgg({ total: [{ n: 9 }], reported: [{ n: 1 }] }),
        }));
        jest.doMock('../../models/College', () => ({
            aggregate: mockAgg({ total: [{ n: 4 }], expiring: [{ n: 1 }] }),
        }));
        jest.doMock('../../models/JobApplication', () => ({ countDocuments: jest.fn().mockResolvedValue(10) }));
        jest.doMock('../../models/Story', () => ({ countDocuments: mockCount }));
        jest.doMock('../../models/Event', () => ({ countDocuments: mockCount }));
        jest.doMock('../../models/Connection', () => ({ countDocuments: mockCount }));
        jest.doMock('../../models/Referral', () => ({ countDocuments: mockCount }));

        const adminService = require('../../modules/admin/admin.service');
        const result = await adminService.getAnalytics();

        expect(result).toMatchObject({
            totalUsers: 20,
            totalStudents: 12,
            totalAlumni: 8,
            totalJobs: 4,
            totalJobApplications: 10,
            expiringColleges: 1,
            averageApplicationsPerJob: 2.5,
        });

        const { cacheMiddleware } = require('../../config/redis');
        require('../../modules/admin/admin.routes');
        expect(cacheMiddleware).toHaveBeenCalledWith(300);
    });

    it('H-04: socketManager rejects unpersisted send_message and scopes presence_delta to college room', async () => {
        const EventEmitter = require('events');
        const roomEmits = {};
        jest.doMock('socket.io', () => ({
            Server: jest.fn().mockImplementation(() => {
                const io = new EventEmitter();
                io._middlewares = [];
                io.use = (fn) => io._middlewares.push(fn);
                io.to = jest.fn((room) => {
                    if (!roomEmits[room]) roomEmits[room] = { emit: jest.fn() };
                    return roomEmits[room];
                });
                io.emit = jest.fn();
                io.close = jest.fn((cb) => cb?.());
                return io;
            }),
        }));
        jest.doMock('../../config/redis', () => ({ getRedisClient: () => ({ isDummy: true }) }));

        const senderId = new mongoose.Types.ObjectId().toString();
        const receiverId = new mongoose.Types.ObjectId().toString();
        const msgId = new mongoose.Types.ObjectId().toString();

        jest.doMock('../../models/Connection', () => ({
            findOne: jest.fn().mockResolvedValue({ _id: 'conn1' }),
        }));
        jest.doMock('../../models/User', () => ({
            findById: jest.fn((id) => ({
                select: jest.fn().mockResolvedValue({
                    _id: id,
                    blockedUsers: [],
                    isSuspended: false,
                }),
            })),
        }));
        const mockMessageFindOne = jest.fn();
        jest.doMock('../../models/Message', () => ({
            findOne: mockMessageFindOne,
        }));

        const initSocketManager = require('../../shared/events/socketManager');
        const io = initSocketManager({});

        const socket = new EventEmitter();
        socket.id = 'sock-1';
        socket.userId = senderId;
        socket.userRole = 'student';
        socket.userName = 'Alice';
        socket.userCollegeId = 'col-A';
        socket.join = jest.fn();
        socket.outgoing = [];
        socket.emit = (ev, payload) => {
            socket.outgoing.push({ ev, payload });
        };

        for (const listener of io.rawListeners('connection')) {
            listener(socket);
        }
        await new Promise((r) => setImmediate(r));

        expect(socket.join).toHaveBeenCalledWith('college:col-A');
        expect(roomEmits['college:col-A'].emit).toHaveBeenCalledWith('presence_delta', {
            userId: senderId,
            online: true,
        });
        expect(io.emit).not.toHaveBeenCalledWith('presence_delta', expect.anything());

        // 1. Omitted messageId -> rejected with MESSAGE_NOT_PERSISTED
        await socket.listeners('send_message')[0]({ receiverId, text: 'spoofed raw text' });
        expect(socket.outgoing.some((m) => m.ev === 'message_error' && m.payload.code === 'MESSAGE_NOT_PERSISTED')).toBe(true);
        expect(roomEmits[receiverId]).toBeUndefined();

        // 2. Nonexistent messageId -> rejected with MESSAGE_NOT_FOUND
        mockMessageFindOne.mockReturnValueOnce({
            populate: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(null) }),
        });
        await socket.listeners('send_message')[0]({ receiverId, messageId: msgId, text: 'spoofed' });
        expect(socket.outgoing.some((m) => m.ev === 'message_error' && m.payload.code === 'MESSAGE_NOT_FOUND')).toBe(true);
        expect(roomEmits[receiverId]).toBeUndefined();

        // 3. Valid persisted messageId -> relays DB record text, ignoring raw client text
        mockMessageFindOne.mockReturnValueOnce({
            populate: jest.fn().mockReturnValue({
                lean: jest.fn().mockResolvedValue({
                    _id: msgId,
                    text: 'persisted db text',
                    createdAt: new Date('2026-01-01T00:00:00Z'),
                }),
            }),
        });
        await socket.listeners('send_message')[0]({ receiverId, messageId: msgId, text: 'tampered text' });
        expect(roomEmits[receiverId].emit).toHaveBeenCalledWith(
            'receive_message',
            expect.objectContaining({ _id: msgId, text: 'persisted db text' })
        );

        await new Promise((resolve) => io.close(resolve));
    });
});
