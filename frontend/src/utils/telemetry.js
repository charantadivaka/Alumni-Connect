import * as Sentry from '@sentry/react';
import { onCLS, onINP, onLCP, onFCP, onTTFB } from 'web-vitals';

let sentryInitialized = false;

/**
 * Initialize Sentry / GlitchTip on the frontend only when VITE_SENTRY_DSN is set.
 * Safe no-op in local development and test runs without a DSN.
 */
export function initSentry() {
  const dsn = import.meta.env.VITE_SENTRY_DSN;
  if (!dsn || sentryInitialized) return false;

  Sentry.init({
    dsn,
    environment: import.meta.env.VITE_SENTRY_ENVIRONMENT || import.meta.env.MODE,
    release: import.meta.env.VITE_APP_VERSION || undefined,
    tracesSampleRate: Number(import.meta.env.VITE_SENTRY_TRACES_SAMPLE_RATE ?? 0.1),
  });

  sentryInitialized = true;
  return true;
}

/** Forward caught React/UI errors to Sentry when initialized. */
export function captureFrontendException(error, extra = {}) {
  if (!sentryInitialized || !error) return null;
  return Sentry.captureException(error, { extra });
}

/**
 * Collect Core Web Vitals (CLS, INP, LCP, FCP, TTFB).
 * Reports metrics to a custom callback if provided, logs in dev, and tags Sentry breadcrumbs.
 */
export function reportWebVitals(onMetric) {
  const handler = (metric) => {
    if (typeof onMetric === 'function') {
      onMetric(metric);
      return;
    }
    if (sentryInitialized) {
      Sentry.addBreadcrumb({
        category: 'web-vital',
        message: `${metric.name}: ${Math.round(metric.value * 100) / 100}`,
        level: 'info',
        data: { id: metric.id, name: metric.name, value: metric.value, rating: metric.rating },
      });
    }
  };

  onCLS(handler);
  onINP(handler);
  onLCP(handler);
  onFCP(handler);
  onTTFB(handler);
}
