'use strict';

jest.mock('../../models/Resume');

const mockApiSignRequest = jest.fn(() => 'signed_hex_abc');
const mockUploaderUpload = jest.fn();
const mockUploaderDestroy = jest.fn();

jest.mock('../../config/cloudinary', () => ({
    utils: { api_sign_request: mockApiSignRequest },
    uploader: {
        upload: mockUploaderUpload,
        destroy: mockUploaderDestroy,
    },
}));

const mockConfig = {
    cloudinary: {
        cloudName: 'demo-cloud',
        apiKey: 'key_123',
        apiSecret: 'secret_123',
        isConfigured: true,
    },
    server: {
        isProduction: false,
    },
};

jest.mock('../../shared/config', () => mockConfig);

const Resume = require('../../models/Resume');
const resumeService = require('../../modules/resumes/resume.service');

describe('Signed Cloudinary Resume Upload & Cleanup Unit Suite', () => {
    const student = { _id: 'student123' };

    beforeEach(() => {
        jest.clearAllMocks();
        mockConfig.cloudinary.isConfigured = true;
        mockConfig.server.isProduction = false;
    });

    it('getUploadSignature returns { configured: false } when Cloudinary is not configured', () => {
        mockConfig.cloudinary.isConfigured = false;
        expect(resumeService.getUploadSignature(student)).toEqual({ configured: false });
    });

    it('getUploadSignature returns a scoped signed Cloudinary payload when configured', () => {
        const result = resumeService.getUploadSignature(student);
        expect(mockApiSignRequest).toHaveBeenCalledWith(
            expect.objectContaining({
                folder: 'alumniconnect/resumes/student123',
                allowed_formats: 'pdf,doc,docx',
                timestamp: expect.any(Number),
            }),
            'secret_123'
        );
        expect(result).toMatchObject({
            configured: true,
            signature: 'signed_hex_abc',
            cloudName: 'demo-cloud',
            apiKey: 'key_123',
            folder: 'alumniconnect/resumes/student123',
            allowedFormats: 'pdf,doc,docx',
            uploadUrl: 'https://api.cloudinary.com/v1_1/demo-cloud/auto/upload',
        });
    });

    it('uploadResume stores pre-signed Cloudinary URL + publicId and rejects untrusted URLs', async () => {
        Resume.countDocuments.mockResolvedValue(0);
        Resume.create.mockImplementation(async (doc) => ({ _id: 'r1', ...doc }));

        const created = await resumeService.uploadResume(
            {
                name: 'Backend CV',
                fileUrl: 'https://res.cloudinary.com/demo-cloud/raw/upload/v1/alumniconnect/resumes/student123/cv.pdf',
                cloudinaryPublicId: 'alumniconnect/resumes/student123/cv',
                fileType: 'application/pdf',
            },
            student
        );

        expect(created.cloudinaryPublicId).toBe('alumniconnect/resumes/student123/cv');
        expect(created.isDefault).toBe(true);

        // Reject external URL injection
        await expect(
            resumeService.uploadResume(
                {
                    name: 'Evil CV',
                    fileUrl: 'https://evil.example.com/payload.pdf',
                    cloudinaryPublicId: 'alumniconnect/resumes/student123/cv',
                    fileType: 'application/pdf',
                },
                student
            )
        ).rejects.toMatchObject({ statusCode: 400 });

        // Reject another user's publicId
        await expect(
            resumeService.uploadResume(
                {
                    name: 'Foreign CV',
                    fileUrl: 'https://res.cloudinary.com/demo-cloud/raw/upload/v1/alumniconnect/resumes/other/cv.pdf',
                    cloudinaryPublicId: 'alumniconnect/resumes/other/cv',
                    fileType: 'application/pdf',
                },
                student
            )
        ).rejects.toMatchObject({ statusCode: 400 });

        // Reject mismatched fileUrl vs cloudinaryPublicId (HIGH-06)
        await expect(
            resumeService.uploadResume(
                {
                    name: 'Mismatched CV',
                    fileUrl: 'https://res.cloudinary.com/demo-cloud/raw/upload/v1/alumniconnect/resumes/other/stolen.pdf',
                    cloudinaryPublicId: 'alumniconnect/resumes/student123/mine',
                    fileType: 'application/pdf',
                },
                student
            )
        ).rejects.toMatchObject({ statusCode: 400 });

        // Reject non-resume Cloudinary extension e.g. .html/.svg (HIGH-06)
        await expect(
            resumeService.uploadResume(
                {
                    name: 'XSS HTML',
                    fileUrl: 'https://res.cloudinary.com/demo-cloud/raw/upload/v1/alumniconnect/resumes/student123/xss.html',
                    cloudinaryPublicId: 'alumniconnect/resumes/student123/xss',
                    fileType: 'application/pdf',
                },
                student
            )
        ).rejects.toMatchObject({ statusCode: 400 });
    });

    it('uploadResume rejects inline base64 fallback in production when Cloudinary is unconfigured', async () => {
        mockConfig.cloudinary.isConfigured = false;
        mockConfig.server.isProduction = true;

        const validPdf = `data:application/pdf;base64,${Buffer.from('%PDF-1.7\nbody').toString('base64')}`;
        await expect(
            resumeService.uploadResume({ name: 'Prod CV', fileData: validPdf }, student)
        ).rejects.toMatchObject({ statusCode: 400 });
    });

    it('deleteResume removes Cloudinary asset using stored cloudinaryPublicId and preserves raw extension fallback', async () => {
        Resume.findOneAndDelete.mockResolvedValue({
            _id: 'r1',
            isDefault: false,
            fileData: 'https://res.cloudinary.com/demo-cloud/raw/upload/v1/alumniconnect/resumes/student123/cv.pdf',
            cloudinaryPublicId: 'alumniconnect/resumes/student123/cv',
        });
        mockUploaderDestroy.mockResolvedValue({ result: 'ok' });

        await resumeService.deleteResume('r1', 'student123');
        expect(mockUploaderDestroy).toHaveBeenCalledWith(
            'alumniconnect/resumes/student123/cv',
            { resource_type: 'raw' }
        );

        // Auto-promotes newest remaining resume when deleting the default resume, and preserves .docx for legacy raw URLs
        jest.clearAllMocks();
        Resume.findOneAndDelete.mockResolvedValue({
            _id: 'r_def',
            isDefault: true,
            fileData: 'https://res.cloudinary.com/demo-cloud/raw/upload/v9/alumniconnect/resumes/student123/cv.docx',
            cloudinaryPublicId: '',
        });
        Resume.findOneAndUpdate.mockResolvedValue({ _id: 'r_next', isDefault: true });
        mockUploaderDestroy.mockResolvedValue({ result: 'ok' });

        await resumeService.deleteResume('r_def', 'student123');
        expect(Resume.findOneAndUpdate).toHaveBeenCalledWith(
            { student: 'student123' },
            { isDefault: true },
            { sort: { createdAt: -1 }, new: true }
        );
        expect(mockUploaderDestroy).toHaveBeenCalledWith(
            'alumniconnect/resumes/student123/cv.docx',
            { resource_type: 'raw' }
        );
    });
});
