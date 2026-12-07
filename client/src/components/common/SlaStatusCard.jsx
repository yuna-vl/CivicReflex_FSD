import React from 'react';
import { useTranslation } from 'react-i18next';
import { Clock, PauseCircle, CheckCircle2, AlertTriangle, RotateCcw } from 'lucide-react';
import { computeSlaPresentation, formatLocalDateTime } from '../../lib/slaPresentation';

const TONE_STYLES = {
  info: { bg: '#EFF6FF', border: '#BFDBFE', text: '#1E40AF' },
  warning: { bg: '#FFFBEB', border: '#FDE68A', text: '#92400E' },
  danger: { bg: '#FEF2F2', border: '#FECACA', text: '#991B1B' },
  success: { bg: '#ECFDF5', border: '#A7F3D0', text: '#065F46' },
  neutral: { bg: '#F8FAFC', border: '#E2E8F0', text: '#475569' }
};

export function SlaStatusCard({ ticket }) {
  const { t, i18n } = useTranslation();
  if (!ticket) return null;

  const locale = i18n.language === 'hi' ? 'hi-IN' : 'en-IN';
  const sla = computeSlaPresentation(ticket);
  const style = TONE_STYLES[sla.tone] || TONE_STYLES.neutral;

  return (
    <section
      aria-label={t('sla.sectionTitle')}
      style={{
        marginTop: '1rem',
        marginBottom: '1rem',
        padding: '0.9rem 1rem',
        backgroundColor: style.bg,
        border: `1px solid ${style.border}`,
        borderRadius: '2px'
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '0.5rem',
          marginBottom: '0.6rem'
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.45rem',
            fontSize: '0.8125rem',
            fontWeight: 700,
            color: 'var(--color-primary-navy)',
            textTransform: 'uppercase',
            letterSpacing: '0.03em'
          }}
        >
          {sla.isPaused ? (
            <PauseCircle size={16} aria-hidden="true" color={style.text} />
          ) : sla.isResolved ? (
            <CheckCircle2 size={16} aria-hidden="true" color={style.text} />
          ) : sla.isOverdue ? (
            <AlertTriangle size={16} aria-hidden="true" color={style.text} />
          ) : (
            <Clock size={16} aria-hidden="true" color={style.text} />
          )}
          <span>{t('sla.sectionTitle')}</span>
        </div>

        <span
          style={{
            fontSize: '0.75rem',
            fontWeight: 700,
            padding: '2px 8px',
            borderRadius: '2px',
            backgroundColor: '#FFFFFF',
            border: `1px solid ${style.border}`,
            color: style.text
          }}
        >
          {t(`sla.states.${sla.stateKey}`)}
        </span>
      </div>

      {sla.isPaused ? (
        <div
          role="status"
          style={{
            fontSize: '0.84rem',
            fontWeight: 600,
            color: style.text,
            marginBottom: '0.45rem'
          }}
        >
          {t('sla.pausedNotice')}
        </div>
      ) : null}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
          gap: '0.75rem',
          fontSize: '0.8125rem'
        }}
      >
        <div>
          <div style={{ color: 'var(--color-text-muted)', fontSize: '0.72rem', fontWeight: 600 }}>
            {t('sla.deadlineLabel')}
          </div>
          <div style={{ fontWeight: 700, color: 'var(--color-primary-navy)', marginTop: '2px' }}>
            {formatLocalDateTime(ticket.expectedResolutionDate, locale)}
          </div>
        </div>

        {!sla.isPaused && sla.remainingText && (
          <div>
            <div style={{ color: 'var(--color-text-muted)', fontSize: '0.72rem', fontWeight: 600 }}>
              {t('sla.remainingLabel')}
            </div>
            <div style={{ fontWeight: 700, color: style.text, marginTop: '2px' }}>
              {sla.remainingText}
            </div>
          </div>
        )}

        {!sla.isPaused && sla.overdueText && (
          <div>
            <div style={{ color: 'var(--color-text-muted)', fontSize: '0.72rem', fontWeight: 600 }}>
              {t('sla.overdueLabel')}
            </div>
            <div style={{ fontWeight: 700, color: style.text, marginTop: '2px' }}>
              {sla.overdueText}
            </div>
          </div>
        )}

        {ticket.resolvedAt && (
          <div>
            <div style={{ color: 'var(--color-text-muted)', fontSize: '0.72rem', fontWeight: 600 }}>
              {t('sla.resolvedAtLabel')}
            </div>
            <div style={{ fontWeight: 700, color: 'var(--color-success-green)', marginTop: '2px' }}>
              {formatLocalDateTime(ticket.resolvedAt, locale)}
            </div>
          </div>
        )}

        {(Number(ticket.reopenCount) || 0) > 0 && (
          <div>
            <div style={{ color: 'var(--color-text-muted)', fontSize: '0.72rem', fontWeight: 600 }}>
              {t('sla.reopenCountLabel')}
            </div>
            <div
              style={{
                fontWeight: 700,
                color: 'var(--color-primary-navy)',
                marginTop: '2px',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px'
              }}
            >
              <RotateCcw size={13} aria-hidden="true" />
              <span>{ticket.reopenCount}</span>
            </div>
          </div>
        )}
      </div>

      {Array.isArray(ticket.slaHistory) && ticket.slaHistory.length > 0 && (
        <div
          style={{
            marginTop: '0.65rem',
            paddingTop: '0.55rem',
            borderTop: `1px solid ${style.border}`,
            fontSize: '0.75rem',
            color: 'var(--color-text-secondary)'
          }}
        >
          <strong>{t('sla.historyLabel')}: </strong>
          {ticket.slaHistory.map((h, idx) => (
            <span key={idx} style={{ marginRight: '0.75rem' }}>
              #{h.cycle || idx + 1} ({formatLocalDateTime(h.deadlineAt, locale)})
            </span>
          ))}
        </div>
      )}
    </section>
  );
}

export default SlaStatusCard;
