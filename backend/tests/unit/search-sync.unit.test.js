'use strict';

const mockEsClient = {
    index: jest.fn(),
    delete: jest.fn(),
};
const mockState = {
    esClient: mockEsClient,
    queue: null,
};

jest.mock('../../config/elasticsearch', () => ({
    getEsClient: () => mockState.esClient,
}));

jest.mock('../../config/redis', () => ({
    redisClient: { isDummy: true },
    getRedisClient: () => ({ isDummy: true }),
}));

jest.mock('../../shared/jobs/searchSync.queue', () => ({
    get searchSyncQueue() {
        return mockState.queue;
    },
}));

const {
    syncToElasticsearch,
    removeFromElasticsearch,
    executeSyncToElasticsearch,
    executeRemoveFromElasticsearch,
} = require('../../shared/services/searchSync');
const { processSearchSyncJob } = require('../../shared/jobs/searchSync.worker');

describe('BullMQ Elasticsearch Sync Unit Suite', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockState.esClient = mockEsClient;
        mockState.queue = null;
    });

    it('enqueues UPSERT_DOC and DELETE_DOC jobs when SearchSyncQueue is active', async () => {
        mockState.queue = { add: jest.fn().mockResolvedValue({ id: 'job_1' }) };

        await syncToElasticsearch('users', 'user_123', { name: 'Ada' });
        await removeFromElasticsearch('jobs', 'job_456');

        expect(mockState.queue.add).toHaveBeenCalledWith('UPSERT_DOC', {
            index: 'users',
            id: 'user_123',
            body: { name: 'Ada' },
        });
        expect(mockState.queue.add).toHaveBeenCalledWith('DELETE_DOC', {
            index: 'jobs',
            id: 'job_456',
        });
        expect(mockEsClient.index).not.toHaveBeenCalled();
        expect(mockEsClient.delete).not.toHaveBeenCalled();
    });

    it('falls back to direct ES indexing/deletion when queue is unavailable or fails to enqueue', async () => {
        mockEsClient.index.mockResolvedValue({ result: 'created' });
        mockEsClient.delete.mockResolvedValue({ result: 'deleted' });

        // Queue unavailable
        await syncToElasticsearch('jobs', 'j1', { title: 'SWE' });
        expect(mockEsClient.index).toHaveBeenCalledWith({
            index: 'jobs',
            id: 'j1',
            document: { title: 'SWE' },
        });

        // Queue throws on add -> still falls back safely
        mockState.queue = { add: jest.fn().mockRejectedValue(new Error('Redis timeout')) };
        await removeFromElasticsearch('jobs', 'j1');
        expect(mockEsClient.delete).toHaveBeenCalledWith({
            index: 'jobs',
            id: 'j1',
        });
    });

    it('strict worker execution throws when ES is disconnected so BullMQ retries, and ignores 404 on delete', async () => {
        mockState.esClient = null;

        await expect(
            processSearchSyncJob({
                id: '1',
                name: 'UPSERT_DOC',
                data: { index: 'users', id: 'u1', body: { name: 'Test' } },
            })
        ).rejects.toThrow(/not connected/i);

        // Non-strict direct call returns false without crashing
        await expect(executeSyncToElasticsearch('users', 'u1', { name: 'Test' })).resolves.toBe(false);

        // 404 on delete is treated as idempotent success
        mockState.esClient = mockEsClient;
        mockEsClient.delete.mockRejectedValueOnce({ meta: { statusCode: 404 }, message: 'Not Found' });
        await expect(executeRemoveFromElasticsearch('jobs', 'missing', { strict: true })).resolves.toBe(true);
    });
});
