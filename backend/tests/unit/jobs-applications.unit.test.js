'use strict';

jest.mock('../../models/Job');
jest.mock('../../models/JobApplication');
jest.mock('../../models/Bookmark');
jest.mock('../../models/Resume');
jest.mock('../../models/User');
jest.mock('../../config/redis', () => ({
    invalidatePattern: jest.fn().mockResolvedValue(null),
    cacheMiddleware: () => (req, res, next) => next(),
}));
jest.mock('../../shared/services/searchSync', () => ({
    syncToElasticsearch: jest.fn().mockResolvedValue(true),
}));
const mockEsSearch = jest.fn();
jest.mock('../../config/elasticsearch', () => ({
    getEsClient: () => ({ search: mockEsSearch }),
}));
jest.mock('../../shared/services/notificationService', () => ({
    sendNotification: jest.fn().mockResolvedValue(null),
}));

const Job = require('../../models/Job');
const JobApplication = require('../../models/JobApplication');
const Bookmark = require('../../models/Bookmark');
const jobService = require('../../modules/jobs/job.service');
const applicationService = require('../../modules/jobs/application.service');
const applicationController = require('../../modules/jobs/application.controller');
const applicationRoutes = require('../../modules/jobs/application.routes');
const { sendNotification } = require('../../shared/services/notificationService');

describe('Task 2.2 Jobs & Applications Reliability Unit Suite (HIGH-12)', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('applyForJob controller handles jobs whose postedBy user was deleted without throwing 500', async () => {
        Job.findById.mockReturnValue({
            populate: jest.fn().mockResolvedValue({
                _id: 'job1',
                title: 'Backend Engineer',
                status: 'Active',
                postedBy: null,
            }),
        });
        JobApplication.findOne.mockResolvedValue(null);
        JobApplication.create.mockResolvedValue({ _id: 'app1', job: 'job1', applicant: 'stu1' });

        const req = { body: { jobId: 'job1' }, user: { _id: 'stu1', name: 'Student One' } };
        const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
        const next = jest.fn();

        await applicationController.applyForJob(req, res, next);
        expect(next).not.toHaveBeenCalled();
        expect(sendNotification).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(201);
    });

    it('getMyApplications populates Job status, excludes cvFile, and honors jobId filter', async () => {
        JobApplication.countDocuments.mockResolvedValue(0);
        const secondPopulate = jest.fn().mockReturnValue({
            sort: jest.fn().mockReturnValue({
                skip: jest.fn().mockReturnValue({
                    limit: jest.fn().mockResolvedValue([]),
                }),
            }),
        });
        const firstPopulate = jest.fn().mockReturnValue({ populate: secondPopulate });
        const selectMock = jest.fn().mockReturnValue({ populate: firstPopulate });
        JobApplication.find.mockReturnValue({ select: selectMock });

        await applicationService.getMyApplications('stu1', { jobId: '507f1f77bcf86cd799439011' });
        expect(JobApplication.find).toHaveBeenCalledWith({ applicant: 'stu1', job: '507f1f77bcf86cd799439011' });
        expect(selectMock).toHaveBeenCalledWith('-cvFile');
        expect(firstPopulate).toHaveBeenCalledWith('job', 'title company location jobType status postedBy');
    });

    it('getJobApplications route grants both alumni and admin access', () => {
        const layer = applicationRoutes.stack.find((l) => l.route?.path === '/job/:jobId');
        expect(layer).toBeTruthy();
        expect(layer.route.stack.length).toBeGreaterThanOrEqual(2);
    });

    it('duplicateJob & updateJobStatus allow admin and duplicateJob strips reports array', async () => {
        const originalJob = {
            _id: 'j1',
            title: 'SWE',
            postedBy: 'alum1',
            reports: [{ reportedBy: 'u2', reason: 'spam' }],
            createdAt: new Date(),
            updatedAt: new Date(),
            __v: 0,
        };
        Job.findById.mockReturnValueOnce({ lean: jest.fn().mockResolvedValue({ ...originalJob }) });
        Job.create.mockImplementation(async (doc) => ({ _id: 'j2', ...doc }));

        const dup = await jobService.duplicateJob('j1', { _id: 'admin1', role: 'admin' });
        expect(dup.reports).toBeUndefined();
        expect(dup.status).toBe('Paused');
        expect(dup.title).toBe('SWE (Copy)');

        const saveMock = jest.fn().mockResolvedValue(true);
        Job.findById.mockResolvedValueOnce({ _id: 'j1', postedBy: 'alum1', status: 'Active', save: saveMock });
        const updated = await jobService.updateJobStatus('j1', { _id: 'admin1', role: 'admin' }, 'Closed');
        expect(updated.status).toBe('Closed');
        expect(saveMock).toHaveBeenCalledTimes(1);
    });

    it('deleteJob cascades deletions to JobApplication and Bookmark', async () => {
        const deleteOneMock = jest.fn().mockResolvedValue(true);
        Job.findById.mockResolvedValue({ _id: 'jobDel', postedBy: 'alum1', deleteOne: deleteOneMock });
        JobApplication.deleteMany.mockResolvedValue({ deletedCount: 2 });
        Bookmark.deleteMany.mockResolvedValue({ deletedCount: 1 });

        await jobService.deleteJob('jobDel', { _id: 'alum1', role: 'alumni' });
        expect(deleteOneMock).toHaveBeenCalledTimes(1);
        expect(JobApplication.deleteMany).toHaveBeenCalledWith({ job: 'jobDel' });
        expect(Bookmark.deleteMany).toHaveBeenCalledWith({ refId: 'jobDel', refModel: 'Job' });
    });

    it('getAllJobs pushes type/location/skill filters into Elasticsearch query before 500-hit limit', async () => {
        mockEsSearch.mockResolvedValue({ hits: { hits: [] } });
        Job.countDocuments.mockResolvedValue(0);
        Job.find.mockReturnValue({
            populate: jest.fn().mockReturnValue({
                sort: jest.fn().mockReturnValue({
                    skip: jest.fn().mockReturnValue({
                        limit: jest.fn().mockResolvedValue([]),
                    }),
                }),
            }),
        });

        await jobService.getAllJobs(
            { search: 'react', type: 'Internship', location: 'Remote', skill: 'JS' },
            { _id: 'admin1', role: 'admin' }
        );
        expect(mockEsSearch).toHaveBeenCalledWith(
            expect.objectContaining({
                index: 'jobs',
                body: expect.objectContaining({
                    query: {
                        bool: expect.objectContaining({
                            filter: [
                                { term: { jobType: 'Internship' } },
                                { match: { location: 'Remote' } },
                                { match: { skills: 'JS' } },
                            ],
                        }),
                    },
                }),
            })
        );
    });

    it('getJobById allows applicant to view Paused job while blocking non-applicants with 404', async () => {
        Job.findById.mockReturnValue({
            select: jest.fn().mockReturnValue({
                populate: jest.fn().mockResolvedValue({ _id: 'jPaused', status: 'Paused', postedBy: { _id: 'alum1' } }),
            }),
        });

        JobApplication.exists.mockResolvedValueOnce({ _id: 'app1' });
        const forApplicant = await jobService.getJobById('jPaused', { _id: 'stu1', role: 'student' });
        expect(forApplicant._id).toBe('jPaused');

        JobApplication.exists.mockResolvedValueOnce(null);
        await expect(jobService.getJobById('jPaused', { _id: 'stu2', role: 'student' })).rejects.toMatchObject({
            statusCode: 404,
        });
    });

    it('H-03: applyForJob rejects spoofed cvFile magic bytes, rejects past deadlines, and validates schema', async () => {
        const spoofedCv = `data:application/pdf;base64,${Buffer.from('<script>alert(1)</script>').toString('base64')}`;
        await expect(
            applicationService.applyForJob({ jobId: '507f1f77bcf86cd799439011', cvFile: spoofedCv }, { _id: 'stu1', name: 'S1' })
        ).rejects.toMatchObject({ statusCode: 400 });

        Job.findById.mockReturnValue({
            populate: jest.fn().mockResolvedValue({
                _id: '507f1f77bcf86cd799439011',
                title: 'Expired Role',
                status: 'Active',
                deadline: new Date(Date.now() - 60_000),
                postedBy: null,
            }),
        });
        await expect(
            applicationService.applyForJob({ jobId: '507f1f77bcf86cd799439011' }, { _id: 'stu1', name: 'S1' })
        ).rejects.toMatchObject({ statusCode: 400, message: expect.stringMatching(/deadline/i) });

        // Valid PDF header + future deadline succeeds
        const validPdf = `data:application/pdf;base64,${Buffer.from('%PDF-1.4\n1 0 obj').toString('base64')}`;
        Job.findById.mockReturnValue({
            populate: jest.fn().mockResolvedValue({
                _id: '507f1f77bcf86cd799439011',
                title: 'Open Role',
                status: 'Active',
                deadline: new Date(Date.now() + 86_400_000),
                postedBy: null,
            }),
        });
        JobApplication.findOne.mockResolvedValue(null);
        JobApplication.create.mockResolvedValue({ _id: 'app_ok', cgpa: '8.5' });

        const { application } = await applicationService.applyForJob(
            { jobId: '507f1f77bcf86cd799439011', cvFile: validPdf, cgpa: 8.5 },
            { _id: 'stu1', name: 'S1' }
        );
        expect(application._id).toBe('app_ok');

        // Route attaches validateApplyJob Zod middleware (rejects invalid jobId with 400)
        const { validateApplyJob } = require('../../middleware/validate');
        const req = { body: { jobId: 'not-an-id' }, query: {}, params: {} };
        const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
        const next = jest.fn();
        validateApplyJob(req, res, next);
        expect(res.status).toHaveBeenCalledWith(400);
        expect(next).not.toHaveBeenCalled();
    });

    it('M-02: jobController.getJobById ignores suspended users and tokens issued before passwordChangedAt', async () => {
        const jwt = require('jsonwebtoken');
        const User = require('../../models/User');
        const jobController = require('../../modules/jobs/job.controller');
        process.env.JWT_SECRET = process.env.JWT_SECRET || 'unit-test-jwt-secret-at-least-32-characters';

        const token = jwt.sign({ id: 'alum1' }, process.env.JWT_SECRET, { expiresIn: '15m' });
        const pausedJob = { _id: 'jPaused', status: 'Paused', postedBy: { _id: 'alum1' } };

        // Suspended owner token must be treated as anonymous -> 404 for Paused job
        User.findById.mockReturnValueOnce({
            select: jest.fn().mockReturnValue({
                lean: jest.fn().mockResolvedValue({ _id: 'alum1', role: 'alumni', isSuspended: true }),
            }),
        });
        Job.findById.mockReturnValueOnce({
            select: jest.fn().mockReturnValue({ populate: jest.fn().mockResolvedValue(pausedJob) }),
        });
        const next1 = jest.fn();
        await jobController.getJobById(
            { params: { id: 'jPaused' }, headers: { authorization: `Bearer ${token}` }, cookies: {} },
            { status: jest.fn().mockReturnThis(), json: jest.fn() },
            next1
        );
        expect(next1).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 404 }));

        // Token issued before passwordChangedAt must be treated as anonymous -> 404 for Paused job
        User.findById.mockReturnValueOnce({
            select: jest.fn().mockReturnValue({
                lean: jest.fn().mockResolvedValue({
                    _id: 'alum1',
                    role: 'alumni',
                    isSuspended: false,
                    passwordChangedAt: new Date(Date.now() + 60_000),
                }),
            }),
        });
        Job.findById.mockReturnValueOnce({
            select: jest.fn().mockReturnValue({ populate: jest.fn().mockResolvedValue(pausedJob) }),
        });
        const next2 = jest.fn();
        await jobController.getJobById(
            { params: { id: 'jPaused' }, headers: { authorization: `Bearer ${token}` }, cookies: {} },
            { status: jest.fn().mockReturnThis(), json: jest.fn() },
            next2
        );
        expect(next2).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 404 }));
    });

    it('M-08: getApplicationCv allows applicant/owner/admin and blocks strangers (403)', async () => {
        const makeLean = (doc) => ({
            select: jest.fn().mockReturnValue({
                populate: jest.fn().mockReturnValue({
                    populate: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(doc) }),
                }),
            }),
        });

        const appDoc = {
            _id: 'app_cv_1',
            applicant: 'stu_owner',
            job: { postedBy: 'alum_owner' },
            cvFile: 'data:application/pdf;base64,JVBERi0=',
            cvFileName: 'cv.pdf',
            resume: null,
        };

        JobApplication.findById.mockReturnValueOnce(makeLean(appDoc));
        const res = await applicationService.getApplicationCv('app_cv_1', { _id: 'alum_owner', role: 'alumni' });
        expect(res.cvFileName).toBe('cv.pdf');

        JobApplication.findById.mockReturnValueOnce(makeLean(appDoc));
        await expect(
            applicationService.getApplicationCv('app_cv_1', { _id: 'stranger', role: 'student' })
        ).rejects.toMatchObject({ statusCode: 403 });
    });

    it('I-04: scopes jobs per college across listing, detail, applications, and bookmarks', async () => {
        const bookmarkService = require('../../modules/bookmarks/bookmark.service');

        // createJob stamps author's college and ignores client-supplied college
        Job.create.mockImplementationOnce(async (doc) => ({ _id: 'job_c1', ...doc }));
        const created = await jobService.createJob(
            { title: 'SWE', company: 'Acme', description: 'Build great things', college: 'other_college' },
            { _id: 'alum_c1', role: 'alumni', company: 'Acme', college: 'col_1' }
        );
        expect(created.college).toBe('col_1');

        // getAllJobs scopes ES filter for student
        mockEsSearch.mockResolvedValueOnce({ hits: { hits: [] } });
        Job.countDocuments.mockResolvedValueOnce(0);
        Job.find.mockReturnValueOnce({
            populate: jest.fn().mockReturnValue({
                sort: jest.fn().mockReturnValue({
                    skip: jest.fn().mockReturnValue({ limit: jest.fn().mockResolvedValue([]) }),
                }),
            }),
        });
        await jobService.getAllJobs({ search: 'swe' }, { _id: 'stu_c1', role: 'student', college: 'col_1' });
        expect(mockEsSearch).toHaveBeenCalledWith(
            expect.objectContaining({
                body: expect.objectContaining({
                    query: {
                        bool: expect.objectContaining({
                            filter: expect.arrayContaining([
                                expect.objectContaining({
                                    bool: expect.objectContaining({
                                        should: expect.arrayContaining([{ term: { college: 'col_1' } }]),
                                    }),
                                }),
                            ]),
                        }),
                    },
                }),
            })
        );

        // getJobById blocks cross-college student (403)
        Job.findById.mockReturnValueOnce({
            select: jest.fn().mockReturnValue({
                populate: jest.fn().mockResolvedValue({
                    _id: 'job_c2',
                    status: 'Active',
                    college: 'col_2',
                    postedBy: { _id: 'alum_c2' },
                }),
            }),
        });
        await expect(
            jobService.getJobById('job_c2', { _id: 'stu_c1', role: 'student', college: 'col_1' })
        ).rejects.toMatchObject({ statusCode: 403 });

        // applyForJob blocks cross-college student (403)
        Job.findById.mockReturnValueOnce({
            populate: jest.fn().mockResolvedValue({
                _id: 'job_c2',
                title: 'Role',
                status: 'Active',
                college: 'col_2',
                postedBy: null,
            }),
        });
        await expect(
            applicationService.applyForJob({ jobId: 'job_c2' }, { _id: 'stu_c1', role: 'student', college: 'col_1' })
        ).rejects.toMatchObject({ statusCode: 403 });

        // toggleBookmark blocks cross-college job (403)
        Bookmark.findOne.mockResolvedValueOnce(null);
        Job.findById.mockReturnValueOnce({
            select: jest.fn().mockReturnValue({
                lean: jest.fn().mockResolvedValue({
                    _id: '507f1f77bcf86cd799439011',
                    status: 'Active',
                    college: 'col_2',
                }),
            }),
        });
        await expect(
            bookmarkService.toggleBookmark(
                '507f1f77bcf86cd799439011',
                'Job',
                { _id: 'stu_c1', role: 'student', college: 'col_1' }
            )
        ).rejects.toMatchObject({ statusCode: 403 });
    });
});
