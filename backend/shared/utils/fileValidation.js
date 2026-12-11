'use strict';

const { BadRequestError } = require('./AppError');

const RESUME_MIMES = [
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
];

const IMAGE_MIMES = [
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif',
];

const ID_PROOF_MIMES = [...IMAGE_MIMES, 'application/pdf'];
const DESCRIPTION_FILE_MIMES = [...IMAGE_MIMES, ...RESUME_MIMES];

const isBlockedInternalHost = (hostname) => {
    const h = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (!h) return true;
    if (h === 'localhost' || h === '0.0.0.0' || h === '::1' || h.endsWith('.local') || h.endsWith('.internal')) {
        return true;
    }
    const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
    if (ipv4) {
        const [, a, b] = ipv4.map(Number);
        if (a === 10 || a === 127 || a === 0) return true;
        if (a === 169 && b === 254) return true;
        if (a === 192 && b === 168) return true;
        if (a === 172 && b >= 16 && b <= 31) return true;
    }
    if (h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80:')) return true;
    return false;
};

const isPublicHttpUrl = (val) => {
    if (!val || typeof val !== 'string') return false;
    try {
        const parsed = new URL(val.trim());
        if (!['http:', 'https:'].includes(parsed.protocol)) return false;
        return !isBlockedInternalHost(parsed.hostname);
    } catch {
        return false;
    }
};

/**
 * Validate optional asset field (base64 data URI via magic bytes, or safe external HTTP/HTTPS URL).
 */
const validateOptionalAsset = (value, { allowedMimes, maxBytes, label = 'File', allowHttpUrl = true }) => {
    if (value === undefined || value === null || value === '') return;
    if (typeof value !== 'string') {
        throw new BadRequestError(`Invalid ${label.toLowerCase()} format.`);
    }
    const trimmed = value.trim();
    if (!trimmed) return;
    if (/^data:/i.test(trimmed)) {
        validateBase64File(trimmed, { allowedMimes, maxBytes, label });
        return;
    }
    if (allowHttpUrl && isPublicHttpUrl(trimmed)) {
        return;
    }
    throw new BadRequestError(`Invalid ${label.toLowerCase()} URL or base64 data URI.`);
};

const startsWithBytes = (buf, bytes, offset = 0) => {
    if (!buf || buf.length < offset + bytes.length) return false;
    for (let i = 0; i < bytes.length; i++) {
        if (buf[offset + i] !== bytes[i]) return false;
    }
    return true;
};

const MAGIC_VALIDATORS = {
    'application/pdf': (buf) => startsWithBytes(buf, [0x25, 0x50, 0x44, 0x46, 0x2d]), // %PDF-
    'application/msword': (buf) =>
        startsWithBytes(buf, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), // OLE2 CDF
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': (buf) =>
        startsWithBytes(buf, [0x50, 0x4b, 0x03, 0x04]), // ZIP/OOXML (PK..)
    'image/jpeg': (buf) => startsWithBytes(buf, [0xff, 0xd8, 0xff]),
    'image/png': (buf) =>
        startsWithBytes(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    'image/gif': (buf) =>
        startsWithBytes(buf, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || // GIF87a
        startsWithBytes(buf, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]),   // GIF89a
    'image/webp': (buf) =>
        startsWithBytes(buf, [0x52, 0x49, 0x46, 0x46], 0) && // RIFF
        startsWithBytes(buf, [0x57, 0x45, 0x42, 0x50], 8),   // WEBP
};

const DATA_URI_REGEX = /^data:([a-zA-Z0-9.+_-]+\/[a-zA-Z0-9.+_-]+);base64,([A-Za-z0-9+/=\s]+)$/;

/**
 * Validate a base64 data URI against allowed MIME types, decoded size limits,
 * and actual binary magic bytes to prevent MIME-type spoofing.
 */
const validateBase64File = (dataUri, { allowedMimes, maxBytes, label = 'File' }) => {
    if (!dataUri || typeof dataUri !== 'string') {
        throw new BadRequestError(`${label} data is required.`);
    }

    const match = DATA_URI_REGEX.exec(dataUri.trim());
    if (!match) {
        throw new BadRequestError(`Invalid ${label.toLowerCase()} format. Expected a base64 data URI.`);
    }

    const mime = match[1].toLowerCase();
    const base64Body = match[2].replace(/\s+/g, '');

    if (!allowedMimes.includes(mime)) {
        throw new BadRequestError(`Unsupported ${label.toLowerCase()} type: ${mime}.`);
    }

    if (!base64Body || base64Body.length % 4 !== 0) {
        throw new BadRequestError(`Invalid base64 ${label.toLowerCase()} payload.`);
    }

    // Approximate decoded size before allocating full buffer
    const padding = base64Body.endsWith('==') ? 2 : base64Body.endsWith('=') ? 1 : 0;
    const approxBytes = (base64Body.length * 3) / 4 - padding;
    if (maxBytes && approxBytes > maxBytes) {
        const maxMb = (maxBytes / (1024 * 1024)).toFixed(1);
        throw new BadRequestError(`${label} file is too large (max ${maxMb}MB).`);
    }

    const buffer = Buffer.from(base64Body, 'base64');
    if (buffer.length === 0) {
        throw new BadRequestError(`${label} payload is empty.`);
    }
    if (maxBytes && buffer.length > maxBytes) {
        const maxMb = (maxBytes / (1024 * 1024)).toFixed(1);
        throw new BadRequestError(`${label} file is too large (max ${maxMb}MB).`);
    }

    const magicValidator = MAGIC_VALIDATORS[mime];
    if (!magicValidator || !magicValidator(buffer)) {
        throw new BadRequestError(
            `${label} contents do not match the declared file type (${mime}).`
        );
    }

    return {
        mime,
        buffer,
        byteLength: buffer.length,
    };
};

module.exports = {
    RESUME_MIMES,
    IMAGE_MIMES,
    ID_PROOF_MIMES,
    DESCRIPTION_FILE_MIMES,
    isPublicHttpUrl,
    validateBase64File,
    validateOptionalAsset,
};
