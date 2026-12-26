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
const { z } = require('zod');

const normalizeOrigin = (origin) => String(origin || '').trim().replace(/\/+$/, '');
const emptyToUndefined = (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val);

const optionalHttpUrl = (label) => z.preprocess(
    emptyToUndefined,
    z.string()
        .url(`${label} must be a valid URL.`)
        .refine((v) => /^https?:\/\//i.test(v), `${label} must start with http:// or https://.`)
        .optional()
);

const optionalRedisUrl = z.preprocess(
    emptyToUndefined,
    z.string()
        .url('REDIS_URL must be a valid URL.')
        .refine((v) => /^rediss?:\/\//i.test(v), 'REDIS_URL must start with redis:// or rediss://.')
        .optional()
);

const optionalPort = (label, fallback) => z.preprocess(
    emptyToUndefined,
    z.coerce.number()
        .int(`${label} must be an integer.`)
        .min(1, `${label} must be between 1 and 65535.`)
        .max(65535, `${label} must be between 1 and 65535.`)
        .default(fallback)
);

const optionalNonNegativeInt = (label, fallback) => z.preprocess(
    emptyToUndefined,
    z.coerce.number()
        .int(`${label} must be an integer.`)
        .min(0, `${label} must be 0 or greater.`)
        .default(fallback)
);

const optionalPositiveInt = (label, fallback) => z.preprocess(
    emptyToUndefined,
    z.coerce.number()
        .int(`${label} must be an integer.`)
        .min(1, `${label} must be at least 1.`)
        .default(fallback)
);

const INSECURE_JWT_PLACEHOLDER = 'change_this_to_a_long_random_string_min_32_chars';

const envSchema = z.object({
    NODE_ENV: z.preprocess(emptyToUndefined, z.enum(['development', 'test', 'production']).default('development')),
    PORT: optionalPort('PORT', 5000),
    CLIENT_URL: optionalHttpUrl('CLIENT_URL'),
    CLIENT_ORIGINS: z.string().optional(),
    API_PUBLIC_URL: optionalHttpUrl('API_PUBLIC_URL'),
    ENABLE_SWAGGER: z.string().optional(),
    TRUST_PROXY_HOPS: optionalNonNegativeInt('TRUST_PROXY_HOPS', 1),
    RUN_EMBEDDED_WORKERS: z.string().optional(),
    MONGO_URI: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
    SLOW_QUERY_THRESHOLD_MS: optionalPositiveInt('SLOW_QUERY_THRESHOLD_MS', 200),
    JWT_SECRET: z.preprocess(emptyToUndefined, z.string().optional()),
    JWT_ACCESS_EXPIRES_IN: z.preprocess(emptyToUndefined, z.string().optional()),
    REDIS_URL: optionalRedisUrl,
    REDIS_HOST: z.preprocess(emptyToUndefined, z.string().optional()),
    REDIS_PORT: optionalPort('REDIS_PORT', 6379),
    ELASTICSEARCH_NODE: optionalHttpUrl('ELASTICSEARCH_NODE'),
    ELASTICSEARCH_API_KEY: z.preprocess(emptyToUndefined, z.string().optional()),
    CLOUDINARY_CLOUD_NAME: z.preprocess(emptyToUndefined, z.string().optional()),
    CLOUDINARY_API_KEY: z.preprocess(emptyToUndefined, z.string().optional()),
    CLOUDINARY_API_SECRET: z.preprocess(emptyToUndefined, z.string().optional()),
    SMTP_HOST: z.preprocess(emptyToUndefined, z.string().optional()),
    SMTP_PORT: optionalPort('SMTP_PORT', 587),
    SMTP_SECURE: z.string().optional(),
    SMTP_USER: z.preprocess(emptyToUndefined, z.string().optional()),
    SMTP_PASS: z.preprocess(emptyToUndefined, z.string().optional()),
    ADMIN_USERNAME: z.preprocess(emptyToUndefined, z.string().optional()),
    ADMIN_PASSWORD_HASH: z.preprocess(emptyToUndefined, z.string().optional()),
    ADMIN_EMAIL: z.preprocess(emptyToUndefined, z.string().optional()),
    RAZORPAY_KEY_ID: z.preprocess(emptyToUndefined, z.string().optional()),
    RAZORPAY_KEY_SECRET: z.preprocess(emptyToUndefined, z.string().optional()),
    RAZORPAY_WEBHOOK_SECRET: z.preprocess(emptyToUndefined, z.string().optional()),
    METRICS_TOKEN: z.preprocess(emptyToUndefined, z.string().optional()),
    SENTRY_DSN: z.preprocess(
        emptyToUndefined,
        z.string().url('SENTRY_DSN must be a valid URL.').optional()
    ),
    SENTRY_ENVIRONMENT: z.preprocess(emptyToUndefined, z.string().optional()),
    SENTRY_RELEASE: z.preprocess(emptyToUndefined, z.string().optional()),
    SENTRY_TRACES_SAMPLE_RATE: z.preprocess(
        emptyToUndefined,
        z.coerce.number().min(0).max(1).optional()
    ),
    OTEL_EXPORTER_OTLP_ENDPOINT: optionalHttpUrl('OTEL_EXPORTER_OTLP_ENDPOINT'),
    OTEL_SERVICE_NAME: z.preprocess(emptyToUndefined, z.string().optional()),
    RATE_LIMIT_MAX: optionalPositiveInt('RATE_LIMIT_MAX', 300),
    RATE_LIMIT_WINDOW_MS: optionalPositiveInt('RATE_LIMIT_WINDOW_MS', 15 * 60 * 1000),
}).superRefine((env, ctx) => {
    // JWT_SECRET checks
    if (!env.JWT_SECRET) {
        ctx.addIssue({
            code: 'custom',
            path: ['JWT_SECRET'],
            message: 'JWT_SECRET is not set — authentication will fail.',
        });
    } else if (env.JWT_SECRET === INSECURE_JWT_PLACEHOLDER) {
        ctx.addIssue({
            code: 'custom',
            path: ['JWT_SECRET'],
            message: 'JWT_SECRET is still the default placeholder value. Set a strong random string (min 32 chars) in your .env file.',
        });
    } else if (env.JWT_SECRET.length < 32) {
        ctx.addIssue({
            code: 'custom',
            path: ['JWT_SECRET'],
            message: `JWT_SECRET is too short (${env.JWT_SECRET.length} chars). Minimum is 32 characters.`,
        });
    }

    // Admin credential checks
    if (!env.ADMIN_PASSWORD_HASH) {
        ctx.addIssue({
            code: 'custom',
            path: ['ADMIN_PASSWORD_HASH'],
            message: 'ADMIN_PASSWORD_HASH is not set. Generate one with: node -e "require(\'bcrypt\').hash(\'YourPassword\',12).then(console.log)"',
        });
    }

    // Paired secret checks
    const cloudinarySet = [env.CLOUDINARY_CLOUD_NAME, env.CLOUDINARY_API_KEY, env.CLOUDINARY_API_SECRET].filter(Boolean).length;
    if (cloudinarySet > 0 && cloudinarySet < 3) {
        ctx.addIssue({
            code: 'custom',
            path: ['CLOUDINARY_CLOUD_NAME'],
            message: 'Cloudinary config is incomplete: set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET together.',
        });
    }

    const rzpSet = [env.RAZORPAY_KEY_ID, env.RAZORPAY_KEY_SECRET].filter(Boolean).length;
    if (rzpSet === 1) {
        ctx.addIssue({
            code: 'custom',
            path: ['RAZORPAY_KEY_ID'],
            message: 'Razorpay config is incomplete: set both RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.',
        });
    }

    const smtpSet = [env.SMTP_USER, env.SMTP_PASS].filter(Boolean).length;
    if (smtpSet === 1) {
        ctx.addIssue({
            code: 'custom',
            path: ['SMTP_USER'],
            message: 'SMTP config is incomplete: set both SMTP_USER and SMTP_PASS.',
        });
    }
});

/** Validate an environment dictionary using Zod and return normalized values + issues. */
const validateEnv = (rawEnv = process.env) => {
    const result = envSchema.safeParse(rawEnv);
    const errors = [];
    const warnings = [];

    if (!result.success) {
        for (const issue of result.error.issues) {
            const key = issue.path.join('.') || 'ENV';
            errors.push(`${key}: ${issue.message}`);
        }
    }

    const env = result.success ? result.data : rawEnv;
    if (env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET && !env.RAZORPAY_WEBHOOK_SECRET) {
        warnings.push('RAZORPAY_WEBHOOK_SECRET is not set — Razorpay webhook signature verification will be disabled.');
    }
    if (!env.MONGO_URI) {
        warnings.push('[Config] MONGO_URI is not set — database connection will fail.');
    }

    return {
        success: result.success,
        data: result.success ? result.data : null,
        errors,
        warnings,
    };
};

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
        slowQueryThresholdMs: parseInt(process.env.SLOW_QUERY_THRESHOLD_MS, 10) || 200,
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

    observability: {
        sentryDsn: process.env.SENTRY_DSN || null,
        sentryEnvironment: process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || 'development',
        sentryRelease: process.env.SENTRY_RELEASE || null,
        sentryTracesSampleRate: process.env.SENTRY_TRACES_SAMPLE_RATE !== undefined && process.env.SENTRY_TRACES_SAMPLE_RATE !== ''
            ? Number(process.env.SENTRY_TRACES_SAMPLE_RATE)
            : 0.1,
        otelEndpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT || null,
        otelServiceName: process.env.OTEL_SERVICE_NAME || 'alumni-network-backend',
    },

    // ── Rate Limiting ─────────────────────────────────────────────────────────────
    rateLimit: {
        globalMax: parseInt(process.env.RATE_LIMIT_MAX, 10) || 300,
        windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS, 10) || 15 * 60 * 1000,
    },
};

// ── Startup validation (Zod) ─────────────────────────────────────────────────
const envValidation = validateEnv(process.env);
const { errors, warnings } = envValidation;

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
        // In production web server, crash immediately — running with invalid config is unacceptable
        errors.forEach(e => emitConfigLog('error', `[Config] FATAL: ${e}`));
        process.exit(1);
    } else {
        // In development (or standalone worker processes), warn loudly without blocking startup
        emitConfigLog('warn', '[Config] Security/config warnings (would be FATAL in production):');
        errors.forEach(e => emitConfigLog('warn', `[Config] • ${e}`));
        emitConfigLog('warn', '[Config] DO NOT deploy with these warnings active.');
    }
}

warnings.forEach(w => emitConfigLog('warn', w));

config.buildAllowedOrigins = buildAllowedOrigins;
config.validateEnv = validateEnv;

module.exports = config;
