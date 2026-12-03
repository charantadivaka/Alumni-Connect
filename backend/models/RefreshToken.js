'use strict';

const mongoose = require('mongoose');

/**
 * RefreshToken — stores SHA-256 hashed opaque refresh tokens for rotation & revocation.
 * `familyId` tracks a login session chain so reuse of an already-rotated token
 * revokes the entire token family immediately.
 */
const refreshTokenSchema = new mongoose.Schema({
    userId:         { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    tokenHash:      { type: String, required: true, unique: true },
    familyId:       { type: String, required: true, index: true },
    isRevoked:      { type: Boolean, default: false },
    replacedByHash: { type: String, default: null },
    expiresAt:      { type: Date, required: true, index: { expires: 0 } },
}, { timestamps: true });

module.exports = mongoose.model('RefreshToken', refreshTokenSchema);
