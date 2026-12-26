'use strict';

/**
 * Central Application Configuration
 * ─────────────────────────────────
 * ALL process.env access happens here and ONLY here.
 * Every other module should import from this file instead of
 * reading process.env directly.
 *
 * dotenv must be called before this module is required.
 * It is called at the very top of server.js.
 */

const path = require('path');

const normalizeOrigin = (origin) => String(origin || '').trim().replace(/\/+$/, '');

const buildAllowedOrigins = ({ clientUrl, clientOriginsRaw, isProduction }) => {
    const origins = [
        normalizeOrigin(clientUrl),
        ...String(clientOriginsRaw || '')
            .split(',')
            .map(normalizeOrigin),
    ].filter(Boolean);

    if (!isProduction) {
        origins.push('http://localhost:5173', 'http://127.0.0.1:5173');
    }

    return [...new Set(origins)];
};

const isProductionEnv = process.env.NODE_ENV === 'production';
const normalizedClientUrl = normalizeOrigin(process.env.CLIENT_URL || 'http://localhost:5173');

const config = {
    // ── Server ──────────────────────────────────────────────────────────────────
    server: {
        port: parseInt(process.env.PORT, 10) || 5000,
        nodeEnv: process.env.NODE_ENV || 'development',
        clientUrl: normalizedClientUrl,
        apiPublicUrl: normalizeOrigin(process.env.API_PUBLIC_URL || ''),
        enableSwagger: process.env.ENABLE_SWAGGER === 'true',
        allowedOrigins: buildAllowedOrigins({
            clientUrl: normalizedClientUrl,
            clientOriginsRaw: process.env.CLIENT_ORIGINS,
            isProduction: isProductionEnv,
        }),
        trustProxyHops: Number.isNaN(parseInt(process.env.TRUST_PROXY_HOPS, 10))
            ? 1
            : Math.max(0, parseInt(process.env.TRUST_PROXY_HOPS, 10)),
        isProduction: isProductionEnv,
        isDevelopment: !isProductionEnv,
    },

    // ── Background Workers ───────────────────────────────────────────────────────
    // Set RUN_EMBEDDED_WORKERS=true on single-service hosts (e.g. Render Web Service
    // without a dedicated `node worker.js` Background Worker) so BullMQ jobs drain.
    workers: {
        runEmbedded: process.env.RUN_EMBEDDED_WORKERS === 'true',
    },

    // ── Database ─────────────────────────────────────────────────────────────────
    database: {
        uri: process.env.MONGO_URI || 'mongodb://localhost:27017/alumni-network',
    },

    // ── JWT ───────────────────────────────────────────────────────────────────────
    jwt: {
        secret: process.env.JWT_SECRET,
        expiresIn: process.env.JWT_ACCESS_EXPIRES_IN || '15m',
        cookieMaxAge: 15 * 60 * 1000, // 15 minutes in ms
        refreshExpiresInDays: 7,
        refreshCookieMaxAge: 7 * 24 * 60 * 60 * 1000, // 7 days in ms
    },

    // ── Redis ─────────────────────────────────────────────────────────────────────
    redis: {
        url: process.env.REDIS_URL || null,
        host: process.env.REDIS_HOST || 'localhost',
        hostConfigured: Boolean(process.env.REDIS_HOST),
        port: parseInt(process.env.REDIS_PORT, 10) || 6379,
    },

    // ── Elasticsearch ─────────────────────────────────────────────────────────────
    elasticsearch: {
        node: process.env.ELASTICSEARCH_NODE || null,
        apiKey: process.env.ELASTICSEARCH_API_KEY || null,
    },

    // ── Cloudinary ───────────────────────────────────────────────────────────────
    cloudinary: {
        cloudName: process.env.CLOUDINARY_CLOUD_NAME || null,
        apiKey: process.env.CLOUDINARY_API_KEY || null,
        apiSecret: process.env.CLOUDINARY_API_SECRET || null,
        isConfigured: !!process.env.CLOUDINARY_CLOUD_NAME,
    },

    // ── Email / SMTP ─────────────────────────────────────────────────────────────
    email: {
        host: process.env.SMTP_HOST || 'smtp.gmail.com',
        port: parseInt(process.env.SMTP_PORT, 10) || 587,
        secure: process.env.SMTP_SECURE === 'true',
        user: process.env.SMTP_USER || null,
        pass: process.env.SMTP_PASS || null,
        from: process.env.SMTP_USER
            ? `"AlumniConnect" <${process.env.SMTP_USER}>`
            : '"AlumniConnect" <noreply@alumniconnect.dev>',
        isConfigured: !!process.env.SMTP_USER && !!process.env.SMTP_PASS,
    },

    // ── Admin Credentials ────────────────────────────────────────────────────────
    // CRIT-01: Password is stored as a bcrypt hash, never plaintext.
    // To generate: node -e "require('bcrypt').hash('YourPassword',12).then(console.log)"
    admin: {
        username: process.env.ADMIN_USERNAME || 'Admin',
        passwordHash: process.env.ADMIN_PASSWORD_HASH || null,
        email: process.env.ADMIN_EMAIL || 'admin@college.edu',
    },

    // ── Razorpay ─────────────────────────────────────────────────────────────────
    razorpay: {
        keyId: process.env.RAZORPAY_KEY_ID || null,
        keySecret: process.env.RAZORPAY_KEY_SECRET || null,
        webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || null,
        isConfigured: !!(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET),
    },

    // ── Observability / Metrics ───────────────────────────────────────────────────
    metrics: {
        token: process.env.METRICS_TOKEN || null,
    },

    // ── Rate Limiting ─────────────────────────────────────────────────────────────
    rateLimit: {
        globalMax: parseInt(process.env.RATE_LIMIT_MAX, 10) || 300,
        windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS, 10) || 15 * 60 * 1000,
    },
};

// ── Startup validation ────────────────────────────────────────────────────────
// CRIT-05: Crash hard in production when critical secrets are missing or insecure.
// In development these produce prominent warnings instead of crashes so the server
// can still start with partial configuration during local testing.
const INSECURE_JWT_PLACEHOLDER = 'change_this_to_a_long_random_string_min_32_chars';
const errors = [];

// JWT_SECRET checks
if (!config.jwt.secret) {
    errors.push('JWT_SECRET is not set — authentication will fail.');
} else if (config.jwt.secret === INSECURE_JWT_PLACEHOLDER) {
    errors.push(
        'JWT_SECRET is still the default placeholder value. ' +
        'Set a strong random string (min 32 chars) in your .env file.'
    );
} else if (config.jwt.secret.length < 32) {
    errors.push(`JWT_SECRET is too short (${config.jwt.secret.length} chars). Minimum is 32 characters.`);
}

// Admin credential checks
if (!config.admin.passwordHash) {
    errors.push(
        'ADMIN_PASSWORD_HASH is not set. ' +
        'Generate one with: node -e "require(\'bcrypt\').hash(\'YourPassword\',12).then(console.log)"'
    );
}

const emitConfigLog = (level, message) => {
    // logger.js imports shared/config, so write directly to stderr to avoid circular dependency
    if (config.server.isProduction) {
        process.stderr.write(`${JSON.stringify({
            level,
            service: 'alumni-network-backend',
            timestamp: new Date().toISOString(),
            message,
        })}\n`);
    } else {
        process.stderr.write(`${level.toUpperCase()}: ${message}\n`);
    }
};

const isWorkerEntrypoint =
    Boolean(require.main?.filename && path.basename(require.main.filename) === 'worker.js');

if (errors.length > 0) {
    if (config.server.isProduction && !isWorkerEntrypoint) {
        // In production web server, crash immediately — running with insecure config is unacceptable
        errors.forEach(e => emitConfigLog('error', `[Config] FATAL: ${e}`));
        process.exit(1);
    } else {
        // In development (or standalone worker processes), warn loudly without blocking startup
        emitConfigLog('warn', '[Config] Security warnings (would be FATAL in production):');
        errors.forEach(e => emitConfigLog('warn', `[Config] • ${e}`));
        emitConfigLog('warn', '[Config] DO NOT deploy with these warnings active.');
    }
}

if (!config.database.uri) {
    emitConfigLog('warn', '[Config] MONGO_URI is not set — database connection will fail.');
}

config.buildAllowedOrigins = buildAllowedOrigins;

module.exports = config;
