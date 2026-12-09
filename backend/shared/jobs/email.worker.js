'use strict';

const { Worker } = require('bullmq');
const { redisClient } = require('../../config/redis');
const emailService = require('../../utils/emailService');
const { recordBullmqJob } = require('../../config/metrics');
const logger = require('../../config/logger');

let emailWorker = null;

/**
 * BullMQ Worker must also be created only after Redis is confirmed connected.
 * Deferred with the same pattern as email.queue.js.
 */
if (redisClient && !redisClient.isDummy) {
    const initWorker = () => {
        if (emailWorker || redisClient.status === 'end' || redisClient.status === 'close') return;

        emailWorker = new Worker('EmailQueue', async (job) => {
            const { type, payload, requestId } = job.data;
            const start = process.hrtime.bigint();
            return logger.runWithContext({ queue: 'EmailQueue', jobId: job.id, requestId }, async () => {
                try {
                    switch (type) {
                        case 'OTP':
                            await emailService._sendOtpEmail(payload.toEmail, payload.otp, payload.name);
                            break;
                        case 'RESET_PASSWORD':
                            await emailService._sendPasswordResetEmail(payload.toEmail, payload.resetLink, payload.name);
                            break;
                        case 'MENTORSHIP_ACCEPTED':
                            await emailService._sendMentorshipAcceptedEmail(payload.studentEmail, payload.studentName, payload.alumniName, payload.topic);
                            break;
                        case 'JOB_APPLICATION':
                            await emailService._sendJobApplicationEmail(payload.alumniEmail, payload.alumniName, payload.studentName, payload.jobTitle);
                            break;
                        default:
                            logger.warn('[BullMQ] Unknown email job type', { type });
                    }
                    recordBullmqJob('EmailQueue', type, 'completed', Number(process.hrtime.bigint() - start) / 1e9);
                } catch (err) {
                    recordBullmqJob('EmailQueue', type, 'failed', Number(process.hrtime.bigint() - start) / 1e9);
                    throw err;
                }
            });
        }, { connection: redisClient });

        globalThis[Symbol.for('alumni.emailWorker')] = emailWorker;

        emailWorker.on('completed', job => {
            // logger.debug('Email job completed', { queue: 'EmailQueue', jobId: job.id });
        });

        emailWorker.on('failed', (job, err) => {
            logger.error('[BullMQ] Email job failed', {
                queue: 'EmailQueue',
                jobId: job?.id,
                error: err.message,
            });
        });

        console.log('📨 BullMQ EmailWorker initialized');
    };

    // If already connected, init immediately; otherwise wait for the ready event
    if (redisClient.status === 'ready') {
        initWorker();
    } else {
        redisClient.once('connect', initWorker);
    }
}

module.exports = { get emailWorker() { return emailWorker; } };
