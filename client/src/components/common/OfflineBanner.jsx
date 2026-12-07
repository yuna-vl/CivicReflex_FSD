import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useReports } from '../../hooks/useReports';
import { useAuth } from '../../hooks/useAuth';
import {
  OFFLINE_QUEUE_EVENT,
  flushQueue,
  getAttentionQueuedReports,
  getQueuedReports,
  isSyncInProgress
} from '../../utils/offlineQueue';

export default function OfflineBanner() {
  const { submitReport, isMockMode } = useReports();
  const { isAuthenticated } = useAuth();
  const [online, setOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [items, setItems] = useState(() => getQueuedReports());
  const [syncing, setSyncing] = useState(false);
  const [authNeeded, setAuthNeeded] = useState(false);

  const refreshQueueState = useCallback(() => {
    setItems(getQueuedReports());
    setSyncing(isSyncInProgress());
  }, []);

  const runSync = useCallback(async (force = false) => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    if (!isMockMode && !isAuthenticated) {
      if (getQueuedReports().length > 0) setAuthNeeded(true);
      return;
    }

    setSyncing(true);
    try {
      const result = await flushQueue(async (payload) => submitReport(payload), { force });
      setAuthNeeded(Boolean(result.authRequired));
    } finally {
      refreshQueueState();
    }
  }, [submitReport, isAuthenticated, isMockMode, refreshQueueState]);

  useEffect(() => {
    const goOnline = () => {
      setOnline(true);
      runSync(true);
    };
    const goOffline = () => setOnline(false);

    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    window.addEventListener(OFFLINE_QUEUE_EVENT, refreshQueueState);

    runSync(false);

    const timer = setInterval(() => {
      refreshQueueState();
      if (navigator.onLine && getQueuedReports().some((i) => i.status === 'pending' && Date.now() >= (i.nextRetryAt || 0))) {
        runSync(false);
      }
    }, 4000);

    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
      window.removeEventListener(OFFLINE_QUEUE_EVENT, refreshQueueState);
      clearInterval(timer);
    };
  }, [refreshQueueState, runSync]);

  const attentionItems = getAttentionQueuedReports();
  const pendingCount = items.filter((i) => i.status !== 'needs_attention').length;

  if (online && items.length === 0) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        padding: '0.6rem 1rem',
        textAlign: 'center',
        fontWeight: 600,
        background: online ? '#FDF4E6' : '#FEE2E2',
        color: '#0B2545',
        borderBottom: '1px solid rgba(11, 37, 69, 0.15)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexWrap: 'wrap',
        gap: '0.75rem',
        fontSize: '0.875rem'
      }}
    >
      {!online && (
        <span>
          You are offline. Reports are saved on this device and will be sent automatically when you reconnect.
          {items.length > 0 ? ` (${items.length} saved)` : ''}
        </span>
      )}

      {online && pendingCount > 0 && (
        <>
          <span>
            {authNeeded
              ? `${pendingCount} saved report(s) waiting — please sign in to send them.`
              : syncing
                ? `Syncing ${pendingCount} saved report(s)...`
                : `${pendingCount} report(s) saved on this device waiting to be sent.`}
          </span>
          {authNeeded ? (
            <Link to="/login" className="btn btn-sm btn-primary" style={{ padding: '0.2rem 0.65rem' }}>
              Sign In to Sync
            </Link>
          ) : (
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              onClick={() => runSync(true)}
              disabled={syncing}
              style={{ padding: '0.2rem 0.65rem' }}
            >
              {syncing ? 'Syncing...' : 'Sync Now'}
            </button>
          )}
        </>
      )}

      {attentionItems.length > 0 && (
        <span>
          {attentionItems.length} saved report(s) need review before sending.{' '}
          <Link to={`/report?editQueued=${encodeURIComponent(attentionItems[0].queueId)}`} style={{ textDecoration: 'underline', fontWeight: 700 }}>
            Review & Fix
          </Link>
        </span>
      )}
    </div>
  );
}
