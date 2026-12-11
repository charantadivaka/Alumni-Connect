'use strict';

describe('Task 6.1 Code Quality, Badge Label, Notifications & Reindex Unit Suite (LOW-04, LOW-05)', () => {
    afterEach(() => {
        jest.resetModules();
        jest.clearAllMocks();
        jest.restoreAllMocks();
    });

    it('badgeService.awardBadge includes human-readable label in User.badges[] (LOW-04)', async () => {
        const updateOne = jest.fn().mockResolvedValue({ modifiedCount: 1 });
        jest.doMock('../../models/User', () => ({ updateOne }));
        jest.doMock('../../models/Mentorship', () => ({ countDocuments: jest.fn() }));
        jest.doMock('../../models/Forum', () => ({ countDocuments: jest.fn() }));

        const { awardBadge } = require('../../utils/badgeService');
        await awardBadge('u1', 'top_mentor');

        expect(updateOne).toHaveBeenCalledWith(
            { _id: 'u1', 'badges.type': { $ne: 'top_mentor' } },
            {
                $push: {
                    badges: {
                        type: 'top_mentor',
                        label: 'Top Mentor',
                        awardedAt: expect.any(Date),
                    },
                },
            }
        );
    });

    it('notificationService.getMyNotifications returns page and totalPages pagination fields (LOW-05)', async () => {
        const limit = jest.fn().mockResolvedValue([{ _id: 'n1' }]);
        const skip = jest.fn(() => ({ limit }));
        const sort = jest.fn(() => ({ skip }));
        jest.doMock('../../models/Notification', () => ({
            countDocuments: jest.fn().mockResolvedValue(45),
            find: jest.fn(() => ({ sort })),
        }));
        jest.doMock('../../config/redis', () => ({ invalidatePattern: jest.fn() }));

        const notificationService = require('../../modules/notifications/notification.service');
        const res = await notificationService.getMyNotifications('u1', { page: '2', limit: '20' });

        expect(res).toEqual({
            notifications: [{ _id: 'n1' }],
            page: 2,
            total: 45,
            totalPages: 3,
        });
    });

    it('story.routes grants admin access to GET /my alongside alumni and student (LOW-05)', () => {
        const roleCheckMock = jest.fn(() => (_req, _res, next) => next());
        jest.doMock('../../middleware/authMiddleware', () => ({
            protect: (_req, _res, next) => next(),
            roleCheck: roleCheckMock,
        }));
        jest.doMock('../../modules/community/story.controller', () => ({
            getStories: jest.fn(),
            getMyStories: jest.fn(),
            createStory: jest.fn(),
            likeStory: jest.fn(),
            deleteStory: jest.fn(),
        }));

        require('../../modules/community/story.routes');
        expect(roleCheckMock).toHaveBeenCalledWith(['alumni', 'admin', 'student']);
    });

    it('reindexAll logs bulk errors and prunes orphaned ES documents via deleteByQuery (LOW-05)', async () => {
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        const mockCursor = (docs) => ({
            async *[Symbol.asyncIterator]() {
                for (const d of docs) yield d;
            },
        });
        const mockModel = (docs) => ({
            find: () => ({
                select: () => ({
                    lean: () => ({ cursor: () => mockCursor(docs) }),
                }),
            }),
        });

        const fakeEs = {
            bulk: jest.fn().mockResolvedValue({
                errors: true,
                items: [{ index: { _id: 'bad-id', error: { reason: 'mapper failure' } } }],
            }),
            search: jest.fn()
                .mockResolvedValueOnce({ hits: { hits: [{ _id: 'u1' }, { _id: 'stale-admin' }] } })
                .mockResolvedValueOnce({ hits: { hits: [{ _id: 'j1' }] } }),
            deleteByQuery: jest.fn().mockResolvedValue({ deleted: 1 }),
        };

        const { reindexAll } = require('../../scripts/reindex-es');
        const stats = await reindexAll({
            esClient: fakeEs,
            UserModel: mockModel([{ _id: 'u1', name: 'A', role: 'alumni' }]),
            JobModel: mockModel([{ _id: 'j1', title: 'SDE' }]),
        });

        expect(errorSpy).toHaveBeenCalled();
        expect(stats.users.errors).toBe(1);
        expect(stats.users.pruned).toBe(1);
        expect(fakeEs.deleteByQuery).toHaveBeenCalledWith({
            index: 'users',
            body: { query: { ids: { values: ['stale-admin'] } } },
        });
    });
});
