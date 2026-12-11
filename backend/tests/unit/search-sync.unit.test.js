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
    buildUserSearchDoc,
    buildJobSearchDoc,
} = require('../../shared/services/searchSync');
const { processSearchSyncJob } = require('../../shared/jobs/searchSync.worker');
const { reindexAll } = require('../../scripts/reindex-es');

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

    it('buildUserSearchDoc and buildJobSearchDoc normalize college references and optional fields', () => {
        const userDoc = buildUserSearchDoc({
            _id: 'u1',
            name: 'Grace Hopper',
            role: 'alumni',
            college: { _id: 'col_99', name: 'Yale' },
            skills: ['Compilers'],
            verificationStatus: 'Verified',
            isSuspended: false,
            mentorshipAvailability: 'Available',
            graduationYear: 2018,
            rating: 4.9,
        });
        expect(userDoc).toMatchObject({
            name: 'Grace Hopper',
            role: 'alumni',
            college: 'col_99',
            verificationStatus: 'Verified',
            isSuspended: false,
            mentorshipAvailability: 'Available',
            graduationYear: 2018,
            rating: 4.9,
        });

        const jobDoc = buildJobSearchDoc({
            title: 'Staff Engineer',
            company: 'Acme',
            description: 'Build systems',
        });
        expect(jobDoc).toMatchObject({
            title: 'Staff Engineer',
            company: 'Acme',
            jobType: 'Full-time',
            status: 'Active',
        });
    });

    it('reindexAll bulk-indexes non-admin users and jobs in batches', async () => {
        const fakeUsers = [
            { _id: 'u1', name: 'Alumni 1', role: 'alumni', college: 'c1', verificationStatus: 'Verified' },
            { _id: 'u2', name: 'Student 1', role: 'student', college: 'c1', verificationStatus: 'Pending' },
        ];
        const fakeJobs = [
            { _id: 'j1', title: 'Backend Dev', company: 'TechCo', description: 'Node', status: 'Active' },
        ];

        const makeCursorModel = (docs) => ({
            find: jest.fn().mockReturnValue({
                select: jest.fn().mockReturnValue({
                    lean: jest.fn().mockReturnValue({
                        cursor: async function* () {
                            for (const d of docs) yield d;
                        },
                    }),
                }),
            }),
        });

        const bulkEs = {
            bulk: jest.fn().mockResolvedValue({ errors: false, items: [] }),
        };

        const stats = await reindexAll({
            esClient: bulkEs,
            UserModel: makeCursorModel(fakeUsers),
            JobModel: makeCursorModel(fakeJobs),
            batchSize: 1,
        });

        expect(stats).toEqual({
            users: { indexed: 2, errors: 0, pruned: 0 },
            jobs: { indexed: 1, errors: 0, pruned: 0 },
        });
        expect(bulkEs.bulk).toHaveBeenCalledTimes(3);
    });
});
