import React, { useEffect, useState, useCallback } from 'react';
import { useReports } from '../../hooks/useReports';
import Button from '../../components/common/Button';
import {
  fetchAuthorityOverviewAnalytics,
  fetchAuthorityWardAnalytics,
  fetchAuthorityDepartmentAnalytics
} from '../../lib/phase4Api';

export const AuthorityAnalyticsPage = () => {
  const { reports } = useReports();
  const [range, setRange] = useState('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [overview, setOverview] = useState(null);
  const [wardMetrics, setWardMetrics] = useState([]);
  const [departmentSla, setDepartmentSla] = useState([]);

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = range === 'all' ? {} : { range };
      const [ovRes, wardRes, deptRes] = await Promise.all([
        fetchAuthorityOverviewAnalytics(params),
        fetchAuthorityWardAnalytics({ ...params, page: 1, limit: 50 }),
        fetchAuthorityDepartmentAnalytics({ ...params, page: 1, limit: 50 })
      ]);
      setOverview(ovRes || null);
      setWardMetrics(Array.isArray(wardRes?.data) ? wardRes.data : []);
      setDepartmentSla(Array.isArray(deptRes?.data) ? deptRes.data : []);
    } catch (err) {
      setOverview(null);
      setWardMetrics([]);
      setDepartmentSla([]);
      setError(err?.message || 'Unable to load municipal analytics.');
    } finally {
      setLoading(false);
    }
  }, [range]);

  useEffect(() => {
    loadAnalytics();
  }, [loadAnalytics]);

  const totalReports = overview?.totalReports ?? 0;
  const resolvedReports = overview?.resolvedReports ?? 0;
  const resolutionPercentage = overview?.resolutionRate;
  const avgResolutionHours = overview?.avgResolutionTimeHours;

  const nonRejectedReports = React.useMemo(
    () => (reports || []).filter((r) => r.status !== 'Rejected by Moderation' && r.status !== 'Rejected' && r.status !== 'Duplicate'),
    [reports]
  );
  const priorityTotal = nonRejectedReports.length;
  const priorityDistribution = ['Critical', 'High', 'Medium', 'Low'].map((level) => {
    const count = nonRejectedReports.filter((r) => r.severity === level).length;
    const percentage = priorityTotal > 0 ? Math.round((count / priorityTotal) * 100) : 0;
    const colorMap = {
      Critical: 'var(--color-alert-red)',
      High: '#D97706',
      Medium: 'var(--color-gov-blue)',
      Low: '#64748B'
    };
    return { level: `${level} Priority`, count, percentage, color: colorMap[level] };
  });

  return (
    <div>
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: '1rem', marginBottom: '1.5rem' }}>
        <div>
          <h1 style={{ fontFamily: 'var(--font-serif)', fontSize: '1.75rem', color: 'var(--color-primary-navy)', margin: '0 0 0.25rem 0' }}>
            Ward Performance &amp; Municipal SLA Analytics
          </h1>
          <p style={{ fontSize: '0.8125rem', color: 'var(--color-text-secondary)', margin: 0 }}>
            Zonal performance indices, Citizen Charter SLA compliance rates, and turnaround analytics from live MongoDB records.
          </p>
        </div>

        <div style={{ display: 'flex', gap: '0.4rem' }}>
          {[
            { key: 'all', label: 'All Time' },
            { key: '7d', label: '7 Days' },
            { key: '30d', label: '30 Days' },
            { key: '90d', label: '90 Days' }
          ].map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => setRange(opt.key)}
              className={`btn btn-sm ${range === opt.key ? 'btn-primary' : 'btn-secondary'}`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div role="alert" style={{ marginBottom: '1.5rem', padding: '0.85rem 1rem', backgroundColor: '#FEF2F2', border: '1px solid #FECACA', color: '#991B1B', borderRadius: '2px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem' }}>
          <span>{error}</span>
          <Button size="sm" variant="secondary" onClick={loadAnalytics}>Retry</Button>
        </div>
      )}

      {/* Top 4 Metric Summaries */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
          gap: '1rem',
          marginBottom: '2rem'
        }}
      >
        <div style={{ backgroundColor: '#FFFFFF', border: '1px solid var(--color-border)', padding: '1.25rem', borderRadius: '2px' }}>
          <div style={{ fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--color-text-muted)' }}>
            Canonical Reports ({range.toUpperCase()})
          </div>
          <div style={{ fontSize: '1.75rem', fontWeight: 700, color: 'var(--color-primary-navy)', marginTop: '0.25rem' }}>
            {loading ? '...' : totalReports}
          </div>
          <div style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)' }}>
            Open: {overview?.openReports ?? 0} | Overdue: {overview?.overdueTickets ?? 0}
          </div>
        </div>

        <div style={{ backgroundColor: '#FFFFFF', border: '1px solid var(--color-border)', padding: '1.25rem', borderRadius: '2px' }}>
          <div style={{ fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--color-text-muted)' }}>
            Resolution Rate
          </div>
          <div style={{ fontSize: '1.75rem', fontWeight: 700, color: 'var(--color-success-green)', marginTop: '0.25rem' }}>
            {loading ? '...' : resolutionPercentage !== null && resolutionPercentage !== undefined ? `${resolutionPercentage}%` : '—'}
          </div>
          <div style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)' }}>
            Resolved: {resolvedReports}
          </div>
        </div>

        <div style={{ backgroundColor: '#FFFFFF', border: '1px solid var(--color-border)', padding: '1.25rem', borderRadius: '2px' }}>
          <div style={{ fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--color-text-muted)' }}>
            Avg Resolution Time
          </div>
          <div style={{ fontSize: '1.75rem', fontWeight: 700, color: 'var(--color-gov-blue)', marginTop: '0.25rem' }}>
            {loading ? '...' : avgResolutionHours !== null && avgResolutionHours !== undefined ? `${avgResolutionHours} hrs` : '—'}
          </div>
          <div style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)' }}>
            Excludes paused clarification time
          </div>
        </div>

        <div style={{ backgroundColor: '#FFFFFF', border: '1px solid var(--color-border)', padding: '1.25rem', borderRadius: '2px' }}>
          <div style={{ fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--color-text-muted)' }}>
            Excluded Records
          </div>
          <div style={{ fontSize: '1.75rem', fontWeight: 700, color: 'var(--color-primary-navy)', marginTop: '0.25rem' }}>
            {loading ? '...' : (overview?.rejectedReports ?? 0) + (overview?.duplicateReports ?? 0)}
          </div>
          <div style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)' }}>
            Rejected: {overview?.rejectedReports ?? 0} | Duplicates: {overview?.duplicateReports ?? 0}
          </div>
        </div>
      </div>

      {/* Ward-Wise Breakdown Table */}
      <div
        style={{
          backgroundColor: '#FFFFFF',
          border: '1px solid var(--color-border)',
          borderRadius: '2px',
          padding: '1.5rem',
          boxShadow: 'var(--shadow-subtle)',
          marginBottom: '2rem'
        }}
      >
        <h3 style={{ fontFamily: 'var(--font-serif)', fontSize: '1.125rem', color: 'var(--color-primary-navy)', margin: '0 0 1rem 0' }}>
          Ward-Wise Redressal Performance (Grouped by Unique Ward UID)
        </h3>
        {loading ? (
          <div style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)' }}>Loading ward analytics...</div>
        ) : wardMetrics.length === 0 ? (
          <div style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)' }}>No ward records match the selected filters.</div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="gov-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8125rem' }}>
              <thead>
                <tr style={{ backgroundColor: '#F8FAFC', borderBottom: '2px solid var(--color-border)' }}>
                  <th style={{ padding: '10px 12px', textAlign: 'left' }}>Ward Jurisdiction</th>
                  <th style={{ padding: '10px 12px', textAlign: 'center' }}>Total</th>
                  <th style={{ padding: '10px 12px', textAlign: 'center' }}>Resolved</th>
                  <th style={{ padding: '10px 12px', textAlign: 'center' }}>Open</th>
                  <th style={{ padding: '10px 12px', textAlign: 'center' }}>Overdue</th>
                  <th style={{ padding: '10px 12px', textAlign: 'center' }}>Avg Time</th>
                  <th style={{ padding: '10px 12px', textAlign: 'center' }}>Resolution Rate</th>
                </tr>
              </thead>
              <tbody>
                {wardMetrics.map((wm) => (
                  <tr key={wm.wardUid} style={{ borderBottom: '1px solid var(--color-border-light)' }}>
                    <td style={{ padding: '10px 12px', fontWeight: 700, color: 'var(--color-primary-navy)' }}>
                      {wm.wardName}
                    </td>
                    <td style={{ padding: '10px 12px', textAlign: 'center', fontWeight: 600 }}>{wm.totalReports}</td>
                    <td style={{ padding: '10px 12px', textAlign: 'center', color: 'var(--color-success-green)', fontWeight: 700 }}>{wm.resolvedReports}</td>
                    <td style={{ padding: '10px 12px', textAlign: 'center', color: '#B7791F', fontWeight: 600 }}>{wm.openReports}</td>
                    <td style={{ padding: '10px 12px', textAlign: 'center', color: '#991B1B', fontWeight: 600 }}>{wm.overdueTickets}</td>
                    <td style={{ padding: '10px 12px', textAlign: 'center', fontFamily: 'monospace', fontWeight: 600 }}>
                      {wm.avgResolutionTimeHours !== null ? `${wm.avgResolutionTimeHours}h` : '—'}
                    </td>
                    <td style={{ padding: '10px 12px', textAlign: 'center' }}>
                      <span style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--color-gov-blue)', backgroundColor: '#EEF3F8', padding: '2px 8px', borderRadius: '2px' }}>
                        {wm.resolutionRate !== null ? `${wm.resolutionRate}%` : '—'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Grid: Department Performance & Priority Distribution */}
      <div className="grid-2" style={{ gap: '1.5rem' }}>
        {/* Department SLA Table */}
        <div
          style={{
            backgroundColor: '#FFFFFF',
            border: '1px solid var(--color-border)',
            borderRadius: '2px',
            padding: '1.5rem',
            boxShadow: 'var(--shadow-subtle)'
          }}
        >
          <div style={{ marginBottom: '1rem' }}>
            <h3 style={{ fontFamily: 'var(--font-serif)', fontSize: '1.125rem', color: 'var(--color-primary-navy)', margin: '0 0 0.25rem 0' }}>
              Departmental Redressal &amp; SLA Efficiency
            </h3>
            <div style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)' }}>
              Live SLA compliance accounting for paused clarification periods
            </div>
          </div>

          {loading ? (
            <div style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)' }}>Loading department SLA...</div>
          ) : departmentSla.length === 0 ? (
            <div style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)' }}>No assigned department tickets in this period.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.875rem' }}>
              {departmentSla.map((d) => (
                <div key={d.department} style={{ borderBottom: '1px solid var(--color-border-light)', paddingBottom: '0.625rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8125rem', marginBottom: '4px' }}>
                    <span style={{ fontWeight: 700, color: 'var(--color-primary-navy)' }}>{d.department}</span>
                    <span style={{ fontWeight: 700, color: 'var(--color-success-green)' }}>
                      {d.slaComplianceRate !== null ? `${d.slaComplianceRate}% SLA` : '—'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                    <span>
                      Compliant: {d.slaCompliant} | Breached: {d.slaBreached} | Avg: {d.avgResolutionTimeHours !== null ? `${d.avgResolutionTimeHours}h` : '—'}
                    </span>
                    <span>{d.resolvedTickets} / {d.totalAssigned} resolved</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Priority Level Breakdown */}
        <div
          style={{
            backgroundColor: '#FFFFFF',
            border: '1px solid var(--color-border)',
            borderRadius: '2px',
            padding: '1.5rem',
            boxShadow: 'var(--shadow-subtle)'
          }}
        >
          <div style={{ marginBottom: '1rem' }}>
            <h3 style={{ fontFamily: 'var(--font-serif)', fontSize: '1.125rem', color: 'var(--color-primary-navy)', margin: '0 0 0.25rem 0' }}>
              Priority Level Segmentation
            </h3>
            <div style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)' }}>
              Calculated from active canonical reports
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
            {priorityDistribution.map((p) => (
              <div key={p.level}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8125rem', marginBottom: '4px' }}>
                  <span style={{ fontWeight: 600, color: 'var(--color-primary-navy)' }}>{p.level}</span>
                  <span style={{ fontWeight: 700, color: p.color }}>{p.count} ({p.percentage}%)</span>
                </div>
                <div style={{ height: '7px', backgroundColor: '#EEF2F6', borderRadius: '3px', overflow: 'hidden' }}>
                  <div style={{ width: `${p.percentage}%`, height: '100%', backgroundColor: p.color }} />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

export default AuthorityAnalyticsPage;
