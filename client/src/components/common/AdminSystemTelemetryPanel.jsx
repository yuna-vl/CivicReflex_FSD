import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Activity, GitMerge, Mail, AlertOctagon } from 'lucide-react';
import Badge from './Badge';
import Table from './Table';
import {
  fetchAdminSlaHealth,
  fetchAdminDlqJobs,
  fetchAdminNotificationDelivery,
  fetchMergeHistory
} from '../../lib/phase4Api';
import { formatLocalDateTime } from '../../lib/slaPresentation';

export function AdminSystemTelemetryPanel() {
  const { t, i18n } = useTranslation();
  const locale = i18n.language === 'hi' ? 'hi-IN' : 'en-IN';
  const [loading, setLoading] = useState(true);
  const [slaHealth, setSlaHealth] = useState(null);
  const [dlqState, setDlqState] = useState({ available: false, items: [], pagination: { total: 0 } });
  const [deliveryState, setDeliveryState] = useState(null);
  const [mergeHistory, setMergeHistory] = useState([]);
  const [mergeCounts, setMergeCounts] = useState({ total: 0, active: 0, reversed: 0 });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const [slaRes, dlqRes, delivRes, mergeRes] = await Promise.all([
          fetchAdminSlaHealth({ page: 1, limit: 5 }).catch(() => null),
          fetchAdminDlqJobs({ page: 1, limit: 10 }).catch(() => ({ available: false, items: [], pagination: { total: 0 } })),
          fetchAdminNotificationDelivery({ page: 1, limit: 10 }).catch(() => null),
          fetchMergeHistory({ page: 1, limit: 10 }).catch(() => ({ data: [], pagination: { total: 0 } }))
        ]);

        if (cancelled) return;
        setSlaHealth(slaRes);
        setDlqState(dlqRes || { available: false, items: [], pagination: { total: 0 } });
        setDeliveryState(delivRes);

        const merges = Array.isArray(mergeRes?.data) ? mergeRes.data : [];
        setMergeHistory(merges);
        setMergeCounts({
          total: mergeRes?.pagination?.total ?? merges.length,
          active: merges.filter((m) => m.status === 'active').length,
          reversed: merges.filter((m) => m.status === 'reversed').length
        });
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const mergeColumns = [
    { key: 'mergeId', label: 'Merge ID' },
    { key: 'canonicalReportId', label: 'Canonical' },
    { key: 'duplicateReportId', label: 'Duplicate' },
    {
      key: 'status',
      label: 'Status',
      render: (row) => (
        <Badge variant={row.status === 'active' ? 'gold' : 'navy'}>
          {row.status}
        </Badge>
      )
    },
    {
      key: 'mergedAt',
      label: 'Timestamp',
      render: (row) => formatLocalDateTime(row.mergedAt, locale)
    }
  ];

  const health = slaHealth?.health || {};
  const emailSummary = deliveryState?.emailSummary || {};
  const outboxSummary = deliveryState?.outboxSummary || {};

  return (
    <section
      aria-label={t('monitoring.adminMonitoringTitle')}
      style={{
        backgroundColor: '#FFFFFF',
        border: '1px solid var(--color-border)',
        borderRadius: '2px',
        padding: '1.25rem 1.5rem',
        marginTop: '1.5rem',
        boxShadow: 'var(--shadow-subtle)'
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.9rem' }}>
        <Activity size={18} color="var(--color-primary-navy)" aria-hidden="true" />
        <h3 style={{ margin: 0, fontFamily: 'var(--font-serif)', fontSize: '1.125rem', color: 'var(--color-primary-navy)' }}>
          {t('monitoring.adminMonitoringTitle')}
        </h3>
      </div>

      {loading ? (
        <div style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)' }}>Loading telemetry...</div>
      ) : (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(165px, 1fr))', gap: '0.75rem', marginBottom: '1.25rem' }}>
            <div style={{ padding: '0.75rem', backgroundColor: '#F8FAFC', border: '1px solid var(--color-border)', borderRadius: '2px' }}>
              <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--color-text-muted)' }}>Active SLA / Overdue</div>
              <div style={{ fontSize: '1.2rem', fontWeight: 700, color: 'var(--color-primary-navy)' }}>
                {health.activeTickets ?? 0} / {health.overdueTickets ?? 0}
              </div>
            </div>
            <div style={{ padding: '0.75rem', backgroundColor: '#FEF2F2', border: '1px solid #FECACA', borderRadius: '2px' }}>
              <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#991B1B' }}>Breached (L1) / Escalated (L2)</div>
              <div style={{ fontSize: '1.2rem', fontWeight: 700, color: '#991B1B' }}>
                {health.breachedL1 ?? 0} / {health.escalatedL2 ?? 0}
              </div>
            </div>
            <div style={{ padding: '0.75rem', backgroundColor: '#EFF6FF', border: '1px solid #BFDBFE', borderRadius: '2px' }}>
              <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#1E40AF', display: 'flex', alignItems: 'center', gap: '4px' }}>
                <Mail size={13} aria-hidden="true" /> Email (Sent / Failed)
              </div>
              <div style={{ fontSize: '1.1rem', fontWeight: 700, color: '#1E40AF', marginTop: '2px' }}>
                {emailSummary.sent ?? 0} / {emailSummary.failed ?? 0}
              </div>
              <div style={{ fontSize: '0.7rem', color: 'var(--color-text-secondary)' }}>
                Outbox Pending: {outboxSummary.pending ?? 0} | Failed: {outboxSummary.failed ?? 0}
              </div>
            </div>
            <div style={{ padding: '0.75rem', backgroundColor: '#FFFBEB', border: '1px solid #FDE68A', borderRadius: '2px' }}>
              <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#92400E', display: 'flex', alignItems: 'center', gap: '4px' }}>
                <AlertOctagon size={13} aria-hidden="true" /> Dead-Letter Queue
              </div>
              <div style={{ fontSize: '1.1rem', fontWeight: 700, color: '#92400E', marginTop: '2px' }}>
                {dlqState.available ? `${dlqState.pagination?.total ?? 0} Jobs` : 'Unavailable'}
              </div>
            </div>
            <div style={{ padding: '0.75rem', backgroundColor: '#F8FAFC', border: '1px solid var(--color-border)', borderRadius: '2px' }}>
              <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--color-primary-navy)', display: 'flex', alignItems: 'center', gap: '4px' }}>
                <GitMerge size={13} aria-hidden="true" /> Merges ({mergeCounts.total})
              </div>
              <div style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--color-primary-navy)', marginTop: '4px' }}>
                {mergeCounts.active} Active / {mergeCounts.reversed} Reversed
              </div>
            </div>
            <div style={{ padding: '0.75rem', backgroundColor: '#F8FAFC', border: '1px solid var(--color-border)', borderRadius: '2px' }}>
              <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--color-text-muted)' }}>
                Worker Heartbeat
              </div>
              <div style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--color-primary-navy)', marginTop: '4px' }}>
                {Array.isArray(slaHealth?.workers) && slaHealth.workers.length > 0
                  ? `${slaHealth.workers.filter((w) => w.status === 'online').length} Online / ${slaHealth.workers.length} Total`
                  : 'No Active Heartbeat'}
              </div>
              <div style={{ fontSize: '0.7rem', color: 'var(--color-text-secondary)' }}>
                Last Sweep: {slaHealth?.lastSuccessSweep?.completedAt ? formatLocalDateTime(slaHealth.lastSuccessSweep.completedAt, locale) : 'None'}
              </div>
            </div>
          </div>

          <Table
            columns={mergeColumns}
            data={mergeHistory}
            emptyMessage={t('duplicates.authority.noHistory')}
            caption={t('duplicates.authority.historyTitle')}
          />
        </>
      )}
    </section>
  );
}

export default AdminSystemTelemetryPanel;
