'use strict';

jest.mock('../../models/User');
jest.mock('../../models/Connection');
jest.mock('../../models/College');
jest.mock('../../shared/services/notificationService', () => ({
    sendNotification: jest.fn().mockResolvedValue(null),
}));

const User = require('../../models/User');
const College = require('../../models/College');
const connectionService = require('../../modules/connections/connection.service');
const { sendNotification } = require('../../shared/services/notificationService');
const applicationController = require('../../modules/jobs/application.controller');
const applicationService = require('../../modules/jobs/application.service');

jest.mock('../../modules/jobs/application.service');

describe('Network Student Directory & Notification Deep Links Unit Suite', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('getStudentsDirectory filters by currentYear, search, skill and paginates results', async () => {
        User.findById.mockReturnValue({
            select: jest.fn().mockResolvedValue({ _id: 'u_me', college: 'col_1' }),
        });
        User.countDocuments.mockResolvedValue(30);

        const limitMock = jest.fn().mockResolvedValue([{ _id: 'stu_1', name: 'Alice', currentYear: 3, collegeRollNumber: 'CS21' }]);
        const skipMock = jest.fn().mockReturnValue({ limit: limitMock });
        const sortMock = jest.fn().mockReturnValue({ skip: skipMock });
        const selectMock = jest.fn().mockReturnValue({ sort: sortMock });
        User.find.mockReturnValue({ select: selectMock });

        College.findById.mockReturnValue({
            select: jest.fn().mockResolvedValue({ name: 'MIT' }),
        });

        const res = await connectionService.getStudentsDirectory(
            { _id: 'u_me' },
            { search: 'Alice', skill: 'React', currentYear: '3', page: '2', limit: '10' }
        );

        expect(User.find).toHaveBeenCalledWith(
            expect.objectContaining({
                role: 'student',
                college: 'col_1',
                currentYear: 3,
                isSuspended: { $ne: true },
            })
        );
        expect(sortMock).toHaveBeenCalledWith({ currentYear: 1, name: 1 });
        expect(skipMock).toHaveBeenCalledWith(10);
        expect(limitMock).toHaveBeenCalledWith(10);
        expect(res).toMatchObject({
            collegeName: 'MIT',
            noCollege: false,
            page: 2,
            total: 30,
            totalPages: 3,
        });
    });

    it('applyForJob emits deep-linked alumni JobsHub applications notification URL', async () => {
        applicationService.applyForJob.mockResolvedValue({
            application: { _id: 'app_1' },
            job: { _id: 'job_99', title: 'SDE I', postedBy: { _id: 'alum_1' } },
        });

        const req = { body: { jobId: 'job_99' }, user: { _id: 'stu_1', name: 'Bob' } };
        const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
        const next = jest.fn();

        await applicationController.applyForJob(req, res, next);

        expect(sendNotification).toHaveBeenCalledWith(
            'alum_1',
            'job_application',
            expect.any(String),
            '/alumni/jobs-hub/applications?jobId=job_99'
        );
        expect(next).not.toHaveBeenCalled();
    });
});
