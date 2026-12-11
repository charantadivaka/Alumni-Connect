'use strict';

/**
 * Resume Service
 * ──────────────
 * Business logic for user resumes.
 */

const Resume = require('../../models/Resume');
const { cloudinary: cloudinaryConfig, server: serverConfig } = require('../../shared/config');
const { BadRequestError, ForbiddenError, NotFoundError } = require('../../shared/utils/AppError');
const { RESUME_MIMES, validateBase64File } = require('../../shared/utils/fileValidation');

const MAX_RESUME_BYTES = Math.floor(3.5 * 1024 * 1024); // ~3.5MB decoded (~4.7MB base64)

const getResumeFolder = (userId) => `alumniconnect/resumes/${userId}`;

/**
 * Generate a signed Cloudinary upload payload so clients can upload resumes
 * directly to Cloudinary without sending multi-MB base64 bodies through Express.
 */
const ALLOWED_RESUME_FORMATS = ['pdf', 'doc', 'docx'];
const ALLOWED_FORMATS_STR = ALLOWED_RESUME_FORMATS.join(',');

const getUploadSignature = (studentUser) => {
    if (!cloudinaryConfig.isConfigured) {
        return { configured: false };
    }

    const cloudinary = require('../../config/cloudinary');
    const timestamp = Math.round(Date.now() / 1000);
    const folder = getResumeFolder(studentUser._id);
    const signature = cloudinary.utils.api_sign_request(
        { timestamp, folder, allowed_formats: ALLOWED_FORMATS_STR },
        cloudinaryConfig.apiSecret
    );

    return {
        configured: true,
        signature,
        timestamp,
        folder,
        allowedFormats: ALLOWED_FORMATS_STR,
        cloudName: cloudinaryConfig.cloudName,
        apiKey: cloudinaryConfig.apiKey,
        uploadUrl: `https://api.cloudinary.com/v1_1/${cloudinaryConfig.cloudName}/auto/upload`,
    };
};

const validateCloudinaryResumeRef = (fileUrl, cloudinaryPublicId, userId) => {
    if (!cloudinaryConfig.isConfigured) {
        throw new BadRequestError('Cloudinary direct upload is not configured.');
    }
    let parsed;
    try {
        parsed = new URL(fileUrl);
    } catch {
        throw new BadRequestError('Invalid resume URL.');
    }
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'res.cloudinary.com') {
        throw new BadRequestError('Resume URL must reference the configured Cloudinary account.');
    }

    const expectedFolderPrefix = `${getResumeFolder(userId)}/`;
    if (
        !cloudinaryPublicId ||
        typeof cloudinaryPublicId !== 'string' ||
        !cloudinaryPublicId.startsWith(expectedFolderPrefix) ||
        cloudinaryPublicId.includes('..')
    ) {
        throw new BadRequestError('Invalid Cloudinary asset reference.');
    }

    const safePath = decodeURIComponent(parsed.pathname);
    const match = safePath.match(/^\/([^/]+)\/(?:raw|image|auto)\/upload\/(?:v\d+\/)?(.+)$/);
    if (!match || match[1] !== cloudinaryConfig.cloudName) {
        throw new BadRequestError('Resume URL must reference the configured Cloudinary account.');
    }

    const assetTail = match[2];
    const assetWithoutExt = assetTail.replace(/\.[^/.]+$/, '');
    if (assetTail !== cloudinaryPublicId && assetWithoutExt !== cloudinaryPublicId) {
        throw new BadRequestError('Resume URL does not match the uploaded Cloudinary asset reference.');
    }

    const extMatch = assetTail.match(/\.([a-z0-9]+)$/i);
    if (extMatch && !ALLOWED_RESUME_FORMATS.includes(extMatch[1].toLowerCase())) {
        throw new BadRequestError('Only PDF, DOC, and DOCX resume assets are permitted.');
    }
};

/**
 * Upload a resume via pre-signed Cloudinary metadata or validated base64 fallback.
 */
const uploadResume = async (data, studentUser) => {
    const { name, fileData, fileUrl, cloudinaryPublicId, fileType } = data;
    if (!name || !String(name).trim()) {
        throw new BadRequestError('Resume name is required');
    }

    let finalFileData;
    let finalPublicId = '';
    let resolvedMime = fileType || 'application/pdf';

    if (fileUrl) {
        if (!RESUME_MIMES.includes(resolvedMime)) {
            throw new BadRequestError('Only PDF, DOC, and DOCX resume files are accepted.');
        }
        validateCloudinaryResumeRef(fileUrl, cloudinaryPublicId, studentUser._id);
        finalFileData = fileUrl;
        finalPublicId = cloudinaryPublicId;
    } else {
        if (serverConfig.isProduction && !cloudinaryConfig.isConfigured) {
            throw new BadRequestError('Inline base64 resume storage is disabled in production.');
        }

        const { mime } = validateBase64File(fileData, {
            allowedMimes: RESUME_MIMES,
            maxBytes: MAX_RESUME_BYTES,
            label: 'Resume',
        });
        resolvedMime = fileType || mime;
        finalFileData = fileData;

        if (cloudinaryConfig.isConfigured) {
            const cloudinary = require('../../config/cloudinary');
            const result = await cloudinary.uploader.upload(fileData, {
                folder: getResumeFolder(studentUser._id),
                resource_type: 'auto',
                allowed_formats: ALLOWED_RESUME_FORMATS,
            });
            finalFileData = result.secure_url;
            finalPublicId = result.public_id || '';
        }
    }

    const count = await Resume.countDocuments({ student: studentUser._id });
    const isDefault = count === 0;

    return Resume.create({
        student:            studentUser._id,
        name:               String(name).trim(),
        fileData:           finalFileData,
        cloudinaryPublicId: finalPublicId,
        fileType:           resolvedMime,
        isDefault,
    });
};

/** Get resumes for a user without file payload. */
const getMyResumes = async (userId) => {
    return Resume.find({ student: userId })
        .select('-fileData')
        .sort({ createdAt: -1 });
};

/** Get full resume with payload. */
const getResumeById = async (resumeId, user) => {
    const resume = await Resume.findById(resumeId);
    if (!resume) throw new NotFoundError('Resume not found');

    if (resume.student.toString() !== user._id.toString() && user.role !== 'admin') {
        throw new ForbiddenError('Not authorized');
    }

    return resume;
};

/** Set a resume as default (checks ownership before clearing others). */
const setDefault = async (resumeId, userId) => {
    const target = await Resume.findOne({ _id: resumeId, student: userId });
    if (!target) throw new NotFoundError('Resume not found');

    await Resume.updateMany({ student: userId, _id: { $ne: resumeId } }, { isDefault: false });
    target.isDefault = true;
    await target.save();
    return target;
};

/** Delete a resume (and clean up Cloudinary asset if applicable). */
const deleteResume = async (resumeId, userId) => {
    const resume = await Resume.findOneAndDelete({ _id: resumeId, student: userId });
    if (!resume) throw new NotFoundError('Not found or not authorized');

    if (cloudinaryConfig.isConfigured && (resume.cloudinaryPublicId || resume.fileData?.includes('cloudinary.com'))) {
        try {
            const cloudinary = require('../../config/cloudinary');
            let publicId = resume.cloudinaryPublicId;
            if (!publicId) {
                const urlParts = resume.fileData.split('/');
                const uploadIndex = urlParts.indexOf('upload');
                if (uploadIndex !== -1) {
                    const pathAfterUpload = urlParts.slice(uploadIndex + 2).join('/');
                    publicId = pathAfterUpload.replace(/\.[^/.]+$/, '');
                }
            }
            if (publicId) {
                const res = await cloudinary.uploader.destroy(publicId, { resource_type: 'raw' });
                if (res?.result === 'not found') {
                    await cloudinary.uploader.destroy(publicId, { resource_type: 'image' });
                }
            }
        } catch (err) {
            console.warn('[Cloudinary] Failed to delete old resume:', err.message);
        }
    }
};

module.exports = { getUploadSignature, uploadResume, getMyResumes, getResumeById, setDefault, deleteResume };
