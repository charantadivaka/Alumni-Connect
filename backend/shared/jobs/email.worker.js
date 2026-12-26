'use strict';

const { Worker } = require('bullmq');
const redisModule = require('../../config/redis');
const emailService = require('../../utils/emailService');
const { recordBullmqJob } = require('../../config/metrics');
const { isJobExhausted, moveToDeadLetter } = require('./dlq.queue');
const logger = require('../../config/logger');

const readRedisClient = () =>
    (typeof redisModule.getRedisClient === 'function' ? redisModule.getRedisClient() : redisModule.redisClient);

let emailWorker = null;
let emailWorkerConnection = null;

/**
 * BullMQ Worker uses a dedicated Redis connection once Redis is ready.
 */
const liveClient = readRedisClient();
if (liveClient && !liveClient.isDummy) {
    const initWorker = () => {
        const current = readRedisClient();
        if (emailWorker || !current || current.isDummy || current.status === 'end' || current.status === 'close') return;

        emailWorkerConnection = (typeof redisModule.createDedicatedRedisConnection === 'function'
            ? redisModule.createDedicatedRedisConnection()
            : null) || current;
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
                        case 'COLLEGE_ADMIN_WELCOME':
                            await emailService._sendCollegeAdminWelcomeEmail(
                                payload.toEmail,
                                payload.collegeName,
                                payload.collegeCode,
                                payload.setupLink,
                                payload.loginUrl
                            );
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
        }, { connection: emailWorkerConnection });

        globalThis[Symbol.for('alumni.emailWorker')] = emailWorker;

        emailWorker.on('completed', job => {
            // logger.debug('Email job completed', { queue: 'EmailQueue', jobId: job.id });
        });

        emailWorker.on('failed', (job, err) => {
            logger.error('[BullMQ] Email job failed', {
                queue: 'EmailQueue',
                jobId: job?.id,
                attemptsMade: job?.attemptsMade,
                error: err.message,
            });
            if (isJobExhausted(job)) {
                moveToDeadLetter('EmailQueue', job, err).catch(() => {});
            }
        });

        logger.info('BullMQ EmailWorker initialized', { queue: 'EmailQueue' });
    };

    if (liveClient.status === 'ready') {
        initWorker();
    } else if (typeof liveClient.once === 'function') {
        liveClient.once('ready', initWorker);
    }
}

module.exports = {
    get emailWorker() { return emailWorker; },
    get emailWorkerConnection() { return emailWorkerConnection; },
};
