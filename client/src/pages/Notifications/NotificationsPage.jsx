import React, { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Breadcrumbs from '../../components/common/Breadcrumbs';
import Badge from '../../components/common/Badge';
import Button from '../../components/common/Button';
import NotificationPreferencesPanel from '../../components/common/NotificationPreferencesPanel';
import { useAuth } from '../../hooks/useAuth';
import { useReports } from '../../hooks/useReports';
import { apiRequest, IS_MOCK_MODE } from '../../lib/api';
import {
  fetchNotifications,
  fetchUnreadCount,
  markNotificationRead,
  markAllNotificationsRead
} from '../../lib/phase4Api';
import { formatLocalDateTime } from '../../lib/slaPresentation';
import { MOCK_NOTICES } from '../../data/mockNotifications';
import {
  FileText,
  ChevronDown,
  ChevronUp,
  Bell,
  ExternalLink,
  CheckCircle2,
  RotateCcw,
  Lock
} from 'lucide-react';

export const NotificationsPage = () => {
  const { t, i18n } = useTranslation();
  const { isAuthenticated, user } = useAuth();
  const { confirmCitizenResolution, reopenGrievance } = useReports();
  const locale = i18n.language === 'hi' ? 'hi-IN' : 'en-IN';

  const [selectedCategory, setSelectedCategory] = useState('All');
  const [expandedId, setExpandedId] = useState(null);

  const [publicNotices, setPublicNotices] = useState(() => (IS_MOCK_MODE ? MOCK_NOTICES : []));
  const [loadingNotices, setLoadingNotices] = useState(!IS_MOCK_MODE);
  const [noticesError, setNoticesError] = useState('');

  const [privateNotifications, setPrivateNotifications] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, limit: 10, total: 0, totalPages: 1, unreadCount: 0 });
  const [unreadCount, setUnreadCount] = useState(0);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [notifPage, setNotifPage] = useState(1);
  const [loadingPrivate, setLoadingPrivate] = useState(false);
  const [privateError, setPrivateError] = useState('');
  const [showPrefs, setShowPrefs] = useState(false);
  const [actionBusyId, setActionBusyId] = useState(null);
  const [actionFeedback, setActionFeedback] = useState(null);

  const categories = ['All', 'Sanitation & Drainage', 'Public Safety', 'Policy & Citizen Charter', 'Citizen Services'];

  const loadData = useCallback(async () => {
    if (IS_MOCK_MODE) return;
    setLoadingNotices(true);
    setNoticesError('');
    try {
      const noticesRes = await apiRequest('/notices');
      setPublicNotices(Array.isArray(noticesRes) ? noticesRes : []);
    } catch (err) {
      setNoticesError(err?.message || 'Unable to load official notices.');
    } finally {
      setLoadingNotices(false);
    }

    if (isAuthenticated) {
      setLoadingPrivate(true);
      setPrivateError('');
      try {
        const [privRes, unreadRes] = await Promise.all([
          fetchNotifications({ page: notifPage, limit: 10, unreadOnly }),
          fetchUnreadCount()
        ]);
        const items = Array.isArray(privRes?.data) ? privRes.data : [];
        setPrivateNotifications(items);
        if (privRes?.pagination) {
          setPagination(privRes.pagination);
        }
        setUnreadCount(Number(unreadRes?.unreadCount ?? privRes?.pagination?.unreadCount ?? 0));
      } catch (err) {
        setPrivateNotifications([]);
        setPrivateError(err?.message || t('notifications.loadError'));
      } finally {
        setLoadingPrivate(false);
      }
    } else {
      setPrivateNotifications([]);
      setUnreadCount(0);
    }
  }, [isAuthenticated, notifPage, unreadOnly, t]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const filteredNotices =
    selectedCategory === 'All'
      ? publicNotices
      : publicNotices.filter((n) => n.category === selectedCategory);

  const toggleExpand = (id) => {
    setExpandedId((prev) => (prev === id ? null : id));
  };

  const handleMarkRead = async (notifId) => {
    try {
      await markNotificationRead(notifId);
      setPrivateNotifications((prev) =>
        prev.map((n) => (n.id === notifId ? { ...n, read: true } : n))
      );
      setUnreadCount((c) => Math.max(0, c - 1));
    } catch {
      // Ignore read errors
    }
  };

  const handleMarkAllRead = async () => {
    try {
      await markAllNotificationsRead();
      await loadData();
    } catch {
      // Ignore read-all errors
    }
  };

  const handleConfirmResolution = async (notif) => {
    if (!notif.ticketNumber || actionBusyId) return;
    setActionBusyId(notif.id);
    setActionFeedback(null);
    try {
      const res = await confirmCitizenResolution(notif.ticketNumber, user);
      if (res?.success) {
        await handleMarkRead(notif.id);
        await loadData();
        setActionFeedback({ type: 'success', text: `Resolution confirmed for ${notif.ticketNumber}.` });
      } else {
        setActionFeedback({ type: 'error', text: res?.error || 'Unable to confirm resolution.' });
      }
    } finally {
      setActionBusyId(null);
    }
  };

  const handleReopen = async (notif) => {
    if (!notif.ticketNumber || actionBusyId) return;
    setActionBusyId(notif.id);
    setActionFeedback(null);
    try {
      const res = await reopenGrievance(
        notif.ticketNumber,
        'Citizen requested reopen from private notification.',
        user
      );
      if (res?.success) {
        await handleMarkRead(notif.id);
        await loadData();
        setActionFeedback({ type: 'success', text: `Ticket ${notif.ticketNumber} reopened for review.` });
      } else {
        setActionFeedback({ type: 'error', text: res?.error || 'Unable to reopen ticket.' });
      }
    } finally {
      setActionBusyId(null);
    }
  };

  return (
    <div>
      <Breadcrumbs items={[{ label: 'Citizen Services', to: '/services' }, { label: 'Notifications & Gazette' }]} />

      <div className="portal-container" style={{ paddingTop: '2rem', paddingBottom: '3rem' }}>
        {/* Private Per-User Notifications Section (Strictly Authenticated Owner Only) */}
        {isAuthenticated && (
          <div style={{ marginBottom: '2.5rem' }}>
            <div className="section-heading" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}>
                <Lock size={16} color="var(--color-gov-blue)" />
                {t('notifications.myNotificationsTitle')}
                <Badge variant="navy">{t('notifications.unreadCount', { count: unreadCount })}</Badge>
              </span>
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.8125rem', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={unreadOnly}
                    onChange={(e) => {
                      setUnreadOnly(e.target.checked);
                      setNotifPage(1);
                    }}
                  />
                  <span>{t('notifications.unreadOnly')}</span>
                </label>
                {unreadCount > 0 && (
                  <Button size="sm" variant="secondary" onClick={handleMarkAllRead}>
                    {t('notifications.markAllRead')}
                  </Button>
                )}
                <Button size="sm" variant="secondary" onClick={() => setShowPrefs((v) => !v)}>
                  {t('preferences.title')}
                </Button>
              </div>
            </div>

            {showPrefs && (
              <div style={{ marginTop: '1rem' }}>
                <NotificationPreferencesPanel />
              </div>
            )}

            {actionFeedback && (
              <div
                style={{
                  marginTop: '0.75rem',
                  padding: '0.75rem 1rem',
                  backgroundColor: actionFeedback.type === 'error' ? '#FEF2F2' : '#DCFCE7',
                  border: `1px solid ${actionFeedback.type === 'error' ? '#FECACA' : '#BBF7D0'}`,
                  borderRadius: '2px',
                  color: actionFeedback.type === 'error' ? '#991B1B' : '#166534',
                  fontSize: '0.875rem',
                  fontWeight: 600
                }}
              >
                {actionFeedback.text}
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', marginTop: '1rem' }}>
              {privateError ? (
                <div role="alert" style={{ padding: '1rem', backgroundColor: '#FEF2F2', border: '1px solid #FECACA', color: '#991B1B', fontSize: '0.875rem', borderRadius: '2px' }}>
                  {privateError}
                </div>
              ) : loadingPrivate ? (
                <div style={{ padding: '1rem', backgroundColor: '#FFFFFF', border: '1px solid var(--color-border)', fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>
                  Loading...
                </div>
              ) : privateNotifications.length === 0 ? (
                <div style={{ padding: '1.25rem', backgroundColor: '#FFFFFF', border: '1px solid var(--color-border)', borderRadius: '2px', fontSize: '0.875rem', color: 'var(--color-text-secondary)' }}>
                  {t('notifications.emptyState')}
                </div>
              ) : (
                privateNotifications.map((notif) => (
                  <div
                    key={notif.id}
                    style={{
                      backgroundColor: notif.read ? '#F8FAFC' : '#FFFFFF',
                      border: '1px solid var(--color-border)',
                      borderLeft: `4px solid ${notif.read ? '#94A3B8' : 'var(--color-gov-blue)'}`,
                      borderRadius: '2px',
                      padding: '1rem 1.25rem',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: '1rem'
                    }}
                  >
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.25rem' }}>
                        <strong style={{ color: 'var(--color-primary-navy)', fontSize: '0.9375rem' }}>
                          {notif.title}
                        </strong>
                        {!notif.read && <Badge variant="navy">New</Badge>}
                        <Badge variant="gold">{notif.metadata?.category || notif.type}</Badge>
                      </div>
                      <div style={{ fontSize: '0.875rem', color: 'var(--color-text-secondary)' }}>
                        {notif.message}
                      </div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', marginTop: '0.25rem' }}>
                        {formatLocalDateTime(notif.createdAt, locale)}
                      </div>
                    </div>

                    <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                      {notif.ticketNumber && (
                        <Link
                          to={`/track?ticket=${encodeURIComponent(notif.ticketNumber)}`}
                          style={{ fontSize: '0.8125rem', fontWeight: 600, color: 'var(--color-gov-blue)', marginRight: '0.25rem' }}
                        >
                          {t('notifications.viewRelated')} ({notif.ticketNumber})
                        </Link>
                      )}
                      {notif.type === 'ticket_resolved' && !notif.read && (
                        <>
                          <Button
                            size="sm"
                            variant="primary"
                            disabled={actionBusyId === notif.id}
                            onClick={() => handleConfirmResolution(notif)}
                            icon={CheckCircle2}
                          >
                            Confirm Resolution
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={actionBusyId === notif.id}
                            onClick={() => handleReopen(notif)}
                            icon={RotateCcw}
                          >
                            Reopen
                          </Button>
                        </>
                      )}
                      {!notif.read && (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => handleMarkRead(notif.id)}
                        >
                          {t('notifications.markRead')}
                        </Button>
                      )}
                    </div>
                  </div>
                ))
              )}

              {pagination.totalPages > 1 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '0.5rem' }}>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={notifPage <= 1}
                    onClick={() => setNotifPage((p) => Math.max(1, p - 1))}
                  >
                    {t('notifications.prevPage')}
                  </Button>
                  <span style={{ fontSize: '0.8125rem', color: 'var(--color-text-secondary)' }}>
                    {t('notifications.pageOf', { page: pagination.page, totalPages: pagination.totalPages })}
                  </span>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={notifPage >= pagination.totalPages}
                    onClick={() => setNotifPage((p) => p + 1)}
                  >
                    {t('notifications.nextPage')}
                  </Button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Public Official Notices & Municipal Gazette */}
        <div className="section-heading">
          <span>Official Public Notices &amp; Municipal Gazette</span>
          <Badge variant="navy">Public Bulletins</Badge>
        </div>

        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', margin: '1.5rem 0' }}>
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setSelectedCategory(cat)}
              style={{
                backgroundColor: selectedCategory === cat ? 'var(--color-gov-blue)' : '#FFFFFF',
                color: selectedCategory === cat ? '#FFFFFF' : 'var(--color-dark-slate)',
                border: '1px solid var(--color-border)',
                padding: '6px 14px',
                borderRadius: '2px',
                fontSize: '0.8125rem',
                fontWeight: 600,
                cursor: 'pointer'
              }}
            >
              {cat}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', marginBottom: '2.5rem' }}>
          {loadingNotices ? (
            <div style={{ padding: '2rem', textAlign: 'center', backgroundColor: '#FFFFFF', border: '1px solid var(--color-border)' }}>
              Loading official public notices...
            </div>
          ) : noticesError ? (
            <div style={{ padding: '1.5rem', backgroundColor: '#FEF2F2', border: '1px solid #FECACA', color: '#991B1B' }}>
              {noticesError}
            </div>
          ) : filteredNotices.length === 0 ? (
            <div
              style={{
                backgroundColor: '#FFFFFF',
                border: '1px solid var(--color-border)',
                borderRadius: '2px',
                padding: '3.5rem 2rem',
                textAlign: 'center',
                boxShadow: 'var(--shadow-subtle)'
              }}
            >
              <div
                style={{
                  width: '56px',
                  height: '56px',
                  borderRadius: '50%',
                  backgroundColor: '#F1F5F9',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  margin: '0 auto 1.25rem',
                  color: 'var(--color-gov-blue)'
                }}
              >
                <Bell size={28} />
              </div>
              <h3
                style={{
                  fontFamily: 'var(--font-serif)',
                  fontSize: '1.2rem',
                  color: 'var(--color-primary-navy)',
                  marginBottom: '0.5rem',
                  fontWeight: 600
                }}
              >
                No Active Gazette Circulars or Public Notices
              </h3>
              <p
                style={{
                  fontSize: '0.875rem',
                  color: 'var(--color-text-secondary)',
                  maxWidth: '520px',
                  margin: '0 auto',
                  lineHeight: 1.6
                }}
              >
                There are no active, non-expired official notices in this category right now.
              </p>
            </div>
          ) : (
            filteredNotices.map((notice) => {
              const nid = notice.id || notice._id;
              const isExpanded = expandedId === nid;
              return (
                <div
                  key={nid}
                  style={{
                    backgroundColor: '#FFFFFF',
                    border: '1px solid var(--color-border)',
                    borderRadius: '2px',
                    padding: '1.15rem 1.25rem',
                    boxShadow: 'var(--shadow-subtle)'
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem' }}>
                    <div>
                      <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap', marginBottom: '0.35rem' }}>
                        <Badge variant="navy">{notice.category || 'Official Notice'}</Badge>
                        {notice.targetArea && <Badge variant="gold">{notice.targetArea}</Badge>}
                        <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                          Published {notice.publishedAt ? new Date(notice.publishedAt).toLocaleDateString('en-IN') : ''}
                          {notice.expiresAt ? ` • Expires ${new Date(notice.expiresAt).toLocaleDateString('en-IN')}` : ''}
                        </span>
                      </div>
                      <h3 style={{ margin: 0, fontSize: '1rem', fontFamily: 'var(--font-serif)', color: 'var(--color-primary-navy)' }}>
                        {notice.title}
                      </h3>
                    </div>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => toggleExpand(nid)}
                      icon={isExpanded ? ChevronUp : ChevronDown}
                    >
                      {isExpanded ? 'Hide' : 'Details'}
                    </Button>
                  </div>

                  {isExpanded && (
                    <div style={{ marginTop: '0.85rem', paddingTop: '0.85rem', borderTop: '1px solid var(--color-border)', fontSize: '0.875rem', color: 'var(--color-text-secondary)' }}>
                      <p style={{ margin: '0 0 0.65rem 0', lineHeight: 1.6 }}>{notice.message}</p>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.8125rem' }}>
                        <FileText size={14} color="var(--color-gov-blue)" />
                        <strong>Source:</strong> {notice.sourceName}
                        {notice.sourceUrl && (
                          <a
                            href={notice.sourceUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            style={{ color: 'var(--color-gov-blue)', display: 'inline-flex', alignItems: 'center', gap: '3px', fontWeight: 600 }}
                          >
                            Verify Source <ExternalLink size={12} />
                          </a>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};

export default NotificationsPage;
