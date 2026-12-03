const jwt = require('jsonwebtoken');
const User = require('../models/User');
const College = require('../models/College');
const { jwt: jwtConfig } = require('../shared/config');
const { getRedisClient } = require('../config/redis');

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

    const college = await College.findById(collegeId).select('subscriptionStatus name').lean();
    if (college && rc && !rc.isDummy) {
        rc.setex(cacheKey, COLLEGE_STATUS_TTL_SEC, JSON.stringify(college)).catch(() => {});
    }
    return college;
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

        const decoded = jwt.verify(token, jwtConfig.secret || process.env.JWT_SECRET);
        const user = await User.findById(decoded.id).select('-password');

        if (!user) {
            return res.status(401).json({ message: 'User no longer exists' });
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
                if (college.subscriptionStatus !== 'Active') {
                    // Allow /api/auth/me and /api/auth/logout so the user can still be loaded and log out
                    const path = req.originalUrl || req.url;
                    if (!path.includes('/api/auth/me') && !path.includes('/api/auth/logout')) {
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
        return res.status(401).json({ message: 'Token invalid or expired' });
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

module.exports = { protect, roleCheck };
