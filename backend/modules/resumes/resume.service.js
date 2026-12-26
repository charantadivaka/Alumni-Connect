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
const { breakers } = require('../../shared/utils/circuitBreaker');
const { withTransaction, sessionOpts } = require('../../shared/utils/withTransaction');
const logger = require('../../config/logger');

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
            const result = await breakers.cloudinary.execute(
                () => cloudinary.uploader.upload(fileData, {
                    folder: getResumeFolder(studentUser._id),
                    resource_type: 'auto',
                    allowed_formats: ALLOWED_RESUME_FORMATS,
                }),
                { label: 'cloudinary.uploader.upload' }
            );
            finalFileData = result.secure_url;
            finalPublicId = result.public_id || '';
        }
    }

    const count = await Resume.countDocuments({ student: studentUser._id });
    const baseDoc = {
        student:            studentUser._id,
        name:               String(name).trim(),
        fileData:           finalFileData,
        cloudinaryPublicId: finalPublicId,
        fileType:           resolvedMime,
        isDefault:          count === 0,
    };

    try {
        return await Resume.create(baseDoc);
    } catch (err) {
        // Handle concurrent first-upload race hitting partial unique index on { student, isDefault: true }
        if (err?.code === 11000 && baseDoc.isDefault) {
            return Resume.create({ ...baseDoc, isDefault: false });
        }
        throw err;
    }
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

const extractCloudinaryPath = (fileUrl) => {
    if (!fileUrl || !fileUrl.includes('cloudinary.com')) return null;
    const urlParts = fileUrl.split('/');
    const uploadIndex = urlParts.indexOf('upload');
    if (uploadIndex === -1) return null;
    const isRaw = urlParts[uploadIndex - 1] === 'raw';
    const afterUpload = urlParts.slice(uploadIndex + 1);
    const startIdx = /^v\d+$/.test(afterUpload[0] || '') ? 1 : 0;
    const withExt = afterUpload.slice(startIdx).join('/').split('?')[0];
    const withoutExt = withExt.replace(/\.[^/.]+$/, '');
    return { isRaw, withExt, withoutExt };
};

/** Delete a resume's Cloudinary asset, preserving raw extensions when required. */
const destroyCloudinaryResumeAsset = async (resume) => {
    if (!cloudinaryConfig.isConfigured) return;
    if (!resume?.cloudinaryPublicId && !resume?.fileData?.includes('cloudinary.com')) return;

    try {
        const cloudinary = require('../../config/cloudinary');
        const parsed = extractCloudinaryPath(resume.fileData);
        const storedId = resume.cloudinaryPublicId || '';

        const destroyAsset = (publicId, resourceType) => breakers.cloudinary.execute(
            () => cloudinary.uploader.destroy(publicId, { resource_type: resourceType }),
            { label: 'cloudinary.uploader.destroy' }
        );

        if (storedId) {
            const res = await destroyAsset(storedId, 'raw');
            if (res?.result === 'not found') {
                if (parsed?.isRaw && parsed.withExt && parsed.withExt !== storedId) {
                    const rawWithExtRes = await destroyAsset(parsed.withExt, 'raw');
                    if (rawWithExtRes?.result !== 'not found') return;
                }
                await destroyAsset(storedId.replace(/\.[^/.]+$/, ''), 'image');
            }
            return;
        }

        if (parsed?.isRaw && parsed.withExt) {
            const res = await destroyAsset(parsed.withExt, 'raw');
            if (res?.result === 'not found' && parsed.withoutExt) {
                await destroyAsset(parsed.withoutExt, 'image');
            }
        } else if (parsed?.withoutExt) {
            const res = await destroyAsset(parsed.withoutExt, 'image');
            if (res?.result === 'not found' && parsed.withExt) {
                await destroyAsset(parsed.withExt, 'raw');
            }
        }
    } catch (err) {
        logger.warn('[Cloudinary] Failed to delete old resume', { error: err.message });
    }
};

/** Set a resume as default atomically (checks ownership before clearing others). */
const setDefault = async (resumeId, userId) => withTransaction(async (session) => {
    const opts = sessionOpts(session);
    const findQuery = Resume.findOne({ _id: resumeId, student: userId });
    const target = opts && typeof findQuery?.session === 'function'
        ? await findQuery.session(session)
        : await findQuery;
    if (!target) throw new NotFoundError('Resume not found');

    if (opts) {
        await Resume.updateMany(
            { student: userId, _id: { $ne: resumeId }, isDefault: true },
            { isDefault: false },
            opts
        );
    } else {
        await Resume.updateMany(
            { student: userId, _id: { $ne: resumeId }, isDefault: true },
            { isDefault: false }
        );
    }
    target.isDefault = true;
    await (opts ? target.save(opts) : target.save());
    return target;
}, { label: 'resume.setDefault' });

/** Delete a resume, auto-promote newest remaining default if needed, and clean up Cloudinary asset. */
const deleteResume = async (resumeId, userId) => {
    const resume = await Resume.findOneAndDelete({ _id: resumeId, student: userId });
    if (!resume) throw new NotFoundError('Not found or not authorized');

    if (resume.isDefault && typeof Resume.findOneAndUpdate === 'function') {
        await Resume.findOneAndUpdate(
            { student: userId },
            { isDefault: true },
            { sort: { createdAt: -1 }, new: true }
        );
    }

    await destroyCloudinaryResumeAsset(resume);
};

module.exports = {
    getUploadSignature,
    uploadResume,
    getMyResumes,
    getResumeById,
    setDefault,
    deleteResume,
    destroyCloudinaryResumeAsset,
};
