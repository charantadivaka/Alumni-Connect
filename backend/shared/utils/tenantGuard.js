'use strict';

const User = require('../../models/User');

const toIdStr = (val) => {
    if (!val) return null;
    if (typeof val === 'object' && val._id) return val._id.toString();
    return val.toString();
};

/**
 * Hydrate minimal user security metadata (role, college, blockedUsers) when a route
 * passes an incomplete mock user or minimal token payload.
 */
const resolveActorContext = async (userOrId) => {
    if (!userOrId) return null;
    const id = toIdStr(userOrId);
    if (
        typeof userOrId === 'object' &&
        'role' in userOrId &&
        'college' in userOrId &&
        Array.isArray(userOrId.blockedUsers)
    ) {
        return userOrId;
    }
    const dbUser = await User.findById(id).select('role college blockedUsers isSuspended').lean();
    return dbUser || userOrId;
};

/**
 * Enforce college ownership on a resource (Event, Forum, Story, Job, etc.).
 * - Admins bypass college checks.
 * - Resources without a `college` (`null`/`undefined`) are treated as legacy/global.
 */
const assertCollegeAccess = (user, resourceCollege, message = 'Access restricted to members of the same college') => {
    if (user?.role === 'admin') return;
    const resCollegeId = toIdStr(resourceCollege);
    if (!resCollegeId) return;

    const userCollegeId = toIdStr(user?.college);
    if (!userCollegeId || userCollegeId !== resCollegeId) {
        throw Object.assign(new Error(message), { statusCode: 403 });
    }
};

/**
 * Enforce college boundary between two users (profiles, connections, referrals).
 * When either user belongs to a college, both must belong to the same college.
 */
const assertSameUserCollege = (userA, userB, message = 'Action restricted to members of the same college') => {
    if (userA?.role === 'admin') return;
    const colA = toIdStr(userA?.college);
    const colB = toIdStr(userB?.college);
    if (!colA && !colB) return;
    if (!colA || !colB || colA !== colB) {
        throw Object.assign(new Error(message), { statusCode: 403 });
    }
};

/**
 * Enforce bidirectional blocklist exclusion between two users.
 */
const assertNotBlocked = (userA, userB, message = 'Action not permitted due to block settings') => {
    if (userA?.role === 'admin') return;
    const idA = toIdStr(userA?._id || userA);
    const idB = toIdStr(userB?._id || userB);
    if (!idA || !idB) return;

    const aBlockedB = Array.isArray(userA?.blockedUsers) && userA.blockedUsers.some((b) => toIdStr(b) === idB);
    const bBlockedA = Array.isArray(userB?.blockedUsers) && userB.blockedUsers.some((b) => toIdStr(b) === idA);
    if (aBlockedB || bBlockedA) {
        throw Object.assign(new Error(message), { statusCode: 403 });
    }
};

module.exports = {
    toIdStr,
    resolveActorContext,
    assertCollegeAccess,
    assertSameUserCollege,
    assertNotBlocked,
};
