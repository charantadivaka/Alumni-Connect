'use strict';

/**
 * Migration: mark existing Pending students as Verified prior to enforcing
 * sub-admin verification on new student signups.
 * Replaces ad-hoc runs of backend/scripts/verify-existing-students.js.
 */

const MIGRATION_TAG = '20261226000000-verify-existing-students';

module.exports = {
    async up(db) {
        await db.collection('users').updateMany(
            { role: 'student', verificationStatus: 'Pending' },
            {
                $set: {
                    verificationStatus: 'Verified',
                    verifiedAt: new Date(),
                    verifiedByMigration: MIGRATION_TAG,
                },
            }
        );
    },

    async down(db) {
        await db.collection('users').updateMany(
            { role: 'student', verifiedByMigration: MIGRATION_TAG },
            {
                $set: { verificationStatus: 'Pending' },
                $unset: { verifiedAt: '', verifiedByMigration: '' },
            }
        );
    },
};
