'use strict';

/**
 * Opt-in OpenTelemetry Bootstrap
 * ──────────────────────────────
 * Preloaded at the top of server.js and worker.js.
 * Starts NodeSDK ONLY when OTEL_EXPORTER_OTLP_ENDPOINT is set so local dev,
 * unit tests, and deployments without a collector incur zero overhead.
 */

const otlpEndpoint = (process.env.OTEL_EXPORTER_OTLP_ENDPOINT || '').trim();
const serviceName = (process.env.OTEL_SERVICE_NAME || 'alumni-network-backend').trim();

let sdk = null;
let started = false;

const buildTracesUrl = (endpoint) => {
    const clean = endpoint.replace(/\/+$/, '');
    return clean.endsWith('/v1/traces') ? clean : `${clean}/v1/traces`;
};

const startTracing = () => {
    if (!otlpEndpoint || started) return false;
    try {
        const { NodeSDK } = require('@opentelemetry/sdk-node');
        const { getNodeAutoInstrumentations } = require('@opentelemetry/auto-instrumentations-node');
        const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-http');

        const traceExporter = new OTLPTraceExporter({
            url: buildTracesUrl(otlpEndpoint),
        });

        sdk = new NodeSDK({
            serviceName,
            traceExporter,
            instrumentations: [
                getNodeAutoInstrumentations({
                    '@opentelemetry/instrumentation-fs': { enabled: false },
                }),
            ],
        });

        sdk.start();
        started = true;
        return true;
    } catch (_) {
        return false;
    }
};

const shutdownTracing = async () => {
    if (!sdk || !started) return;
    const current = sdk;
    sdk = null;
    started = false;
    try {
        await current.shutdown();
    } catch (_) { /* ignore shutdown errors */ }
};

startTracing();

module.exports = {
    startTracing,
    shutdownTracing,
    buildTracesUrl,
    isTracingEnabled: () => started,
};
