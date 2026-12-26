'use strict';

/**
 * Audit Log Service (Shared)
 * ──────────────────────────
 * Centralizes AuditLog creation with actor snapshots and college scoping
 * so logs remain readable even after a sub-admin account is deleted.
 */

const crypto = require('crypto');
const AuditLog = require('../../models/AuditLog');
const logger = require('../../config/logger');

const GENESIS_HASH = '0'.repeat(64);

const toId = (val) => {
    if (!val) return null;
    if (typeof val === 'object' && val._id) return val._id;
    return val;
};

const toIdStr = (val) => {
    const resolved = toId(val);
    return resolved ? String(resolved) : '';
};

/** Compute deterministic SHA-256 hash chaining this entry to the previous hash. */
const computeAuditHash = (entry, prevHash = GENESIS_HASH) => {
    const canonical = JSON.stringify({
        prevHash: prevHash || GENESIS_HASH,
        adminId: toIdStr(entry?.adminId),
        actorRole: entry?.actorRole || 'admin',
        actorName: entry?.actorName || '',
        actorEmail: entry?.actorEmail || '',
        actorCollegeCode: entry?.actorCollegeCode || '',
        collegeId: toIdStr(entry?.collegeId),
        action: entry?.action || '',
        targetId: toIdStr(entry?.targetId),
        targetModel: entry?.targetModel || '',
        details: entry?.details || '',
        ip: entry?.ip || '',
    });
    return crypto.createHash('sha256').update(canonical).digest('hex');
};

/**
 * Verify hash-chain integrity across an ordered list of AuditLog entries (oldest → newest).
 */
const verifyAuditLogChain = (entries = []) => {
    if (!Array.isArray(entries) || entries.length === 0) {
        return { valid: true, brokenIndex: null, checked: 0 };
    }

    let expectedPrev = entries[0].prevHash || GENESIS_HASH;
    for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i];
        const actualPrev = entry.prevHash || GENESIS_HASH;
        if (actualPrev !== expectedPrev) {
            return { valid: false, brokenIndex: i, checked: i + 1 };
        }
        const expectedHash = computeAuditHash(entry, actualPrev);
        if (entry.entryHash !== expectedHash) {
            return { valid: false, brokenIndex: i, checked: i + 1 };
        }
        expectedPrev = entry.entryHash;
    }

    return { valid: true, brokenIndex: null, checked: entries.length };
};

const getLatestAuditHash = async () => {
    if (typeof AuditLog.findOne !== 'function') return GENESIS_HASH;
    try {
        const query = AuditLog.findOne({});
        const last = typeof query?.sort === 'function'
            ? await query.sort({ createdAt: -1, _id: -1 }).select('entryHash').lean()
            : await query;
        return last?.entryHash || GENESIS_HASH;
    } catch (_) {
        return GENESIS_HASH;
    }
};

const recordAuditLog = async ({
    actor,
    action,
    targetId = null,
    targetModel = undefined,
    details = '',
    ip = '',
    collegeId = null,
    actorRole = null,
    actorCollegeCode = null,
}) => {
    if (!actor?._id || !action) return null;

    const resolvedRole = actorRole || (actor.role === 'college_admin' ? 'college_admin' : 'admin');
    const resolvedCollegeId = toId(collegeId) ?? (resolvedRole === 'college_admin' ? toId(actor.college) : null);
    const resolvedCollegeCode = actorCollegeCode ?? (actor.collegeLoginId || '');

    const payload = {
        adminId: actor._id,
        actorRole: resolvedRole,
        actorName: actor.name || '',
        actorEmail: actor.email || '',
        actorCollegeCode: resolvedCollegeCode,
        collegeId: resolvedCollegeId,
        action,
        details,
        ip,
    };

    if (targetId) payload.targetId = targetId;
    if (targetModel) payload.targetModel = targetModel;

    try {
        const prevHash = await getLatestAuditHash();
        payload.prevHash = prevHash;
        payload.entryHash = computeAuditHash(payload, prevHash);
        return await AuditLog.create(payload);
    } catch (err) {
        try {
            require('../../config/metrics').recordAuditLogFailure();
        } catch (_) { /* metrics optional in isolated tests */ }
        logger.error('[AuditLogService] Failed to record audit log', {
            action,
            actorId: actor?._id ? String(actor._id) : undefined,
            collegeId: resolvedCollegeId ? String(resolvedCollegeId) : undefined,
            error: err.message,
        });
        return null;
    }
};

module.exports = {
    GENESIS_HASH,
    computeAuditHash,
    verifyAuditLogChain,
    recordAuditLog,
};
