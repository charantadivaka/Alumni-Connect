const winston = require('winston');
const { server: serverConfig } = require('../shared/config');

const logger = winston.createLogger({
    level: serverConfig.isProduction ? 'info' : 'debug',
    format: winston.format.combine(
        winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
        winston.format.errors({ stack: true }),
        winston.format.splat(),
        winston.format.json()
    ),
    defaultMeta: { service: 'alumni-network-backend' },
    transports: [
        new winston.transports.File({
            filename: 'logs/error.log',
            level: 'error',
            maxsize: 5 * 1024 * 1024,
            maxFiles: 5,
        }),
        new winston.transports.File({
            filename: 'logs/combined.log',
            maxsize: 10 * 1024 * 1024,
            maxFiles: 5,
        }),
        // Always emit to Console so Docker / Render / Kubernetes capture stdout/stderr
        new winston.transports.Console({
            format: serverConfig.isProduction
                ? winston.format.combine(winston.format.timestamp(), winston.format.json())
                : winston.format.combine(winston.format.colorize(), winston.format.simple()),
        }),
    ],
});

module.exports = logger;
