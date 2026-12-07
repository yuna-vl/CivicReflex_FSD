import React, { useEffect, useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import Button from '../../components/common/Button';
import Badge from '../../components/common/Badge';
import Table from '../../components/common/Table';
import {
  fetchDuplicateDetails,
  fetchMergeHistory,
  mergeDuplicateReports,
  unmergeDuplicateReport
} from '../../lib/phase4Api';
import { formatLocalDateTime } from '../../lib/slaPresentation';
import { Search, GitMerge, RotateCcw, AlertTriangle, CheckCircle2 } from 'lucide-react';

export const AuthorityDuplicatesPage = () => {
  const { t, i18n } = useTranslation();
  const locale = i18n.language === 'hi' ? 'hi-IN' : 'en-IN';

  const [reportIdInput, setReportIdInput] = useState('');
  const [inspectLoading, setInspectLoading] = useState(false);
  const [inspectError, setInspectError] = useState('');
  const [details, setDetails] = useState(null);

  const [selectedCandidateId, setSelectedCandidateId] = useState('');
  const [mergeReason, setMergeReason] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [mergeBusy, setMergeBusy] = useState(false);
  const [actionMsg, setActionMsg] = useState(null);

  const [history, setHistory] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [unmergeReasons, setUnmergeReasons] = useState({});
  const [unmergeBusyId, setUnmergeBusyId] = useState(null);

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const res = await fetchMergeHistory({ page: 1, limit: 25 });
      setHistory(Array.isArray(res?.data) ? res.data : []);
    } catch {
      setHistory([]);
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  const handleInspect = async (e) => {
    e.preventDefault();
    const id = reportIdInput.trim();
    if (!id) return;
    setInspectLoading(true);
    setInspectError('');
    setActionMsg(null);
    setSelectedCandidateId('');
    setConfirmOpen(false);
    try {
      const res = await fetchDuplicateDetails(id);
      setDetails(res);
    } catch (err) {
      setDetails(null);
      setInspectError(err?.message || 'Unable to inspect report');
    } finally {
      setInspectLoading(false);
    }
  };

  const handleConfirmMerge = async () => {
    if (!details?.report?.reportId || !selectedCandidateId || !mergeReason.trim()) return;
    setMergeBusy(true);
    setActionMsg(null);
    try {
      const merged = await mergeDuplicateReports({
        canonicalReportId: selectedCandidateId,
        duplicateReportId: details.report.reportId,
        reason: mergeReason.trim()
      });
      setConfirmOpen(false);
      setMergeReason('');
      setActionMsg({ type: 'success', text: `Merged successfully (${merged.mergeId}).` });
      const refreshed = await fetchDuplicateDetails(details.report.reportId);
      setDetails(refreshed);
      await loadHistory();
    } catch (err) {
      setActionMsg({ type: 'error', text: err?.message || 'Merge failed' });
    } finally {
      setMergeBusy(false);
    }
  };

  const handleUnmerge = async (mergeId) => {
    const reason = (unmergeReasons[mergeId] || '').trim();
    if (!reason) {
      setActionMsg({ type: 'error', text: t('duplicates.authority.unmergeReasonPlaceholder') });
      return;
    }
    setUnmergeBusyId(mergeId);
    setActionMsg(null);
    try {
      await unmergeDuplicateReport({ mergeId, reason });
      setActionMsg({ type: 'success', text: `Merge ${mergeId} reversed.` });
      await loadHistory();
      if (details?.report?.reportId) {
        const refreshed = await fetchDuplicateDetails(details.report.reportId);
        setDetails(refreshed);
      }
    } catch (err) {
      setActionMsg({ type: 'error', text: err?.message || 'Unmerge failed' });
    } finally {
      setUnmergeBusyId(null);
    }
  };

  const selectedCandidate = details?.detection?.candidates?.find(
    (c) => c.reportId === selectedCandidateId
  );

  const historyColumns = [
    { key: 'mergeId', label: 'Merge ID' },
    { key: 'canonicalReportId', label: 'Canonical Report' },
    { key: 'duplicateReportId', label: 'Duplicate Report' },
    {
      key: 'status',
      label: 'State',
      render: (row) =>
        row.status === 'active' ? (
          <Badge variant="gold">{t('duplicates.authority.activeBadge')}</Badge>
        ) : (
          <Badge variant="navy">{t('duplicates.authority.reversedBadge')}</Badge>
        )
    },
    { key: 'reason', label: 'Reason' },
    {
      key: 'mergedAt',
      label: 'Merged At',
      render: (row) => formatLocalDateTime(row.mergedAt, locale)
    },
    {
      key: 'actions',
      label: 'Action',
      render: (row) => {
        if (row.status !== 'active') {
          return (
            <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
              {row.reverseReason || t('duplicates.authority.reversedBadge')}
            </span>
          );
        }
        return (
          <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', flexWrap: 'wrap' }}>
            <input
              type="text"
              className="form-control"
              style={{ width: '170px', padding: '0.25rem 0.45rem', fontSize: '0.75rem' }}
              placeholder={t('duplicates.authority.unmergeReasonPlaceholder')}
              aria-label={t('duplicates.authority.unmergeReasonPlaceholder')}
              value={unmergeReasons[row.mergeId] || ''}
              onChange={(e) =>
                setUnmergeReasons((prev) => ({ ...prev, [row.mergeId]: e.target.value }))
              }
            />
            <Button
              size="sm"
              variant="secondary"
              icon={RotateCcw}
              disabled={unmergeBusyId === row.mergeId}
              onClick={() => handleUnmerge(row.mergeId)}
            >
              {t('duplicates.authority.unmergeBtn')}
            </Button>
          </div>
        );
      }
    }
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      <div>
        <h2 style={{ fontFamily: 'var(--font-serif)', fontSize: '1.5rem', color: 'var(--color-primary-navy)', margin: 0 }}>
          {t('duplicates.authority.pageTitle')}
        </h2>
        <p style={{ fontSize: '0.875rem', color: 'var(--color-text-secondary)', margin: '0.25rem 0 0 0' }}>
          {t('duplicates.authority.pageSubtitle')}
        </p>
      </div>

      {actionMsg && (
        <div
          role={actionMsg.type === 'error' ? 'alert' : 'status'}
          style={{
            padding: '0.75rem 1rem',
            backgroundColor: actionMsg.type === 'error' ? '#FEF2F2' : '#ECFDF5',
            border: `1px solid ${actionMsg.type === 'error' ? '#FECACA' : '#A7F3D0'}`,
            color: actionMsg.type === 'error' ? '#991B1B' : '#065F46',
            fontSize: '0.875rem',
            fontWeight: 600,
            borderRadius: '2px',
            display: 'flex',
            alignItems: 'center',
            gap: '0.45rem'
          }}
        >
          {actionMsg.type === 'error' ? <AlertTriangle size={16} /> : <CheckCircle2 size={16} />}
          <span>{actionMsg.text}</span>
        </div>
      )}

      {/* Inspect Report Form */}
      <form
        onSubmit={handleInspect}
        style={{
          backgroundColor: '#FFFFFF',
          border: '1px solid var(--color-border)',
          borderRadius: '2px',
          padding: '1rem 1.25rem',
          display: 'flex',
          gap: '0.75rem',
          flexWrap: 'wrap',
          alignItems: 'center'
        }}
      >
        <input
          type="text"
          className="form-control"
          style={{ flex: '1 1 260px' }}
          placeholder={t('duplicates.authority.inspectPlaceholder')}
          aria-label={t('duplicates.authority.inspectPlaceholder')}
          value={reportIdInput}
          onChange={(e) => setReportIdInput(e.target.value)}
        />
        <Button type="submit" variant="primary" icon={Search} disabled={inspectLoading}>
          {inspectLoading ? '...' : t('duplicates.authority.inspectBtn')}
        </Button>
      </form>

      {inspectError && (
        <div role="alert" style={{ padding: '0.75rem 1rem', backgroundColor: '#FEF2F2', border: '1px solid #FECACA', color: '#991B1B', fontSize: '0.875rem' }}>
          {inspectError}
        </div>
      )}

      {/* Side-by-side comparison & merge workflow */}
      {details && (
        <div style={{ backgroundColor: '#FFFFFF', border: '1px solid var(--color-border)', borderRadius: '2px', padding: '1.25rem' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '1rem', marginBottom: '1rem' }}>
            <div style={{ padding: '0.9rem', backgroundColor: '#F8FAFC', border: '1px solid var(--color-border)', borderRadius: '2px' }}>
              <div style={{ fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--color-text-muted)' }}>
                {t('duplicates.authority.duplicateCard')}
              </div>
              <div style={{ fontWeight: 700, color: 'var(--color-primary-navy)', marginTop: '0.25rem' }}>
                {details.report.reportId} ({details.report.ticketNumber || 'No Ticket'})
              </div>
              <div style={{ fontSize: '0.8125rem', color: 'var(--color-text-secondary)', marginTop: '0.25rem' }}>
                {details.report.category} • {details.report.ward} • {details.report.status}
              </div>
              {details.report.canonicalReportId && (
                <div style={{ fontSize: '0.78rem', color: '#92400E', fontWeight: 600, marginTop: '0.35rem' }}>
                  Canonical: {details.report.canonicalReportId}
                </div>
              )}
            </div>

            <div style={{ padding: '0.9rem', backgroundColor: '#F8FAFC', border: '1px solid var(--color-border)', borderRadius: '2px' }}>
              <div style={{ fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--color-text-muted)' }}>
                {t('duplicates.authority.canonicalCard')}
              </div>
              {selectedCandidate ? (
                <>
                  <div style={{ fontWeight: 700, color: 'var(--color-primary-navy)', marginTop: '0.25rem' }}>
                    {selectedCandidate.reportId} ({selectedCandidate.ticketNumber || 'No Ticket'})
                  </div>
                  <div style={{ fontSize: '0.8125rem', color: 'var(--color-text-secondary)', marginTop: '0.25rem' }}>
                    {selectedCandidate.summary} • {selectedCandidate.ward} • {selectedCandidate.status}
                  </div>
                </>
              ) : (
                <div style={{ fontSize: '0.8125rem', color: 'var(--color-text-muted)', marginTop: '0.25rem' }}>
                  Select a candidate below to compare and merge.
                </div>
              )}
            </div>
          </div>

          {details.detection?.candidates?.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginBottom: '1rem' }}>
              {details.detection.candidates.map((cand) => (
                <label
                  key={cand.reportId}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.65rem',
                    padding: '0.6rem 0.85rem',
                    border: `1px solid ${selectedCandidateId === cand.reportId ? 'var(--color-primary-navy)' : 'var(--color-border)'}`,
                    backgroundColor: selectedCandidateId === cand.reportId ? '#EFF6FF' : '#FFFFFF',
                    borderRadius: '2px',
                    cursor: 'pointer',
                    fontSize: '0.84rem'
                  }}
                >
                  <input
                    type="radio"
                    name="canonicalCandidate"
                    checked={selectedCandidateId === cand.reportId}
                    onChange={() => setSelectedCandidateId(cand.reportId)}
                  />
                  <span>
                    <strong>{cand.reportId}</strong> ({cand.ticketNumber || '—'}) — {cand.summary} • {cand.ward} • {cand.status} • {cand.distanceMeters} m
                  </span>
                </label>
              ))}
            </div>
          ) : (
            <div style={{ fontSize: '0.84rem', color: 'var(--color-text-secondary)', marginBottom: '1rem' }}>
              {details.detection?.enabled === false ? t('duplicates.disabledNotice') : t('duplicates.noneFound')}
            </div>
          )}

          {selectedCandidate && !details.report.canonicalReportId && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
              <label htmlFor="merge-reason-input" style={{ fontSize: '0.8125rem', fontWeight: 700, color: 'var(--color-primary-navy)' }}>
                {t('duplicates.authority.mergeReasonLabel')}
              </label>
              <input
                id="merge-reason-input"
                type="text"
                className="form-control"
                placeholder={t('duplicates.authority.mergeReasonPlaceholder')}
                value={mergeReason}
                onChange={(e) => setMergeReason(e.target.value)}
              />
              {!confirmOpen ? (
                <div>
                  <Button
                    type="button"
                    variant="primary"
                    icon={GitMerge}
                    disabled={!mergeReason.trim()}
                    onClick={() => setConfirmOpen(true)}
                  >
                    {t('duplicates.authority.mergeBtn')}
                  </Button>
                </div>
              ) : (
                <div style={{ padding: '0.85rem', backgroundColor: '#FFFBEB', border: '1px solid #F59E0B', borderRadius: '2px' }}>
                  <strong style={{ display: 'block', color: '#92400E', marginBottom: '0.25rem' }}>
                    {t('duplicates.authority.confirmTitle')}
                  </strong>
                  <p style={{ fontSize: '0.8125rem', color: '#78350F', margin: '0 0 0.65rem 0' }}>
                    {t('duplicates.authority.confirmText', {
                      dup: details.report.reportId,
                      canon: selectedCandidate.reportId
                    })}
                  </p>
                  <div style={{ display: 'flex', gap: '0.5rem' }}>
                    <Button type="button" variant="primary" size="sm" disabled={mergeBusy} onClick={handleConfirmMerge}>
                      {mergeBusy ? '...' : t('duplicates.authority.confirmBtn')}
                    </Button>
                    <Button type="button" variant="secondary" size="sm" onClick={() => setConfirmOpen(false)}>
                      {t('duplicates.authority.cancelBtn')}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Merge History Table */}
      <div style={{ backgroundColor: '#FFFFFF', border: '1px solid var(--color-border)', borderRadius: '2px', padding: '1.25rem' }}>
        <h3 style={{ fontFamily: 'var(--font-serif)', fontSize: '1.1rem', color: 'var(--color-primary-navy)', margin: '0 0 0.85rem 0' }}>
          {t('duplicates.authority.historyTitle')}
        </h3>
        {historyLoading ? (
          <div style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)' }}>Loading...</div>
        ) : (
          <Table
            columns={historyColumns}
            data={history}
            emptyMessage={t('duplicates.authority.noHistory')}
            caption={t('duplicates.authority.historyTitle')}
          />
        )}
      </div>
    </div>
  );
};

export default AuthorityDuplicatesPage;
