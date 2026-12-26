'use strict';

const { createBullBoard } = require('@bull-board/api');
const { BullMQAdapter } = require('@bull-board/api/bullMQAdapter');
const { ExpressAdapter } = require('@bull-board/express');
const { protect, roleCheck } = require('../../middleware/authMiddleware');
const { swaggerCspHeader } = require('../config/csp');

const getLiveQueues = () => [
    globalThis[Symbol.for('alumni.emailQueue')],
    globalThis[Symbol.for('alumni.searchSyncQueue')],
    globalThis[Symbol.for('alumni.deadLetterQueue')],
].filter(Boolean);

/**
 * Mount an admin-only Bull Board UI at `basePath` (default `/admin/queues`).
 * Lazily binds live BullMQ queues on first request so Redis startup order does not matter.
 */
const mountBullBoard = (app, basePath = '/admin/queues') => {
    let boardRouter = null;

    app.use(
        basePath,
        protect,
        roleCheck(['admin']),
        (req, res, next) => {
            res.setHeader('Content-Security-Policy', swaggerCspHeader);
            next();
        },
        (req, res, next) => {
            if (!boardRouter) {
                const queues = getLiveQueues();
                if (queues.length === 0) {
                    return res.status(503).json({
                        message: 'Job queues are unavailable (Redis is not connected).',
                    });
                }
                const serverAdapter = new ExpressAdapter();
                serverAdapter.setBasePath(basePath);
                createBullBoard({
                    queues: queues.map((q) => new BullMQAdapter(q)),
                    serverAdapter,
                });
                boardRouter = serverAdapter.getRouter();
            }
            return boardRouter(req, res, next);
        }
    );
};

module.exports = { mountBullBoard, getLiveQueues };
