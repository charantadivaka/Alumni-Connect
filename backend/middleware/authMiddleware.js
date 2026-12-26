const jwt = require('jsonwebtoken');
const User = require('../models/User');
const College = require('../models/College');
const { jwt: jwtConfig } = require('../shared/config');
const { getRedisClient } = require('../config/redis');
const logger = require('../config/logger');

const COLLEGE_STATUS_TTL_SEC = 60;

const getCollegeStatus = async (collegeId) => {
    const rc = getRedisClient();
    const cacheKey = `college:status:${collegeId}`;
    if (rc && !rc.isDummy) {
        try {
            const cached = await rc.get(cacheKey);
            if (cached) return JSON.parse(cached);
        } catch (_) { /* fallback to DB */ }
    }

    const college = await College.findById(collegeId)
        .select('subscriptionStatus subscriptionExpiry isActive name')
        .lean();
    if (college && rc && !rc.isDummy) {
        rc.setex(cacheKey, COLLEGE_STATUS_TTL_SEC, JSON.stringify(college)).catch(() => {});
    }
    return college;
};

const isCollegeSubscriptionBlocked = (college) => {
    if (!college) return false;
    const isExpiredByDate =
        college.subscriptionExpiry &&
        new Date(college.subscriptionExpiry).getTime() < Date.now();
    return (
        college.isActive === false ||
        college.subscriptionStatus !== 'Active' ||
        Boolean(isExpiredByDate)
    );
};

const protect = async (req, res, next) => {
    try {
        let token;

        // Check Authorization header first, then cookie
        if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
            token = req.headers.authorization.split(' ')[1];
        } else if (req.cookies && req.cookies.jwt) {
            token = req.cookies.jwt;
        }

        if (!token) {
            return res.status(401).json({ message: 'Not authorized, no token' });
        }

        const decoded = jwt.verify(token, jwtConfig.secret);
        if (decoded.purpose === 'socket') {
            return res.status(401).json({ message: 'Socket token cannot be used for HTTP API requests' });
        }
        const user = await User.findById(decoded.id).select('-password');

        if (!user) {
            return res.status(401).json({ message: 'User no longer exists' });
        }

        if (typeof logger.setLogContext === 'function') {
            logger.setLogContext({
                userId: user._id ? String(user._id) : undefined,
                role: user.role,
                collegeId: user.college ? String(user.college?._id || user.college) : undefined,
            });
        }

        if (user.isSuspended) {
            return res.status(403).json({ message: 'Account suspended. Contact admin.' });
        }

        // Invalidate tokens issued before the user's most recent password change/reset
        if (user.passwordChangedAt && decoded.iat) {
            const changedAtSec = Math.floor(new Date(user.passwordChangedAt).getTime() / 1000);
            if (decoded.iat < changedAtSec) {
                return res.status(401).json({ message: 'Session expired. Please log in again.' });
            }
        }

        // Student Access Control: check college subscription status (Redis-cached 60s)
        if (user.role === 'student' && user.college) {
            const college = await getCollegeStatus(user.college);
            if (college) {
                req.college = college; // Available to routes that need the college status
                if (isCollegeSubscriptionBlocked(college)) {
                    // Match normalized route path (strip query string) so ?/api/auth/me cannot bypass the gate
                    const rawPath = (req.baseUrl || req.path)
                        ? `${req.baseUrl || ''}${req.path || ''}`
                        : (req.originalUrl || req.url || '');
                    const cleanPath = rawPath.split('?')[0].replace(/\/+$/, '');
                    if (cleanPath !== '/api/auth/me' && cleanPath !== '/api/auth/logout') {
                        return res.status(403).json({
                            message: 'College subscription is not active.',
                            code: 'COLLEGE_SUBSCRIPTION_EXPIRED'
                        });
                    }
                }
            }
        }

        req.user = user;
        next();
    } catch (err) {
        if (err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError' || err.name === 'NotBeforeError') {
            return res.status(401).json({ message: 'Token invalid or expired' });
        }
        return next(err);
    }
};

const roleCheck = (roles) => {
    return (req, res, next) => {
        if (!req.user || !roles.includes(req.user.role)) {
            return res.status(403).json({ message: 'Forbidden: Insufficient privileges' });
        }
        next();
    };
};

module.exports = { protect, roleCheck, getCollegeStatus, isCollegeSubscriptionBlocked };
