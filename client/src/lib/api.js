function resolveApiBaseUrl() {
  const envUrl = (import.meta.env.VITE_API_URL || '').trim().replace(/\/+$/, '');
  if (!envUrl) {
    return 'http://localhost:5000/api';
  }
  if (
    !envUrl.endsWith('/api') &&
    (envUrl.startsWith('http://') || envUrl.startsWith('https://'))
  ) {
    return `${envUrl}/api`;
  }
  return envUrl;
}

export const API_BASE_URL = resolveApiBaseUrl();
export const IS_MOCK_MODE = import.meta.env.VITE_USE_MOCK === 'true';

// In-memory access token storage (never persisted in localStorage; refresh token lives in HttpOnly cookie)
let inMemoryAccessToken = null;
let refreshPromise = null;
let onSessionExpiredCallback = null;

export function setAccessToken(token) {
  inMemoryAccessToken = token || null;
}

export function getAccessToken() {
  return inMemoryAccessToken;
}

export function setOnSessionExpired(callback) {
  onSessionExpiredCallback = typeof callback === 'function' ? callback : null;
}

export class ApiClientError extends Error {
  constructor(message, status = 500, payload = null) {
    super(message || 'Request failed');
    this.name = 'ApiClientError';
    this.status = status;
    this.payload = payload;
  }
}

function buildRequestUrl(path, params = null) {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const fullEndpoint = `${API_BASE_URL}${normalizedPath}`;
  const url =
    fullEndpoint.startsWith('http://') || fullEndpoint.startsWith('https://')
      ? new URL(fullEndpoint)
      : typeof window !== 'undefined' && window.location
        ? new URL(fullEndpoint, window.location.origin)
        : new URL(fullEndpoint, 'http://localhost:5000');

  if (params && typeof params === 'object') {
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') {
        url.searchParams.set(key, String(value));
      }
    });
  }

  return { normalizedPath, url };
}

export async function refreshAccessToken() {
  if (refreshPromise) {
    return refreshPromise;
  }

  refreshPromise = (async () => {
    const { url } = buildRequestUrl('/auth/refresh');
    const response = await fetch(url.toString(), {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'CivicReflex'
      },
      body: JSON.stringify({})
    });

    const payload = await response.json().catch(() => null);
    if (!response.ok || payload?.success === false || !payload?.data?.accessToken) {
      inMemoryAccessToken = null;
      throw new ApiClientError(
        payload?.error?.message || 'Session expired',
        response.status || 401,
        payload
      );
    }

    inMemoryAccessToken = payload.data.accessToken;
    return payload.data;
  })();

  try {
    return await refreshPromise;
  } finally {
    refreshPromise = null;
  }
}

const AUTH_NO_RETRY_PATHS = new Set([
  '/auth/login',
  '/auth/register',
  '/auth/refresh',
  '/auth/logout'
]);

export async function apiRequest(
  path,
  {
    method = 'GET',
    params = null,
    body = undefined,
    headers = {},
    idempotencyKey = null,
    signal = undefined,
    timeoutMs = 20000,
    _retried = false
  } = {}
) {
  const { normalizedPath, url } = buildRequestUrl(path, params);

  const requestHeaders = {
    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...(inMemoryAccessToken ? { Authorization: `Bearer ${inMemoryAccessToken}` } : {}),
    ...(idempotencyKey ? { 'Idempotency-Key': String(idempotencyKey) } : {}),
    ...headers
  };

  const controller = !signal && typeof AbortController !== 'undefined' && timeoutMs > 0 ? new AbortController() : null;
  let timedOut = false;
  const timeoutTimer = controller
    ? setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs)
    : null;

  let response;
  try {
    response = await fetch(url.toString(), {
      method,
      credentials: 'include',
      headers: requestHeaders,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: signal || controller?.signal
    });
  } catch (networkErr) {
    if (timedOut) {
      throw new ApiClientError('Request timed out. Please check your connection and try again.', 408);
    }
    if (networkErr?.name === 'AbortError') throw networkErr;
    throw new ApiClientError(
      `Unable to connect to the CivicReflex backend server (${API_BASE_URL}).`,
      0
    );
  } finally {
    if (timeoutTimer) clearTimeout(timeoutTimer);
  }

  // Attempt one silent refresh when a protected request receives 401
  if (
    response.status === 401 &&
    !_retried &&
    !AUTH_NO_RETRY_PATHS.has(normalizedPath) &&
    inMemoryAccessToken
  ) {
    try {
      await refreshAccessToken();
      return apiRequest(path, {
        method,
        params,
        body,
        headers,
        idempotencyKey,
        signal,
        _retried: true
      });
    } catch {
      inMemoryAccessToken = null;
      if (onSessionExpiredCallback) {
        onSessionExpiredCallback();
      }
    }
  }

  if (response.status === 204) return null;

  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('text/csv')) {
    const text = await response.text();
    if (!response.ok) {
      throw new ApiClientError(text || response.statusText || 'Server error', response.status);
    }
    return text;
  }

  const payload = await response.json().catch(() => null);

  if (!response.ok || payload?.success === false) {
    const message =
      payload?.error?.message ||
      payload?.message ||
      response.statusText ||
      'Server error';
    throw new ApiClientError(message, response.status, payload);
  }

  if (payload && typeof payload === 'object' && 'data' in payload) {
    return payload.data;
  }
  return payload;
}

export async function apiRequestWithMeta(path, options = {}) {
  const {
    method = 'GET',
    params = null,
    body = undefined,
    headers = {},
    idempotencyKey = null,
    signal = undefined,
    _retried = false
  } = options;
  const { normalizedPath, url } = buildRequestUrl(path, params);

  const requestHeaders = {
    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...(inMemoryAccessToken ? { Authorization: `Bearer ${inMemoryAccessToken}` } : {}),
    ...(idempotencyKey ? { 'Idempotency-Key': String(idempotencyKey) } : {}),
    ...headers
  };

  const response = await fetch(url.toString(), {
    method,
    credentials: 'include',
    headers: requestHeaders,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal
  });

  if (
    response.status === 401 &&
    !_retried &&
    !AUTH_NO_RETRY_PATHS.has(normalizedPath) &&
    inMemoryAccessToken
  ) {
    await refreshAccessToken();
    return apiRequestWithMeta(path, { ...options, _retried: true });
  }

  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.success === false) {
    const message =
      payload?.error?.message ||
      payload?.message ||
      response.statusText ||
      'Server error';
    throw new ApiClientError(message, response.status, payload);
  }
  return payload;
}

export async function fetchAllPaginated(path, params = {}, options = {}) {
  const limit = Math.min(Number(params.limit) || 50, 50);
  const first = await apiRequest(path, {
    ...options,
    params: { ...params, page: 1, limit }
  });

  const allItems = Array.isArray(first?.items) ? [...first.items] : [];
  const total = Number(first?.total) || allItems.length;
  const totalPages = Math.min(Math.ceil(total / limit), 20);

  for (let page = 2; page <= totalPages; page++) {
    const next = await apiRequest(path, {
      ...options,
      params: { ...params, page, limit }
    });
    if (Array.isArray(next?.items)) {
      allItems.push(...next.items);
    }
  }

  return {
    ...(first || {}),
    items: allItems,
    total
  };
}
