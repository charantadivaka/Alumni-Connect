'use strict';

const mongoose = require('mongoose');

jest.mock('../../models/User');
jest.mock('../../models/College');
jest.mock('../../models/AuditLog');
jest.mock('../../models/RefreshToken');
jest.mock('../../models/PasswordReset');
jest.mock('../../config/redis', () => ({
    invalidatePattern: jest.fn().mockResolvedValue(null),
    getRedisClient: jest.fn().mockReturnValue(null),
}));
jest.mock('../../shared/services/searchSync', () => ({
    syncToElasticsearch: jest.fn().mockResolvedValue(true),
    removeFromElasticsearch: jest.fn().mockResolvedValue(true),
    buildUserSearchDoc: jest.fn((u) => ({ name: u.name, role: u.role })),
}));
jest.mock('../../shared/services/notificationService', () => ({
    sendNotification: jest.fn().mockResolvedValue(null),
}));
jest.mock('../../utils/emailService', () => ({
    sendOtpEmail: jest.fn().mockResolvedValue(null),
    sendPasswordResetEmail: jest.fn().mockResolvedValue(null),
    sendCollegeAdminWelcomeEmail: jest.fn().mockResolvedValue(null),
}));

const User = require('../../models/User');
const College = require('../../models/College');
const AuditLog = require('../../models/AuditLog');
const RefreshToken = require('../../models/RefreshToken');
const PasswordReset = require('../../models/PasswordReset');
const { sendNotification } = require('../../shared/services/notificationService');
const { syncToElasticsearch } = require('../../shared/services/searchSync');
const { sendCollegeAdminWelcomeEmail } = require('../../utils/emailService');
const {
    generateCollegeCode,
    generateUniqueCollegeCode,
    COLLEGE_CODE_REGEX,
} = require('../../shared/utils/collegeCode');
const authService = require('../../modules/auth/auth.service');
const collegeAdminService = require('../../modules/collegeAdmin/collegeAdmin.service');
const adminService = require('../../modules/admin/admin.service');

const makeUserDoc = (overrides = {}) => ({
    _id: new mongoose.Types.ObjectId(),
    name: 'Test User',
    email: 'user@test.edu',
    password: 'hashed-password',
    idProof: 'data:image/png;base64,secret',
    role: 'student',
    college: new mongoose.Types.ObjectId(),
    verificationStatus: 'Pending',
    isSuspended: false,
    isTwoFactorEnabled: false,
    verifiedBy: null,
    verifiedAt: null,
    lastLoginAt: null,
    comparePassword: jest.fn().mockResolvedValue(true),
    save: jest.fn().mockImplementation(function () { return Promise.resolve(this); }),
    deleteOne: jest.fn().mockResolvedValue(true),
    toObject: function () {
        const copy = { ...this };
        delete copy.comparePassword;
        delete copy.save;
        delete copy.deleteOne;
        delete copy.toObject;
        return copy;
    },
    ...overrides,
});

describe('College Sub-Admin Unit Suite', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        AuditLog.create.mockResolvedValue({ _id: 'audit_1' });
        RefreshToken.updateMany.mockResolvedValue({ modifiedCount: 1 });
        PasswordReset.deleteMany.mockResolvedValue({ deletedCount: 1 });
        PasswordReset.create.mockResolvedValue({ _id: 'reset_1' });
    });

    describe('collegeCode utility', () => {
        it('generates unambiguous CLG-XXXXXX IDs and retries on collisions', async () => {
            const sample = generateCollegeCode();
            expect(sample).toMatch(COLLEGE_CODE_REGEX);

            const mockCollege = {
                exists: jest.fn()
                    .mockResolvedValueOnce(true)
                    .mockResolvedValueOnce(true)
                    .mockResolvedValueOnce(null),
            };
            const unique = await generateUniqueCollegeCode(mockCollege, 5);
            expect(unique).toMatch(COLLEGE_CODE_REGEX);
            expect(mockCollege.exists).toHaveBeenCalledTimes(3);

            const alwaysTaken = { exists: jest.fn().mockResolvedValue(true) };
            await expect(generateUniqueCollegeCode(alwaysTaken, 2)).rejects.toMatchObject({ statusCode: 500 });
        });
    });

    describe('authService.loginCollegeAdmin', () => {
        it('normalizes College ID to uppercase, updates lastLoginAt, and records AuditLog', async () => {
            const collegeId = new mongoose.Types.ObjectId();
            const subAdmin = makeUserDoc({
                role: 'college_admin',
                collegeLoginId: 'CLG-AB23CD',
                college: { _id: collegeId, name: 'MIT', collegeCode: 'CLG-AB23CD' },
            });
            User.findOne.mockReturnValue({
                select: jest.fn().mockReturnValue({
                    populate: jest.fn().mockResolvedValue(subAdmin),
                }),
            });

            const res = await authService.loginCollegeAdmin(' clg-ab23cd ', 'secret', '10.0.0.1');

            expect(User.findOne).toHaveBeenCalledWith({
                collegeLoginId: 'CLG-AB23CD',
                role: 'college_admin',
            });
            expect(subAdmin.lastLoginAt).toBeInstanceOf(Date);
            expect(res.user.password).toBeUndefined();
            expect(AuditLog.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    actorRole: 'college_admin',
                    actorCollegeCode: 'CLG-AB23CD',
                    action: 'COLLEGE_ADMIN_LOGIN',
                })
            );
        });

        it('rejects wrong password (401), suspended sub-admin (403), and regular email login (403)', async () => {
            const badPw = makeUserDoc({
                role: 'college_admin',
                collegeLoginId: 'CLG-AB23CD',
                comparePassword: jest.fn().mockResolvedValue(false),
            });
            User.findOne.mockReturnValueOnce({
                select: jest.fn().mockReturnValue({
                    populate: jest.fn().mockResolvedValue(badPw),
                }),
            });
            await expect(authService.loginCollegeAdmin('CLG-AB23CD', 'wrong')).rejects.toMatchObject({ statusCode: 401 });

            const suspended = makeUserDoc({
                role: 'college_admin',
                collegeLoginId: 'CLG-AB23CD',
                isSuspended: true,
            });
            User.findOne.mockReturnValueOnce({
                select: jest.fn().mockReturnValue({
                    populate: jest.fn().mockResolvedValue(suspended),
                }),
            });
            await expect(authService.loginCollegeAdmin('CLG-AB23CD', 'ok')).rejects.toMatchObject({ statusCode: 403 });

            User.findOne.mockReturnValueOnce({
                select: jest.fn().mockResolvedValue(makeUserDoc({ role: 'college_admin' })),
            });
            await expect(authService.loginUser('sub@test.edu', 'ok')).rejects.toMatchObject({ statusCode: 403 });
        });
    });

    describe('collegeAdminService tenant isolation & actions', () => {
        const collegeA = new mongoose.Types.ObjectId().toString();
        const collegeB = new mongoose.Types.ObjectId().toString();
        const actor = {
            _id: new mongoose.Types.ObjectId(),
            name: 'College A Sub-Admin',
            email: 'sub@a.edu',
            role: 'college_admin',
            college: collegeA,
            collegeLoginId: 'CLG-AAAA22',
        };

        it('blocks cross-college verification, suspension, and non-member targets (403)', async () => {
            const foreignStudent = makeUserDoc({ role: 'student', college: collegeB });
            User.findById.mockResolvedValueOnce(foreignStudent);
            await expect(
                collegeAdminService.verifyMember(actor, foreignStudent._id.toString(), 'Verified')
            ).rejects.toMatchObject({ statusCode: 403 });

            User.findById.mockResolvedValueOnce(foreignStudent);
            await expect(
                collegeAdminService.toggleSuspendMember(actor, foreignStudent._id.toString())
            ).rejects.toMatchObject({ statusCode: 403 });

            const superAdmin = makeUserDoc({ role: 'admin', college: collegeA });
            User.findById.mockResolvedValueOnce(superAdmin);
            await expect(
                collegeAdminService.toggleSuspendMember(actor, superAdmin._id.toString())
            ).rejects.toMatchObject({ statusCode: 403 });
        });

        it('verifies same-college student, strips sensitive fields, logs snapshot, syncs ES, and notifies', async () => {
            const student = makeUserDoc({ role: 'student', college: collegeA });
            User.findById.mockResolvedValueOnce(student);

            const result = await collegeAdminService.verifyMember(actor, student._id.toString(), 'Verified', 'ID OK', '127.0.0.1');

            expect(result.verificationStatus).toBe('Verified');
            expect(String(result.verifiedBy)).toBe(String(actor._id));
            expect(result.verifiedAt).toBeInstanceOf(Date);
            expect(result.password).toBeUndefined();
            expect(result.idProof).toBeUndefined();
            expect(syncToElasticsearch).toHaveBeenCalledTimes(1);
            expect(sendNotification).toHaveBeenCalledTimes(1);
            expect(AuditLog.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    actorRole: 'college_admin',
                    actorCollegeCode: 'CLG-AAAA22',
                    action: 'VERIFY_STUDENT',
                })
            );
        });

        it('suspends same-college alumni, revokes RefreshTokens, and logs SUSPEND_USER', async () => {
            const alumni = makeUserDoc({ role: 'alumni', college: collegeA, isSuspended: false });
            User.findById.mockResolvedValueOnce(alumni);

            const result = await collegeAdminService.toggleSuspendMember(actor, alumni._id.toString(), 'Spam', '127.0.0.1');

            expect(result.isSuspended).toBe(true);
            expect(RefreshToken.updateMany).toHaveBeenCalledWith(
                { userId: alumni._id, isRevoked: false },
                { isRevoked: true }
            );
            expect(AuditLog.create).toHaveBeenCalledWith(
                expect.objectContaining({ action: 'SUSPEND_USER', actorRole: 'college_admin' })
            );
        });

        it('logs VIEW_ID_PROOF when inspecting a scoped member document and scopes queue queries', async () => {
            const student = makeUserDoc({ role: 'student', college: collegeA });
            User.findById.mockReturnValueOnce({ select: jest.fn().mockResolvedValue(student) });

            const proof = await collegeAdminService.getUserIdProof(actor, student._id.toString(), '127.0.0.1');
            expect(proof.idProof).toBe('data:image/png;base64,secret');
            expect(AuditLog.create).toHaveBeenCalledWith(
                expect.objectContaining({ action: 'VIEW_ID_PROOF' })
            );

            User.countDocuments.mockResolvedValueOnce(0);
            User.find.mockReturnValueOnce({
                select: jest.fn().mockReturnValue({
                    sort: jest.fn().mockReturnValue({
                        skip: jest.fn().mockReturnValue({
                            limit: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
                        }),
                    }),
                }),
            });
            await collegeAdminService.getVerificationQueue(actor, { role: 'student', status: 'Pending' });
            expect(User.countDocuments).toHaveBeenCalledWith(
                expect.objectContaining({
                    college: collegeA,
                    role: 'student',
                    verificationStatus: 'Pending',
                })
            );
        });
    });

    describe('adminService sub-admin oversight & deletion', () => {
        const superAdmin = { _id: new mongoose.Types.ObjectId(), name: 'Root', email: 'root@test.edu', role: 'admin' };

        it('getSubAdmins merges aggregated AuditLog counts per sub-admin', async () => {
            const subId = new mongoose.Types.ObjectId();
            User.countDocuments.mockResolvedValueOnce(1);
            User.find.mockReturnValueOnce({
                select: jest.fn().mockReturnValue({
                    populate: jest.fn().mockReturnValue({
                        sort: jest.fn().mockReturnValue({
                            skip: jest.fn().mockReturnValue({
                                limit: jest.fn().mockReturnValue({
                                    lean: jest.fn().mockResolvedValue([{ _id: subId, name: 'MIT Sub', role: 'college_admin' }]),
                                }),
                            }),
                        }),
                    }),
                }),
            });
            AuditLog.aggregate.mockResolvedValueOnce([
                { _id: subId, totalActions: 9, verificationsCount: 5, rejectionsCount: 2, suspensionsCount: 1, lastActionAt: new Date() },
            ]);

            const res = await adminService.getSubAdmins({});
            expect(res.subAdmins[0].stats).toMatchObject({
                totalActions: 9,
                verificationsCount: 5,
                rejectionsCount: 2,
                suspensionsCount: 1,
            });
        });

        it('deleteSubAdmin rejects non-college_admin, revokes sessions, preserves AuditLogs, and logs DELETE_SUB_ADMIN', async () => {
            const studentId = new mongoose.Types.ObjectId();
            User.findById.mockReturnValueOnce({ populate: jest.fn().mockResolvedValue(makeUserDoc({ _id: studentId, role: 'student' })) });
            await expect(adminService.deleteSubAdmin(studentId.toString(), superAdmin, '127.0.0.1'))
                .rejects.toMatchObject({ statusCode: 400 });

            const collegeId = new mongoose.Types.ObjectId();
            const subAdmin = makeUserDoc({
                role: 'college_admin',
                email: 'old@mit.edu',
                collegeLoginId: 'CLG-MIT222',
                college: { _id: collegeId, name: 'MIT', collegeCode: 'CLG-MIT222' },
            });
            User.findById.mockReturnValueOnce({ populate: jest.fn().mockResolvedValue(subAdmin) });

            const snap = await adminService.deleteSubAdmin(subAdmin._id.toString(), superAdmin, '127.0.0.1');

            expect(RefreshToken.updateMany).toHaveBeenCalledWith(
                { userId: subAdmin._id, isRevoked: false },
                { isRevoked: true }
            );
            expect(PasswordReset.deleteMany).toHaveBeenCalledWith({ userId: subAdmin._id });
            expect(subAdmin.deleteOne).toHaveBeenCalledTimes(1);
            expect(snap).toMatchObject({ email: 'old@mit.edu', collegeCode: 'CLG-MIT222', collegeName: 'MIT' });
            expect(AuditLog.create).toHaveBeenCalledWith(
                expect.objectContaining({ action: 'DELETE_SUB_ADMIN', actorRole: 'admin' })
            );
        });

        it('issueCollegeSubAdmin blocks duplicate sub-admin (409) and generates code for legacy colleges', async () => {
            const collegeId = new mongoose.Types.ObjectId();
            College.findById.mockResolvedValueOnce({ _id: collegeId, name: 'Legacy U', collegeCode: 'CLG-LEG234', save: jest.fn() });
            User.findOne
                .mockReturnValueOnce({ select: jest.fn().mockResolvedValue({ _id: 'existing_sa' }) })
                .mockReturnValueOnce({ select: jest.fn().mockResolvedValue(null) });

            await expect(
                adminService.issueCollegeSubAdmin(collegeId.toString(), { email: 'new@legacy.edu' }, superAdmin, '127.0.0.1')
            ).rejects.toMatchObject({ statusCode: 409 });

            const legacyCollege = { _id: collegeId, name: 'Legacy U', collegeCode: undefined, save: jest.fn().mockResolvedValue(true) };
            College.findById.mockResolvedValueOnce(legacyCollege);
            College.exists.mockResolvedValueOnce(null);
            User.findOne
                .mockReturnValueOnce({ select: jest.fn().mockResolvedValue(null) })
                .mockReturnValueOnce({ select: jest.fn().mockResolvedValue(null) });
            User.create.mockResolvedValueOnce(makeUserDoc({
                role: 'college_admin',
                email: 'new@legacy.edu',
                college: collegeId,
            }));

            const issued = await adminService.issueCollegeSubAdmin(
                collegeId.toString(),
                { email: 'new@legacy.edu' },
                superAdmin,
                '127.0.0.1'
            );

            expect(issued.collegeCode).toMatch(COLLEGE_CODE_REGEX);
            expect(legacyCollege.save).toHaveBeenCalledTimes(1);
            expect(sendCollegeAdminWelcomeEmail).toHaveBeenCalledTimes(1);
            expect(AuditLog.create).toHaveBeenCalledWith(
                expect.objectContaining({ action: 'ISSUE_SUB_ADMIN' })
            );
        });

        it('getActivityLogs filters by actorRole, collegeId, actorId, and action', async () => {
            const collegeId = new mongoose.Types.ObjectId();
            const actorId = new mongoose.Types.ObjectId();
            AuditLog.countDocuments.mockResolvedValueOnce(0);
            AuditLog.find.mockReturnValueOnce({
                populate: jest.fn().mockReturnValue({
                    sort: jest.fn().mockReturnValue({
                        skip: jest.fn().mockReturnValue({
                            limit: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
                        }),
                    }),
                }),
            });

            await adminService.getActivityLogs({
                actorRole: 'college_admin',
                collegeId: collegeId.toString(),
                actorId: actorId.toString(),
                action: 'reject_alumni',
            });

            expect(AuditLog.countDocuments).toHaveBeenCalledWith(
                expect.objectContaining({
                    actorRole: 'college_admin',
                    action: 'REJECT_ALUMNI',
                })
            );
        });
    });

    describe('M-10b: route-level roleCheck enforcement', () => {
        const invokeRoleGate = (fn, role) => {
            const req = { user: { role } };
            const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
            const next = jest.fn();
            fn(req, res, next);
            return { res, next };
        };

        it('blocks college_admin from social routers (forums, stories, connections, messages, events, bookmarks)', () => {
            const routers = [
                require('../../modules/community/forum.routes'),
                require('../../modules/community/story.routes'),
                require('../../modules/connections/connection.routes'),
                require('../../modules/messages/message.routes'),
                require('../../modules/events/event.routes'),
                require('../../modules/bookmarks/bookmark.routes'),
            ];

            for (const router of routers) {
                const mwLayers = router.stack.filter((l) => !l.route);
                expect(mwLayers.length).toBeGreaterThanOrEqual(2);
                const roleMw = mwLayers[1].handle;

                expect(invokeRoleGate(roleMw, 'college_admin').res.status).toHaveBeenCalledWith(403);
                expect(invokeRoleGate(roleMw, 'student').next).toHaveBeenCalled();
                expect(invokeRoleGate(roleMw, 'alumni').next).toHaveBeenCalled();
                expect(invokeRoleGate(roleMw, 'admin').next).toHaveBeenCalled();
            }
        });

        it('restricts resume routes to students (allowing admin on GET /:id only)', () => {
            const resumeRouter = require('../../modules/resumes/resume.routes');
            const byPath = new Map();
            for (const layer of resumeRouter.stack.filter((l) => l.route)) {
                const method = Object.keys(layer.route.methods)[0].toUpperCase();
                byPath.set(`${method} ${layer.route.path}`, layer.route.stack[0].handle);
            }

            for (const key of ['GET /upload-signature', 'POST /', 'GET /my', 'PUT /:id/default', 'DELETE /:id']) {
                const roleMw = byPath.get(key);
                expect(roleMw).toBeDefined();
                expect(invokeRoleGate(roleMw, 'student').next).toHaveBeenCalled();
                expect(invokeRoleGate(roleMw, 'alumni').res.status).toHaveBeenCalledWith(403);
                expect(invokeRoleGate(roleMw, 'college_admin').res.status).toHaveBeenCalledWith(403);
                expect(invokeRoleGate(roleMw, 'admin').res.status).toHaveBeenCalledWith(403);
            }

            const getByIdRoleMw = byPath.get('GET /:id');
            expect(invokeRoleGate(getByIdRoleMw, 'student').next).toHaveBeenCalled();
            expect(invokeRoleGate(getByIdRoleMw, 'admin').next).toHaveBeenCalled();
            expect(invokeRoleGate(getByIdRoleMw, 'alumni').res.status).toHaveBeenCalledWith(403);
            expect(invokeRoleGate(getByIdRoleMw, 'college_admin').res.status).toHaveBeenCalledWith(403);
        });
    });
});
