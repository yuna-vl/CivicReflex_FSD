import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Link } from 'react-router-dom';
import { Megaphone, Pause, Play, ChevronLeft, ChevronRight, ExternalLink } from 'lucide-react';
import { apiRequest, IS_MOCK_MODE } from '../../lib/api';
import { TICKER_NOTICES } from '../../data/mockNotifications';

const POLL_INTERVAL_MS = 45000;

export const AnnouncementTicker = () => {
  const [items, setItems] = useState(() =>
    IS_MOCK_MODE
      ? TICKER_NOTICES.map((text, idx) => ({ id: `mock-${idx}`, type: 'notice', text }))
      : []
  );
  const [loading, setLoading] = useState(!IS_MOCK_MODE);
  const [error, setError] = useState(null);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isPaused, setIsPaused] = useState(false);
  const inFlightRef = useRef(false);
  const abortControllerRef = useRef(null);

  const fetchTicker = useCallback(async () => {
    if (IS_MOCK_MODE || inFlightRef.current) return;
    inFlightRef.current = true;
    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const data = await apiRequest('/ticker', { signal: controller.signal });
      const rawItems = Array.isArray(data?.items) ? data.items : [];
      const seen = new Set();
      const deduped = [];
      for (const item of rawItems) {
        const key = `${item.id || ''}:${item.text || ''}`;
        if (!item?.text || seen.has(key)) continue;
        seen.add(key);
        deduped.push(item);
      }
      setItems(deduped);
      setError(null);
      setCurrentIndex((prev) => (deduped.length > 0 ? prev % deduped.length : 0));
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setError(err?.message || 'Live updates temporarily unavailable.');
    } finally {
      inFlightRef.current = false;
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (IS_MOCK_MODE) return undefined;
    let active = true;
    fetchTicker();

    const poll = setInterval(() => {
      if (active && (typeof document === 'undefined' || document.visibilityState === 'visible')) {
        fetchTicker();
      }
    }, POLL_INTERVAL_MS);

    const handleVisibility = () => {
      if (active && document.visibilityState === 'visible') {
        fetchTicker();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }

    return () => {
      active = false;
      clearInterval(poll);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
      inFlightRef.current = false;
    };
  }, [fetchTicker]);

  // Auto advance notice every 6 seconds unless paused
  useEffect(() => {
    if (isPaused || items.length <= 1) return undefined;

    const timer = setInterval(() => {
      setCurrentIndex((prev) => (prev + 1) % items.length);
    }, 6000);

    return () => clearInterval(timer);
  }, [isPaused, items.length]);

  const handlePrev = () => {
    if (items.length === 0) return;
    setCurrentIndex((prev) => (prev - 1 + items.length) % items.length);
  };

  const handleNext = () => {
    if (items.length === 0) return;
    setCurrentIndex((prev) => (prev + 1) % items.length);
  };

  const togglePause = () => {
    setIsPaused((prev) => !prev);
  };

  const activeItem = items.length > 0 ? items[currentIndex % items.length] : null;

  return (
    <div
      className="announcement-ticker"
      style={{
        backgroundColor: '#FFFFFF',
        borderBottom: '1px solid var(--color-border)',
        boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
        fontSize: '0.8125rem'
      }}
      aria-label="Public Notices and Civic Activity"
    >
      <div
        className="portal-container"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '0.75rem',
          paddingTop: '0.35rem',
          paddingBottom: '0.35rem'
        }}
      >
        {/* Ticker Badge */}
        <div
          style={{
            backgroundColor: 'var(--color-alert-red)',
            color: '#FFFFFF',
            fontWeight: 700,
            fontSize: '0.6875rem',
            padding: '3px 8px',
            borderRadius: '2px',
            textTransform: 'uppercase',
            letterSpacing: '0.04em',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '5px',
            flexShrink: 0
          }}
        >
          <Megaphone size={12} aria-hidden="true" />
          <span>{activeItem?.label || 'Latest Notices'}</span>
        </div>

        {/* Ticker Content Display */}
        <div
          style={{
            flex: '1 1 auto',
            minWidth: 0,
            overflow: 'hidden',
            whiteSpace: 'nowrap',
            textOverflow: 'ellipsis',
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem'
          }}
        >
          {loading ? (
            <span style={{ color: 'var(--color-text-muted)' }}>
              Loading live civic updates...
            </span>
          ) : activeItem ? (
            <>
              <span
                title={activeItem.text}
                style={{
                  color: 'var(--color-primary-navy)',
                  fontWeight: 500,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  transition: 'opacity 0.25s ease'
                }}
              >
                {activeItem.text}
              </span>
              {activeItem.sourceUrl && (
                <a
                  href={activeItem.sourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    color: 'var(--color-gov-blue)',
                    fontSize: '0.75rem',
                    fontWeight: 600,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '2px',
                    flexShrink: 0,
                    textDecoration: 'underline'
                  }}
                >
                  <span>{activeItem.sourceName || 'Source'}</span>
                  <ExternalLink size={11} aria-hidden="true" />
                </a>
              )}
            </>
          ) : (
            <span style={{ color: 'var(--color-text-muted)' }}>
              {error ? 'Civic activity feed temporarily unavailable.' : 'No active civic updates at this time.'}
            </span>
          )}
        </div>

        {/* Action Controls: Prev, Pause/Play, Next, All Notices link */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '4px',
            flexShrink: 0
          }}
        >
          <button
            type="button"
            onClick={togglePause}
            disabled={items.length <= 1}
            aria-label={isPaused ? 'Resume scrolling notices' : 'Pause scrolling notices'}
            title={isPaused ? 'Play' : 'Pause'}
            style={{
              background: '#F1F5F9',
              border: '1px solid var(--color-border)',
              borderRadius: '2px',
              padding: '2px 5px',
              cursor: items.length <= 1 ? 'default' : 'pointer',
              color: 'var(--color-dark-slate)',
              display: 'flex',
              alignItems: 'center'
            }}
          >
            {isPaused ? <Play size={12} /> : <Pause size={12} />}
          </button>

          <button
            type="button"
            onClick={handlePrev}
            disabled={items.length <= 1}
            aria-label="Previous notice"
            title="Previous Notice"
            style={{
              background: '#F1F5F9',
              border: '1px solid var(--color-border)',
              borderRadius: '2px',
              padding: '2px 5px',
              cursor: items.length <= 1 ? 'default' : 'pointer',
              color: 'var(--color-dark-slate)',
              display: 'flex',
              alignItems: 'center'
            }}
          >
            <ChevronLeft size={12} />
          </button>

          <button
            type="button"
            onClick={handleNext}
            disabled={items.length <= 1}
            aria-label="Next notice"
            title="Next Notice"
            style={{
              background: '#F1F5F9',
              border: '1px solid var(--color-border)',
              borderRadius: '2px',
              padding: '2px 5px',
              cursor: items.length <= 1 ? 'default' : 'pointer',
              color: 'var(--color-dark-slate)',
              display: 'flex',
              alignItems: 'center'
            }}
          >
            <ChevronRight size={12} />
          </button>

          <span style={{ color: 'var(--color-border-dark)', margin: '0 2px' }}>|</span>

          <Link
            to="/notifications"
            style={{
              color: 'var(--color-gov-blue)',
              fontWeight: 600,
              fontSize: '0.75rem',
              textDecoration: 'none'
            }}
          >
            View Gazette Notices
          </Link>
        </div>
      </div>
    </div>
  );
};

export default AnnouncementTicker;
