const KEY = 'civicreflex_offline_queue';
export const OFFLINE_QUEUE_EVENT = 'civicreflex:offline-queue-changed';

const DEFAULT_BASE_BACKOFF_MS = 2000;
const DEFAULT_MAX_BACKOFF_MS = 60000;

let activeFlushPromise = null;

const notifyQueueChanged = () => {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
    window.dispatchEvent(new CustomEvent(OFFLINE_QUEUE_EVENT));
  }
};

const generateId = (prefix) =>
  `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const normalizeItem = (raw) => {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.payload && typeof raw.payload === 'object') {
    const idempotencyKey = raw.idempotencyKey || raw.payload.idempotencyKey || generateId('cr');
    return {
      queueId: raw.queueId || generateId('oq'),
      idempotencyKey,
      payload: { ...raw.payload, idempotencyKey },
      queuedAt: raw.queuedAt || new Date().toISOString(),
      attempts: Number(raw.attempts) || 0,
      nextRetryAt: Number(raw.nextRetryAt) || 0,
      status: raw.status === 'needs_attention' ? 'needs_attention' : 'pending',
      lastError: raw.lastError || null,
      lastStatus: raw.lastStatus ?? null
    };
  }

  // Legacy flat payload compatibility
  const { queuedAt, ...rest } = raw;
  const idempotencyKey = rest.idempotencyKey || generateId('cr');
  return {
    queueId: generateId('oq'),
    idempotencyKey,
    payload: { ...rest, idempotencyKey },
    queuedAt: queuedAt || new Date().toISOString(),
    attempts: 0,
    nextRetryAt: 0,
    status: 'pending',
    lastError: null,
    lastStatus: null
  };
};

const read = () => {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY));
    if (!Array.isArray(parsed)) return [];
    return parsed.map(normalizeItem).filter(Boolean);
  } catch {
    return [];
  }
};

const write = (items) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(items));
    notifyQueueChanged();
    return true;
  } catch {
    return false;
  }
};

export const computeBackoffMs = (
  attempts,
  baseMs = DEFAULT_BASE_BACKOFF_MS,
  maxMs = DEFAULT_MAX_BACKOFF_MS,
  randomFn = Math.random
) => {
  const safeAttempts = Math.max(1, Number(attempts) || 1);
  const exp = Math.min(maxMs, baseMs * Math.pow(2, safeAttempts - 1));
  const jitter = Math.floor(exp * 0.25 * randomFn());
  return Math.min(maxMs, exp + jitter);
};

export const getQueuedReports = () => read();

export const getQueuedCount = () => read().length;

export const getPendingQueuedCount = () =>
  read().filter((item) => item.status !== 'needs_attention').length;

export const getAttentionQueuedReports = () =>
  read().filter((item) => item.status === 'needs_attention');

export const queueReport = (payload) => {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, error: 'Invalid report payload' };
  }
  const items = read();
  const idempotencyKey = payload.idempotencyKey || generateId('cr');
  const existing = items.find((i) => i.idempotencyKey === idempotencyKey);
  if (existing) {
    return { ok: true, item: existing, duplicate: true };
  }

  const entry = {
    queueId: generateId('oq'),
    idempotencyKey,
    payload: { ...payload, idempotencyKey },
    queuedAt: new Date().toISOString(),
    attempts: 0,
    nextRetryAt: 0,
    status: 'pending',
    lastError: null,
    lastStatus: null
  };

  items.push(entry);
  const saved = write(items);
  return saved
    ? { ok: true, item: entry }
    : { ok: false, error: 'Unable to persist report in local storage' };
};

export const removeQueuedReport = (queueId) => {
  const items = read();
  const next = items.filter((item) => item.queueId !== queueId);
  if (next.length !== items.length) {
    write(next);
    return true;
  }
  return false;
};

export const updateQueuedReport = (queueId, updatedPayload) => {
  const items = read();
  let updatedItem = null;
  const next = items.map((item) => {
    if (item.queueId !== queueId) return item;
    updatedItem = {
      ...item,
      payload: { ...updatedPayload, idempotencyKey: item.idempotencyKey },
      attempts: 0,
      nextRetryAt: 0,
      status: 'pending',
      lastError: null,
      lastStatus: null
    };
    return updatedItem;
  });
  if (updatedItem) {
    write(next);
  }
  return updatedItem;
};

export const hasConfirmedCreatedReport = (response) => {
  if (!response || typeof response !== 'object') return false;
  const reportId = response.report?.reportId || response.report?.id || response.reportId;
  const ticketNumber = response.ticket?.ticketNumber || response.ticketNumber;
  return Boolean(
    (typeof reportId === 'string' && reportId.trim().length > 0) ||
    (typeof ticketNumber === 'string' && ticketNumber.trim().length > 0)
  );
};

export const isSyncInProgress = () => Boolean(activeFlushPromise);

/**
 * Synchronizes queued offline reports sequentially with:
 * - Single-flight concurrency lock
 * - Strict backend response & report-identity validation before removal
 * - Bounded exponential backoff with jitter for transient/network/timeout/5xx errors
 * - Auth-expiry pause (401/403) without data loss
 * - Permanent-validation preservation (400/422 -> needs_attention) for user correction
 */
export const flushQueue = async (submitFn, options = {}) => {
  if (typeof submitFn !== 'function') {
    throw new Error('flushQueue requires a submitFn');
  }

  if (activeFlushPromise) {
    return activeFlushPromise;
  }

  const run = async () => {
    const isOnline =
      options.isOnline !== undefined
        ? Boolean(options.isOnline)
        : typeof navigator === 'undefined' || navigator.onLine !== false;

    const initialItems = read();
    if (!isOnline || initialItems.length === 0) {
      return {
        sent: 0,
        remaining: initialItems.length,
        pausedOffline: !isOnline,
        authRequired: false,
        invalidCount: initialItems.filter((i) => i.status === 'needs_attention').length
      };
    }

    const nowFn = options.nowFn || Date.now;
    const randomFn = options.randomFn || Math.random;
    const force = Boolean(options.force);

    let sent = 0;
    let pausedOffline = false;
    let authRequired = false;

    for (let idx = 0; idx < initialItems.length; idx += 1) {
      const item = initialItems[idx];

      if (item.status === 'needs_attention') {
        continue;
      }

      const now = nowFn();
      if (!force && item.nextRetryAt && now < item.nextRetryAt) {
        continue;
      }

      const stillOnline =
        options.checkOnline !== undefined
          ? Boolean(options.checkOnline())
          : typeof navigator === 'undefined' || navigator.onLine !== false;

      if (!stillOnline) {
        pausedOffline = true;
        break;
      }

      try {
        const result = await submitFn({
          ...item.payload,
          idempotencyKey: item.idempotencyKey
        });

        if (!hasConfirmedCreatedReport(result)) {
          throw new Error('Backend response did not confirm created report identity');
        }

        sent += 1;
        // Persist removal of THIS confirmed item immediately so partial progress survives refresh
        const latest = read().filter((q) => q.queueId !== item.queueId);
        write(latest);
      } catch (err) {
        const status = err?.status ?? err?.response?.status ?? null;
        const wentOffline =
          (options.checkOnline !== undefined && !options.checkOnline()) ||
          (typeof navigator !== 'undefined' && navigator.onLine === false);

        const currentList = read();
        const updatedList = currentList.map((q) => {
          if (q.queueId !== item.queueId) return q;

          if (wentOffline) {
            return {
              ...q,
              status: 'pending',
              lastStatus: status,
              lastError: 'Connection lost during submission. Will retry when online.'
            };
          }

          if (status === 401 || status === 403) {
            return {
              ...q,
              status: 'pending',
              lastStatus: status,
              lastError: err?.message || 'Authentication expired. Please sign in to send saved reports.'
            };
          }

          if (status === 400 || status === 422) {
            return {
              ...q,
              status: 'needs_attention',
              lastStatus: status,
              lastError: err?.message || 'Report details failed validation. Please review and fix.'
            };
          }

          const nextAttempts = (q.attempts || 0) + 1;
          const backoffMs = computeBackoffMs(
            nextAttempts,
            options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS,
            options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS,
            randomFn
          );

          return {
            ...q,
            status: 'pending',
            attempts: nextAttempts,
            nextRetryAt: nowFn() + backoffMs,
            lastStatus: status,
            lastError: err?.message || 'Unable to reach server. Will retry automatically.'
          };
        });

        write(updatedList);

        if (wentOffline) {
          pausedOffline = true;
          break;
        }
        if (status === 401 || status === 403) {
          authRequired = true;
          break;
        }
      }
    }

    const finalItems = read();
    return {
      sent,
      remaining: finalItems.length,
      pausedOffline,
      authRequired,
      invalidCount: finalItems.filter((i) => i.status === 'needs_attention').length
    };
  };

  activeFlushPromise = run().finally(() => {
    activeFlushPromise = null;
  });

  return activeFlushPromise;
};
