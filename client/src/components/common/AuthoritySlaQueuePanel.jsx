import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Clock, ShieldAlert, PauseCircle, UserX } from 'lucide-react';
import Badge from './Badge';
import Table from './Table';
import { fetchScopedTickets } from '../../lib/phase4Api';
import { computeSlaPresentation, formatLocalDateTime } from '../../lib/slaPresentation';

export function AuthoritySlaQueuePanel() {
  const { t, i18n } = useTranslation();
  const locale = i18n.language === 'hi' ? 'hi-IN' : 'en-IN';
  const [tickets, setTickets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('all');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError('');
      try {
        const res = await fetchScopedTickets({ limit: 100 });
        const list = Array.isArray(res?.items) ? res.items : Array.isArray(res) ? res : [];
        if (!cancelled) setTickets(list);
      } catch (err) {
        if (!cancelled) setError(err?.message || 'Unable to load SLA queue');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const enriched = useMemo(() => {
    const now = new Date();
    return tickets
      .filter((tk) => !['Resolved', 'Citizen-Confirmed', 'Rejected by Moderation', 'Duplicate'].includes(tk.currentStatus))
      .map((tk) => {
        const sla = computeSlaPresentation(tk, now);
        const unassignedUrgent =
          !tk.assignedOfficerId &&
          tk.assignmentDeadlineAt &&
          !tk.assignmentEscalatedAt &&
          new Date(tk.assignmentDeadlineAt).getTime() - now.getTime() <= 4 * 3600 * 1000;
        const urgencyRank =
          sla.stateKey === 'escalated_l2' ? 1
            : sla.stateKey === 'breached_l1' ? 2
              : sla.stateKey === 'overdue_pending_sweep' ? 3
                : sla.stateKey === 'warning_l0' ? 4
                  : unassignedUrgent ? 5
                    : sla.isPaused ? 6 : 7;
        return { ...tk, _sla: sla, _unassignedUrgent: Boolean(unassignedUrgent), _urgencyRank: urgencyRank };
      })
      .sort((a, b) => a._urgencyRank - b._urgencyRank);
  }, [tickets]);

  const counts = useMemo(() => ({
    dueSoon: enriched.filter((tItem) => tItem._sla.stateKey === 'warning_l0').length,
    breached: enriched.filter((tItem) => tItem._sla.stateKey === 'breached_l1' || tItem._sla.stateKey === 'overdue_pending_sweep').length,
    escalatedL2: enriched.filter((tItem) => tItem._sla.stateKey === 'escalated_l2').length,
    unassignedUrgent: enriched.filter((tItem) => tItem._unassignedUrgent).length,
    paused: enriched.filter((tItem) => tItem._sla.isPaused).length
  }), [enriched]);

  const filtered = useMemo(() => {
    if (filter === 'dueSoon') return enriched.filter((tItem) => tItem._sla.stateKey === 'warning_l0');
    if (filter === 'breached') return enriched.filter((tItem) => tItem._sla.stateKey === 'breached_l1' || tItem._sla.stateKey === 'overdue_pending_sweep');
    if (filter === 'escalatedL2') return enriched.filter((tItem) => tItem._sla.stateKey === 'escalated_l2');
    if (filter === 'unassigned') return enriched.filter((tItem) => tItem._unassignedUrgent);
    if (filter === 'paused') return enriched.filter((tItem) => tItem._sla.isPaused);
    return enriched;
  }, [enriched, filter]);

  const columns = [
    { key: 'ticketNumber', header: 'Ticket #' },
    { key: 'category', header: 'Category' },
    { key: 'ward', header: 'Ward' },
    {
      key: 'currentStatus',
      header: 'Status',
      render: (val) => <Badge status={val} />
    },
    {
      key: 'slaState',
      header: 'SLA State',
      render: (_val, row) => (
        <span style={{ fontWeight: 700, fontSize: '0.78rem', color: row?._sla?.tone === 'danger' ? '#991B1B' : row?._sla?.tone === 'warning' ? '#92400E' : '#1E40AF' }}>
          {t(`sla.states.${row?._sla?.stateKey || 'on_track'}`)}
        </span>
      )
    },
    {
      key: 'expectedResolutionDate',
      header: t('sla.deadlineLabel'),
      render: (val) => formatLocalDateTime(val, locale)
    }
  ];

  const filterButtons = [
    { key: 'all', label: `${t('monitoring.filterAll')} (${enriched.length})` },
    { key: 'dueSoon', label: `${t('monitoring.dueSoon')} (${counts.dueSoon})` },
    { key: 'breached', label: `${t('monitoring.breached')} (${counts.breached})` },
    { key: 'escalatedL2', label: `${t('monitoring.escalatedL2')} (${counts.escalatedL2})` },
    { key: 'unassigned', label: `${t('monitoring.unassignedUrgent')} (${counts.unassignedUrgent})` },
    { key: 'paused', label: `${t('monitoring.paused')} (${counts.paused})` }
  ];

  return (
    <section
      aria-label={t('monitoring.authoritySlaTitle')}
      style={{
        backgroundColor: '#FFFFFF',
        border: '1px solid var(--color-border)',
        borderRadius: '2px',
        padding: '1.25rem 1.5rem',
        marginBottom: '1.5rem',
        boxShadow: 'var(--shadow-subtle)'
      }}
    >
      <div style={{ marginBottom: '1rem' }}>
        <h3 style={{ fontFamily: 'var(--font-serif)', fontSize: '1.125rem', color: 'var(--color-primary-navy)', margin: 0 }}>
          {t('monitoring.authoritySlaTitle')}
        </h3>
        <div style={{ fontSize: '0.78rem', color: 'var(--color-text-secondary)', marginTop: '2px' }}>
          {t('monitoring.authoritySlaSubtitle')}
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.75rem', marginBottom: '1rem' }}>
        <div style={{ padding: '0.75rem', backgroundColor: '#FFFBEB', border: '1px solid #FDE68A', borderRadius: '2px' }}>
          <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#92400E', display: 'flex', alignItems: 'center', gap: '4px' }}>
            <Clock size={13} aria-hidden="true" /> {t('monitoring.dueSoon')}
          </div>
          <div style={{ fontSize: '1.35rem', fontWeight: 700, color: '#92400E' }}>{counts.dueSoon}</div>
        </div>
        <div style={{ padding: '0.75rem', backgroundColor: '#FEF2F2', border: '1px solid #FECACA', borderRadius: '2px' }}>
          <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#991B1B', display: 'flex', alignItems: 'center', gap: '4px' }}>
            <AlertTriangle size={13} aria-hidden="true" /> {t('monitoring.breached')}
          </div>
          <div style={{ fontSize: '1.35rem', fontWeight: 700, color: '#991B1B' }}>{counts.breached}</div>
        </div>
        <div style={{ padding: '0.75rem', backgroundColor: '#FEF2F2', border: '1px solid #FCA5A5', borderRadius: '2px' }}>
          <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#7F1D1D', display: 'flex', alignItems: 'center', gap: '4px' }}>
            <ShieldAlert size={13} aria-hidden="true" /> {t('monitoring.escalatedL2')}
          </div>
          <div style={{ fontSize: '1.35rem', fontWeight: 700, color: '#7F1D1D' }}>{counts.escalatedL2}</div>
        </div>
        <div style={{ padding: '0.75rem', backgroundColor: '#F8FAFC', border: '1px solid var(--color-border)', borderRadius: '2px' }}>
          <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--color-primary-navy)', display: 'flex', alignItems: 'center', gap: '4px' }}>
            <UserX size={13} aria-hidden="true" /> {t('monitoring.unassignedUrgent')}
          </div>
          <div style={{ fontSize: '1.35rem', fontWeight: 700, color: 'var(--color-primary-navy)' }}>{counts.unassignedUrgent}</div>
        </div>
        <div style={{ padding: '0.75rem', backgroundColor: '#EFF6FF', border: '1px solid #BFDBFE', borderRadius: '2px' }}>
          <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#1E40AF', display: 'flex', alignItems: 'center', gap: '4px' }}>
            <PauseCircle size={13} aria-hidden="true" /> {t('monitoring.paused')}
          </div>
          <div style={{ fontSize: '1.35rem', fontWeight: 700, color: '#1E40AF' }}>{counts.paused}</div>
        </div>
      </div>

      <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', marginBottom: '0.9rem' }}>
        {filterButtons.map((btn) => (
          <button
            key={btn.key}
            type="button"
            onClick={() => setFilter(btn.key)}
            className={`btn btn-sm ${filter === btn.key ? 'btn-primary' : 'btn-secondary'}`}
          >
            {btn.label}
          </button>
        ))}
      </div>

      {error ? (
        <div role="alert" style={{ padding: '0.75rem', backgroundColor: '#FEF2F2', border: '1px solid #FECACA', color: '#991B1B', fontSize: '0.85rem' }}>
          {error}
        </div>
      ) : loading ? (
        <div style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)' }}>Loading SLA queue...</div>
      ) : (
        <Table
          columns={columns}
          data={filtered.slice(0, 15)}
          emptyMessage="No active SLA tickets in this filter."
          caption={t('monitoring.authoritySlaTitle')}
        />
      )}
    </section>
  );
}

export default AuthoritySlaQueuePanel;
