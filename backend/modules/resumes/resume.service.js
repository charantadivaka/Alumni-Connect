'use strict';

/**
 * Resume Service
 * ──────────────
 * Business logic for user resumes.
 */

const Resume = require('../../models/Resume');
const { cloudinary: cloudinaryConfig } = require('../../shared/config');
const { BadRequestError, ForbiddenError, NotFoundError } = require('../../shared/utils/AppError');
const { RESUME_MIMES, validateBase64File } = require('../../shared/utils/fileValidation');

const MAX_RESUME_BYTES = Math.floor(3.5 * 1024 * 1024); // ~3.5MB decoded (~4.7MB base64)

/**
 * Upload a resume (Cloudinary if configured, else base64 DB store).
 */
const uploadResume = async (data, studentUser) => {
    const { name, fileData, fileType } = data;
    if (!name || !String(name).trim()) {
        throw new BadRequestError('Resume name is required');
    }

    const { mime } = validateBase64File(fileData, {
        allowedMimes: RESUME_MIMES,
        maxBytes: MAX_RESUME_BYTES,
        label: 'Resume',
    });

    let finalFileData = fileData;

    if (cloudinaryConfig.isConfigured) {
        const cloudinary = require('../../config/cloudinary');
        const result = await cloudinary.uploader.upload(fileData, {
            folder: 'alumniconnect/resumes',
            resource_type: 'auto',
        });
        finalFileData = result.secure_url;
    }

    const count = await Resume.countDocuments({ student: studentUser._id });
    const isDefault = count === 0;

    return Resume.create({
        student:  studentUser._id,
        name:     String(name).trim(),
        fileData: finalFileData,
        fileType: fileType || mime,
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

    if (cloudinaryConfig.isConfigured && resume.fileData?.includes('cloudinary.com')) {
        try {
            const cloudinary = require('../../config/cloudinary');
            const urlParts = resume.fileData.split('/');
            const uploadIndex = urlParts.indexOf('upload');
            if (uploadIndex !== -1) {
                const pathAfterUpload = urlParts.slice(uploadIndex + 2).join('/');
                const publicId = pathAfterUpload.replace(/\.[^/.]+$/, '');
                await cloudinary.uploader.destroy(publicId, { resource_type: 'raw' });
            }
        } catch (err) {
            console.warn('[Cloudinary] Failed to delete old resume:', err.message);
        }
    }
};

module.exports = { uploadResume, getMyResumes, getResumeById, setDefault, deleteResume };
