'use strict';

/**
 * Audit Log Service (Shared)
 * ──────────────────────────
 * Centralizes AuditLog creation with actor snapshots and college scoping
 * so logs remain readable even after a sub-admin account is deleted.
 */

const AuditLog = require('../../models/AuditLog');
const logger = require('../../config/logger');

const toId = (val) => {
    if (!val) return null;
    if (typeof val === 'object' && val._id) return val._id;
    return val;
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
        return await AuditLog.create(payload);
    } catch (err) {
        logger.error('[AuditLogService] Failed to record audit log', {
            action,
            actorId: actor?._id ? String(actor._id) : undefined,
            collegeId: resolvedCollegeId ? String(resolvedCollegeId) : undefined,
            error: err.message,
        });
        return null;
    }
};

module.exports = { recordAuditLog };
