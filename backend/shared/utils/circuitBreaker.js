'use strict';

const logger = require('../../config/logger');

const STATE_VALUES = {
    closed: 0,
    half_open: 1,
    open: 2,
};

const emitBreakerMetric = (name, state) => {
    try {
        const metrics = require('../../config/metrics');
        if (typeof metrics.setCircuitBreakerState === 'function') {
            metrics.setCircuitBreakerState(name, STATE_VALUES[state] ?? 0);
        }
    } catch (_) { /* metrics optional in isolated tests */ }
};

/** Wrap a promise or async function with an explicit timeout that cleans up its timer. */
const withTimeout = (fnOrPromise, timeoutMs, label = 'outbound call') => {
    let timer;
    const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => {
            const err = new Error(`${label} timed out after ${timeoutMs}ms`);
            err.code = 'OUTBOUND_TIMEOUT';
            err.statusCode = 504;
            reject(err);
        }, timeoutMs);
        if (timer.unref) timer.unref();
    });

    const target = typeof fnOrPromise === 'function' ? Promise.resolve().then(fnOrPromise) : fnOrPromise;
    return Promise.race([target, timeoutPromise]).finally(() => clearTimeout(timer));
};

/**
 * Lightweight Circuit Breaker for outbound external dependencies (Razorpay, Cloudinary, SMTP, ES).
 * Transitions: closed -> open (after failureThreshold consecutive failures)
 *              open -> half_open (after resetTimeoutMs)
 *              half_open -> closed (on success) | open (on failure)
 */
class CircuitBreaker {
    constructor({
        name,
        failureThreshold = 5,
        resetTimeoutMs = 30000,
        timeoutMs = 10000,
        now = () => Date.now(),
    }) {
        this.name = name;
        this.failureThreshold = failureThreshold;
        this.resetTimeoutMs = resetTimeoutMs;
        this.timeoutMs = timeoutMs;
        this.now = now;
        this.state = 'closed';
        this.failureCount = 0;
        this.openedAt = null;
        emitBreakerMetric(this.name, this.state);
    }

    _transition(nextState, reason = '') {
        if (this.state === nextState) return;
        const prevState = this.state;
        this.state = nextState;
        emitBreakerMetric(this.name, nextState);
        const logFn = nextState === 'open' ? logger.warn.bind(logger) : logger.info.bind(logger);
        logFn('[CircuitBreaker] State changed', {
            dependency: this.name,
            from: prevState,
            to: nextState,
            failureCount: this.failureCount,
            reason,
        });
    }

    _checkOpenState() {
        if (this.state !== 'open') return;
        const elapsed = this.now() - (this.openedAt || 0);
        if (elapsed >= this.resetTimeoutMs) {
            this._transition('half_open', 'reset timeout elapsed');
            return;
        }
        const err = new Error(`Circuit breaker "${this.name}" is open; failing fast.`);
        err.code = 'CIRCUIT_OPEN';
        err.statusCode = 503;
        throw err;
    }

    _recordSuccess() {
        this.failureCount = 0;
        this.openedAt = null;
        if (this.state !== 'closed') {
            this._transition('closed', 'probe succeeded');
        }
    }

    _recordFailure(err) {
        this.failureCount += 1;
        if (this.state === 'half_open' || this.failureCount >= this.failureThreshold) {
            this.openedAt = this.now();
            this._transition('open', err?.message || 'failure threshold reached');
        }
    }

    async execute(fn, { timeoutMs = this.timeoutMs, label = this.name } = {}) {
        this._checkOpenState();
        try {
            const result = await withTimeout(fn, timeoutMs, label);
            this._recordSuccess();
            return result;
        } catch (err) {
            this._recordFailure(err);
            throw err;
        }
    }

    reset() {
        this.failureCount = 0;
        this.openedAt = null;
        this._transition('closed', 'manual reset');
    }
}

const DEFAULT_BREAKERS = {
    razorpay: new CircuitBreaker({ name: 'razorpay', failureThreshold: 4, resetTimeoutMs: 30000, timeoutMs: 8000 }),
    cloudinary: new CircuitBreaker({ name: 'cloudinary', failureThreshold: 4, resetTimeoutMs: 30000, timeoutMs: 10000 }),
    smtp: new CircuitBreaker({ name: 'smtp', failureThreshold: 5, resetTimeoutMs: 30000, timeoutMs: 10000 }),
    elasticsearch: new CircuitBreaker({ name: 'elasticsearch', failureThreshold: 5, resetTimeoutMs: 20000, timeoutMs: 5000 }),
};

module.exports = {
    CircuitBreaker,
    withTimeout,
    STATE_VALUES,
    breakers: DEFAULT_BREAKERS,
};
