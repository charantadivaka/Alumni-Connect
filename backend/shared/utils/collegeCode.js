'use strict';

const crypto = require('crypto');
const College = require('../../models/College');

// Unambiguous uppercase alphanumeric alphabet (excludes 0, O, 1, I)
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;
const CODE_PREFIX = 'CLG';
const COLLEGE_CODE_REGEX = /^CLG-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;

/**
 * Generate a candidate human-readable College ID (e.g. CLG-7F3K9A).
 */
const generateCollegeCode = () => {
    const bytes = crypto.randomBytes(CODE_LENGTH);
    let suffix = '';
    for (let i = 0; i < CODE_LENGTH; i++) {
        suffix += ALPHABET[bytes[i] % ALPHABET.length];
    }
    return `${CODE_PREFIX}-${suffix}`;
};

/**
 * Generate a College ID guaranteed not to collide with an existing College.
 */
const generateUniqueCollegeCode = async (CollegeModel = College, maxAttempts = 10) => {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const candidate = generateCollegeCode();
        const existing = await CollegeModel.exists({ collegeCode: candidate });
        if (!existing) return candidate;
    }
    throw Object.assign(
        new Error('Failed to generate a unique college ID. Please try again.'),
        { statusCode: 500 }
    );
};

module.exports = {
    CODE_PREFIX,
    CODE_LENGTH,
    COLLEGE_CODE_REGEX,
    generateCollegeCode,
    generateUniqueCollegeCode,
};
