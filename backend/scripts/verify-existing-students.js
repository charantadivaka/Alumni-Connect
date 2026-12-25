'use strict';

/**
 * One-time migration: mark all currently registered Pending students as Verified
 * so existing students retain full access before sub-admin verification applies
 * to future student signups.
 *
 * Usage:
 *   node backend/scripts/verify-existing-students.js --dry-run
 *   node backend/scripts/verify-existing-students.js
 */

require('dotenv').config();

const mongoose = require('mongoose');
const connectDB = require('../config/db');
const User = require('../models/User');

const run = async () => {
    const isDryRun = process.argv.includes('--dry-run');
    await connectDB();

    const filter = { role: 'student', verificationStatus: 'Pending' };
    const pendingCount = await User.countDocuments(filter);

    if (isDryRun) {
        console.log(`[Dry Run] Would mark ${pendingCount} existing pending student(s) as Verified.`);
    } else if (pendingCount === 0) {
        console.log('No pending students found. Nothing to update.');
    } else {
        const res = await User.updateMany(filter, {
            $set: {
                verificationStatus: 'Verified',
                verifiedAt: new Date(),
            },
        });
        console.log(`Updated ${res.modifiedCount} existing student(s) to Verified.`);
    }

    await mongoose.connection.close();
};

if (require.main === module) {
    run().catch(async (err) => {
        console.error('Migration failed:', err.message);
        if (mongoose.connection.readyState !== 0) {
            await mongoose.connection.close().catch(() => {});
        }
        process.exit(1);
    });
}

module.exports = { run };
