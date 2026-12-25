/**
 * Centralized fetch wrapper.
 * - Base URL: /api (proxied by Vite to http://localhost:5000)
 * - Sends cookies automatically (credentials: 'include')
 * - Parses JSON responses
 * - Throws on non-2xx responses with server error message
 *
 * Response unwrapping:
 *   The backend wraps all successful responses as:
 *   { success: true, data: <payload>, message: '...' }
 *
 *   This wrapper automatically returns `data` from that envelope,
 *   so all callers receive the payload directly without needing
 *   to do `response.data` everywhere.
 */

const BASE = '/api';

const NO_REFRESH_PATHS = [
  '/auth/login',
  '/auth/admin/login',
  '/auth/college-admin/login',
  '/auth/register',
  '/auth/refresh',
  '/auth/logout',
  '/auth/verify-2fa-login',
  '/auth/verify-otp',
  '/auth/send-otp',
];

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const PUBLIC_NO_CSRF_PATHS = [
  '/auth/login',
  '/auth/admin/login',
  '/auth/college-admin/login',
  '/auth/register',
  '/auth/send-otp',
  '/auth/verify-otp',
  '/auth/resend-otp',
  '/auth/verify-2fa-login',
  '/auth/forgot-password',
  '/auth/reset-password',
];

let cachedCsrfToken = null;
let csrfFetchPromise = null;
let refreshPromise = null;

export const setCsrfToken = (token) => {
  if (token) cachedCsrfToken = token;
};

export const clearCsrfToken = () => {
  cachedCsrfToken = null;
};

const readCsrfCookie = () => {
  if (typeof document === 'undefined' || !document.cookie) return null;
  const match = document.cookie
    .split('; ')
    .find((row) => row.startsWith('csrfToken='));
  return match ? decodeURIComponent(match.split('=').slice(1).join('=')) : null;
};

export const getCsrfToken = () => readCsrfCookie() || cachedCsrfToken;

const syncCsrfFromResponse = (res) => {
  const hdr = res?.headers?.get?.('X-CSRF-Token');
  if (hdr) cachedCsrfToken = hdr;
};

export const ensureCsrfToken = async () => {
  const existing = getCsrfToken();
  if (existing) return existing;
  if (csrfFetchPromise) return csrfFetchPromise;

  csrfFetchPromise = fetch(`${BASE}/auth/csrf-token`, { credentials: 'include' })
    .then(async (res) => {
      syncCsrfFromResponse(res);
      if (cachedCsrfToken) return cachedCsrfToken;
      if (res.ok) {
        const json = await res.json().catch(() => null);
        const tok = json?.data?.csrfToken || null;
        if (tok) cachedCsrfToken = tok;
        return tok;
      }
      return null;
    })
    .catch(() => null)
    .finally(() => {
      csrfFetchPromise = null;
    });

  return csrfFetchPromise;
};

/**
 * Deduplicated session refresh — ensures concurrent 401 responses share a
 * single POST /api/auth/refresh call so refresh token rotation never races.
 */
export const refreshSession = async () => {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    const csrfToken = await ensureCsrfToken();
    const headers = csrfToken ? { 'X-CSRF-Token': csrfToken } : {};
    const res = await fetch(`${BASE}/auth/refresh`, {
      method: 'POST',
      credentials: 'include',
      headers,
    });
    syncCsrfFromResponse(res);
    return res.ok;
  })()
    .catch(() => false)
    .finally(() => {
      refreshPromise = null;
    });
  return refreshPromise;
};

const request = async (method, path, body = null, signal = null, isRetry = false) => {
  const opts = {
    method,
    credentials: 'include',
    headers: {},
    signal,
  };

  if (!SAFE_METHODS.has(method) && !PUBLIC_NO_CSRF_PATHS.some((p) => path.startsWith(p))) {
    const csrfToken = await ensureCsrfToken();
    if (csrfToken) {
      opts.headers['X-CSRF-Token'] = csrfToken;
    }
  }

  if (body) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }

  let res = await fetch(`${BASE}${path}`, opts);
  syncCsrfFromResponse(res);

  if (
    res.status === 401 &&
    !isRetry &&
    !NO_REFRESH_PATHS.some((p) => path.startsWith(p))
  ) {
    const refreshed = await refreshSession();
    if (refreshed) {
      return request(method, path, body, signal, true);
    }
  }

  const contentType = res.headers.get('content-type');
  const json = contentType?.includes('application/json') ? await res.json() : null;

  if (!res.ok) {
    if (res.status === 403 && json?.code === 'COLLEGE_SUBSCRIPTION_EXPIRED') {
      if (typeof window !== 'undefined' && !window.location.pathname.includes('/college-locked')) {
        window.location.href = '/college-locked';
      }
    }
    const message = json?.message || `Request failed: ${res.status}`;
    const error = new Error(message);
    error.status = res.status;
    error.code = json?.code;
    error.data = json;
    throw error;
  }

  // Unwrap the standard envelope: { success, data, message, timestamp, requestId }
  // If the response has a `data` key (our standard shape), return `data`.
  // Otherwise fall through and return the full response (for non-standard endpoints).
  if (json !== null && typeof json === 'object' && 'success' in json) {
    return json.data ?? null;
  }

  return json;
};

export const api = {
  get:    (path, signal)                      => request('GET',    path, null, signal),
  post:   (path, body, signal)                => request('POST',   path, body, signal),
  put:    (path, body, signal)                => request('PUT',    path, body, signal),
  patch:  (path, body, signal)                => request('PATCH',  path, body, signal),
  delete: (path, body = null, signal = null)  => {
    if (body instanceof AbortSignal) {
      return request('DELETE', path, null, body);
    }
    return request('DELETE', path, body, signal);
  },
};
