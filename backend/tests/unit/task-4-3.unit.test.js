'use strict';

jest.mock('../../models/College', () => ({
    findById: jest.fn(),
    findByIdAndUpdate: jest.fn(),
}));

jest.mock('../../config/redis', () => ({
    getRedisClient: () => null,
}));

const College = require('../../models/College');
const collegeService = require('../../modules/colleges/college.service');

describe('College update subscriptionStatus unit test (MED-18)', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    test('updateCollege persists valid subscriptionStatus and rejects invalid status', async () => {
        College.findByIdAndUpdate.mockResolvedValue({
            _id: 'col-1',
            name: 'NIT Test',
            subscriptionStatus: 'Suspended',
        });

        const updated = await collegeService.updateCollege('col-1', {
            name: 'NIT Test',
            subscriptionStatus: 'Suspended',
        });

        expect(College.findByIdAndUpdate).toHaveBeenCalledWith(
            'col-1',
            { name: 'NIT Test', subscriptionStatus: 'Suspended' },
            { new: true, runValidators: true }
        );
        expect(updated.subscriptionStatus).toBe('Suspended');

        await expect(
            collegeService.updateCollege('col-1', { subscriptionStatus: 'Bogus' })
        ).rejects.toMatchObject({ statusCode: 400 });
    });
});
