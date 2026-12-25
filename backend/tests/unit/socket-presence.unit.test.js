'use strict';

const mockState = {
    redisClient: { isDummy: true },
};

jest.mock('../../config/redis', () => ({
    getRedisClient: () => mockState.redisClient,
}));

const {
    ONLINE_USERS_KEY,
    USER_SOCKETS_PREFIX,
    createPresenceStore,
} = require('../../shared/events/presenceStore');

const makeInMemoryRedisSets = () => {
    const sets = new Map();
    const getSet = (key) => {
        if (!sets.has(key)) sets.set(key, new Set());
        return sets.get(key);
    };
    return {
        isDummy: false,
        sadd: jest.fn(async (key, val) => {
            const s = getSet(key);
            const before = s.size;
            s.add(val);
            return s.size - before;
        }),
        srem: jest.fn(async (key, val) => {
            const s = sets.get(key);
            if (!s) return 0;
            return s.delete(val) ? 1 : 0;
        }),
        scard: jest.fn(async (key) => (sets.get(key) ? sets.get(key).size : 0)),
        smembers: jest.fn(async (key) => (sets.get(key) ? [...sets.get(key)] : [])),
        del: jest.fn(async (key) => (sets.delete(key) ? 1 : 0)),
        expire: jest.fn(async () => 1),
    };
};

describe('Distributed Socket Presence Store Unit Suite', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockState.redisClient = { isDummy: true };
    });

    it('falls back to local Map when Redis is disabled and handles multi-tab sockets', async () => {
        const store = createPresenceStore();

        expect(await store.addConnection('u1', 'tab1')).toEqual(['u1']);
        expect(await store.addConnection('u1', 'tab2')).toEqual(['u1']);
        expect(await store.addConnection('u2', 'tab3')).toEqual(['u1', 'u2']);

        // Closing one tab leaves u1 online
        const firstClose = await store.removeConnection('u1', 'tab1');
        expect(firstClose).toEqual({ wentOffline: false, onlineUsers: ['u1', 'u2'] });

        // Closing last tab marks u1 offline
        const secondClose = await store.removeConnection('u1', 'tab2');
        expect(secondClose).toEqual({ wentOffline: true, onlineUsers: ['u2'] });
        expect(await store.getOnlineUsers()).toEqual(['u2']);
    });

    it('tracks presence in Redis Sets across multiple backend replicas', async () => {
        const sharedRedis = makeInMemoryRedisSets();
        mockState.redisClient = sharedRedis;

        const podA = createPresenceStore();
        const podB = createPresenceStore();

        await podA.addConnection('u1', 'podA-sock1');
        const usersFromPodB = await podB.addConnection('u1', 'podB-sock1');

        expect(usersFromPodB).toEqual(['u1']);
        expect(sharedRedis.sadd).toHaveBeenCalledWith(`${USER_SOCKETS_PREFIX}u1`, 'podA-sock1');
        expect(sharedRedis.sadd).toHaveBeenCalledWith(ONLINE_USERS_KEY, 'u1');

        // Pod A disconnects its socket -> u1 stays online because Pod B still holds podB-sock1
        const resA = await podA.removeConnection('u1', 'podA-sock1');
        expect(resA).toEqual({ wentOffline: false, onlineUsers: ['u1'] });

        // Pod B shuts down -> cleans up its owned connections and marks u1 offline
        await podB.cleanupOwnedConnections();
        expect(await podA.getOnlineUsers()).toEqual([]);
        expect(sharedRedis.del).toHaveBeenCalledWith(`${USER_SOCKETS_PREFIX}u1`);
    });

    it('H-04: isolates online_users per college scope in both local and Redis modes', async () => {
        const localStore = createPresenceStore();
        const a1 = await localStore.markSocketOnline('stuA', 'sockA', 'collegeA');
        const b1 = await localStore.markSocketOnline('stuB', 'sockB', 'collegeB');

        expect(a1).toEqual({ becameOnline: true, onlineUsers: ['stuA'] });
        expect(b1).toEqual({ becameOnline: true, onlineUsers: ['stuB'] });
        expect(await localStore.getOnlineUsers('collegeA')).toEqual(['stuA']);
        expect(await localStore.getOnlineUsers('collegeB')).toEqual(['stuB']);

        const remA = await localStore.removeConnection('stuA', 'sockA', 'collegeA');
        expect(remA).toEqual({ wentOffline: true, onlineUsers: [] });
        expect(await localStore.getOnlineUsers('collegeB')).toEqual(['stuB']);

        // Redis mode
        const sharedRedis = makeInMemoryRedisSets();
        mockState.redisClient = sharedRedis;
        const redisStore = createPresenceStore();

        await redisStore.markSocketOnline('stuA', 'rSockA', 'collegeA');
        await redisStore.markSocketOnline('stuB', 'rSockB', 'collegeB');

        expect(await redisStore.getOnlineUsers('collegeA')).toEqual(['stuA']);
        expect(await redisStore.getOnlineUsers('collegeB')).toEqual(['stuB']);

        await redisStore.cleanupOwnedConnections();
        expect(await redisStore.getOnlineUsers('collegeA')).toEqual([]);
        expect(await redisStore.getOnlineUsers('collegeB')).toEqual([]);
    });
});
