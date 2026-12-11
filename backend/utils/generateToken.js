const jwt = require('jsonwebtoken');
const config = require('../shared/config');

/**
 * Generate a signed JWT for the given userId.
 * Pure function — does NOT set any cookie.
 * Cookie-setting is handled by the controller (setTokenCookie).
 *
 * @param {string|ObjectId} userId - The user's MongoDB _id
 * @returns {string} Signed JWT token
 */
const generateToken = (userId) => {
    return jwt.sign({ id: userId }, config.jwt.secret || process.env.JWT_SECRET, {
        expiresIn: config.jwt.expiresIn || '30d',
    });
};

/**
 * Generate a short-lived, single-purpose token scoped strictly to Socket.IO handshakes.
 * Enables WebSocket authentication on split-origin deployments (e.g. Vercel + Render)
 * without keeping long-lived session tokens in client JS storage.
 */
const generateSocketToken = (userId) => {
    return jwt.sign(
        { id: userId, purpose: 'socket' },
        config.jwt.secret || process.env.JWT_SECRET,
        { expiresIn: '2m' }
    );
};

generateToken.generateSocketToken = generateSocketToken;

module.exports = generateToken;
