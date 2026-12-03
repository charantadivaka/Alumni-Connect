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
  '/auth/refresh',
  '/auth/logout',
  '/auth/verify-2fa-login',
  '/auth/verify-otp',
  '/auth/send-otp',
];

let refreshPromise = null;

/**
 * Deduplicated session refresh — ensures concurrent 401 responses share a
 * single POST /api/auth/refresh call so refresh token rotation never races.
 */
export const refreshSession = async () => {
  if (refreshPromise) return refreshPromise;
  refreshPromise = fetch(`${BASE}/auth/refresh`, {
    method: 'POST',
    credentials: 'include',
  })
    .then((res) => res.ok)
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

  if (body) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }

  let res = await fetch(`${BASE}${path}`, opts);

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
