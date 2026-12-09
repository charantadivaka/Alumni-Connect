'use strict';

const mockCreateAdapter = jest.fn(() => 'mock-redis-adapter');
jest.mock('@socket.io/redis-adapter', () => ({
    createAdapter: mockCreateAdapter,
}));

const mockState = {
    redisClient: { isDummy: true },
};
jest.mock('../../config/redis', () => ({
    getRedisClient: () => mockState.redisClient,
}));

const mockAdapterFn = jest.fn();
jest.mock('socket.io', () => ({
    Server: jest.fn().mockImplementation(() => ({
        use: jest.fn(),
        on: jest.fn(),
        emit: jest.fn(),
        to: jest.fn(() => ({ emit: jest.fn() })),
        adapter: mockAdapterFn,
    })),
}));

const initSocketManager = require('../../shared/events/socketManager');

describe('Socket.IO Redis Adapter Unit Suite', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockState.redisClient = { isDummy: true };
    });

    afterEach(async () => {
        await initSocketManager.closeSocketAdapter();
    });

    it('skips attaching Redis adapter when Redis client is dummy/disabled', () => {
        initSocketManager({});
        expect(mockCreateAdapter).not.toHaveBeenCalled();
        expect(mockAdapterFn).not.toHaveBeenCalled();
    });

    it('duplicates pub/sub Redis clients, attaches adapter, and quits cleanly on shutdown', async () => {
        const makeClient = () => ({
            on: jest.fn(),
            quit: jest.fn().mockResolvedValue('OK'),
        });
        const pubClient = makeClient();
        const subClient = makeClient();

        mockState.redisClient = {
            isDummy: false,
            duplicate: jest.fn().mockReturnValueOnce(pubClient).mockReturnValueOnce(subClient),
        };

        initSocketManager({});

        expect(mockState.redisClient.duplicate).toHaveBeenCalledTimes(2);
        expect(mockCreateAdapter).toHaveBeenCalledWith(pubClient, subClient);
        expect(mockAdapterFn).toHaveBeenCalledWith('mock-redis-adapter');
        expect(pubClient.on).toHaveBeenCalledWith('error', expect.any(Function));
        expect(subClient.on).toHaveBeenCalledWith('error', expect.any(Function));

        await initSocketManager.closeSocketAdapter();
        expect(pubClient.quit).toHaveBeenCalledTimes(1);
        expect(subClient.quit).toHaveBeenCalledTimes(1);
    });
});
