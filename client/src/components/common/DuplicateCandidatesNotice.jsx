import React from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AlertCircle, MapPin, ExternalLink, Info } from 'lucide-react';
import { formatLocalDateTime } from '../../lib/slaPresentation';

export function DuplicateCandidatesNotice({
  loading,
  error,
  enabled,
  candidates,
  hasCoordinates
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language === 'hi' ? 'hi-IN' : 'en-IN';

  if (!hasCoordinates) return null;

  if (loading) {
    return (
      <div
        role="status"
        style={{
          marginTop: '0.75rem',
          padding: '0.75rem 1rem',
          backgroundColor: '#F8FAFC',
          border: '1px solid var(--color-border)',
          borderRadius: '2px',
          fontSize: '0.8125rem',
          color: 'var(--color-text-secondary)'
        }}
      >
        {t('duplicates.checkingTitle')}
      </div>
    );
  }

  if (error) {
    return (
      <div
        role="status"
        style={{
          marginTop: '0.75rem',
          padding: '0.75rem 1rem',
          backgroundColor: '#FFFBEB',
          border: '1px solid #FDE68A',
          borderRadius: '2px',
          fontSize: '0.8125rem',
          color: '#92400E',
          display: 'flex',
          alignItems: 'center',
          gap: '0.5rem'
        }}
      >
        <Info size={16} aria-hidden="true" />
        <span>{t('duplicates.unavailableNotice')}</span>
      </div>
    );
  }

  if (enabled === false) {
    return (
      <div
        role="status"
        style={{
          marginTop: '0.75rem',
          padding: '0.65rem 0.9rem',
          backgroundColor: '#F8FAFC',
          border: '1px solid var(--color-border)',
          borderRadius: '2px',
          fontSize: '0.78rem',
          color: 'var(--color-text-muted)'
        }}
      >
        {t('duplicates.disabledNotice')}
      </div>
    );
  }

  if (!Array.isArray(candidates) || candidates.length === 0) {
    return (
      <div
        role="status"
        style={{
          marginTop: '0.75rem',
          padding: '0.65rem 0.9rem',
          backgroundColor: '#ECFDF5',
          border: '1px solid #A7F3D0',
          borderRadius: '2px',
          fontSize: '0.78rem',
          color: '#065F46'
        }}
      >
        {t('duplicates.noneFound')}
      </div>
    );
  }

  return (
    <section
      aria-label={t('duplicates.foundTitle')}
      style={{
        marginTop: '0.9rem',
        padding: '0.9rem 1rem',
        backgroundColor: '#FFFBEB',
        border: '1px solid #F59E0B',
        borderRadius: '2px'
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '0.5rem',
          fontWeight: 700,
          fontSize: '0.875rem',
          color: '#92400E'
        }}
      >
        <AlertCircle size={17} aria-hidden="true" />
        <span>{t('duplicates.foundTitle')}</span>
      </div>

      <p style={{ fontSize: '0.8125rem', color: '#78350F', margin: '0.35rem 0 0.75rem 0' }}>
        {t('duplicates.foundSubtitle')}
      </p>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
        {candidates.map((c) => (
          <div
            key={c.reportId}
            style={{
              backgroundColor: '#FFFFFF',
              border: '1px solid #FDE68A',
              borderRadius: '2px',
              padding: '0.65rem 0.85rem',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '0.5rem'
            }}
          >
            <div>
              <div style={{ fontSize: '0.8125rem', fontWeight: 700, color: 'var(--color-primary-navy)' }}>
                {c.reportId} {c.ticketNumber ? `(${c.ticketNumber})` : ''} — {c.summary}
              </div>
              <div
                style={{
                  fontSize: '0.75rem',
                  color: 'var(--color-text-secondary)',
                  display: 'flex',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '0.5rem',
                  marginTop: '2px'
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                  <MapPin size={12} aria-hidden="true" />
                  {c.ward} {c.location && c.location !== c.ward ? `• ${c.location}` : ''}
                </span>
                <span>• {c.category}</span>
                <span>• {c.status}</span>
                <span>• {formatLocalDateTime(c.reportedAt, locale)}</span>
                {typeof c.distanceMeters === 'number' && (
                  <span>• {t('duplicates.distanceAway', { distance: c.distanceMeters })}</span>
                )}
              </div>
            </div>

            {c.ticketNumber && (
              <Link
                to={`/track?ticket=${encodeURIComponent(c.ticketNumber)}`}
                style={{
                  fontSize: '0.75rem',
                  fontWeight: 700,
                  color: 'var(--color-primary-navy)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  textDecoration: 'underline'
                }}
              >
                <span>{t('duplicates.viewTicket')}</span>
                <ExternalLink size={12} aria-hidden="true" />
              </Link>
            )}
          </div>
        ))}
      </div>

      <div style={{ fontSize: '0.75rem', color: '#78350F', marginTop: '0.6rem', fontWeight: 600 }}>
        {t('duplicates.continueSubmit')}
      </div>
    </section>
  );
}

export default DuplicateCandidatesNotice;
