/**
 * Presentation-only SLA & Date formatting helpers.
 * Uses backend-provided timestamps and escalation states without
 * independently computing authoritative SLA deadlines.
 */

export function formatLocalDateTime(isoValue, locale = 'en-IN') {
  if (!isoValue) return '—';
  const date = new Date(isoValue);
  if (Number.isNaN(date.getTime())) return '—';
  try {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeStyle: 'short'
    }).format(date);
  } catch {
    return date.toLocaleString();
  }
}

export function formatDurationMs(ms) {
  const absMs = Math.max(0, Math.abs(ms));
  const totalMinutes = Math.floor(absMs / 60000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;

  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

const RESOLVED_STATUSES = new Set(['Resolved', 'Citizen-Confirmed']);
const TERMINAL_INELIGIBLE = new Set(['Rejected by Moderation', 'Duplicate']);

/**
 * Derives display-only SLA state from backend ticket fields.
 * Never shows a countdown while slaPausedAt is active.
 */
export function computeSlaPresentation(ticket, now = new Date()) {
  if (!ticket) {
    return {
      stateKey: 'unknown',
      tone: 'neutral',
      isPaused: false,
      isOverdue: false,
      isResolved: false,
      remainingText: null,
      overdueText: null
    };
  }

  const status = ticket.currentStatus || ticket.status || '';
  if (TERMINAL_INELIGIBLE.has(status)) {
    return {
      stateKey: 'closed',
      tone: 'neutral',
      isPaused: false,
      isOverdue: false,
      isResolved: false,
      remainingText: null,
      overdueText: null
    };
  }

  if (RESOLVED_STATUSES.has(status)) {
    const metSla =
      !ticket.slaBreachedAt &&
      (!ticket.expectedResolutionDate ||
        !ticket.resolvedAt ||
        new Date(ticket.resolvedAt).getTime() <= new Date(ticket.expectedResolutionDate).getTime());

    return {
      stateKey: metSla ? 'met' : 'resolved_after_breach',
      tone: metSla ? 'success' : 'warning',
      isPaused: false,
      isOverdue: false,
      isResolved: true,
      remainingText: null,
      overdueText: null
    };
  }

  if (ticket.slaPausedAt || status === 'Clarification Requested') {
    return {
      stateKey: 'paused',
      tone: 'warning',
      isPaused: true,
      isOverdue: false,
      isResolved: false,
      remainingText: null,
      overdueText: null
    };
  }

  if ((ticket.escalationLevel ?? 0) >= 2 || ticket.adminEscalatedAt) {
    const deadlineMs = ticket.expectedResolutionDate ? new Date(ticket.expectedResolutionDate).getTime() : null;
    const overdueMs = deadlineMs ? Math.max(0, now.getTime() - deadlineMs) : 0;
    return {
      stateKey: 'escalated_l2',
      tone: 'danger',
      isPaused: false,
      isOverdue: true,
      isResolved: false,
      remainingText: null,
      overdueText: deadlineMs ? formatDurationMs(overdueMs) : null
    };
  }

  if (ticket.slaBreachedAt || (ticket.escalationLevel ?? 0) === 1) {
    const deadlineMs = ticket.expectedResolutionDate ? new Date(ticket.expectedResolutionDate).getTime() : null;
    const overdueMs = deadlineMs ? Math.max(0, now.getTime() - deadlineMs) : 0;
    return {
      stateKey: 'breached_l1',
      tone: 'danger',
      isPaused: false,
      isOverdue: true,
      isResolved: false,
      remainingText: null,
      overdueText: deadlineMs ? formatDurationMs(overdueMs) : null
    };
  }

  const deadlineMs = ticket.expectedResolutionDate ? new Date(ticket.expectedResolutionDate).getTime() : null;
  if (deadlineMs) {
    const diffMs = deadlineMs - now.getTime();
    if (diffMs <= 0) {
      return {
        stateKey: 'overdue_pending_sweep',
        tone: 'danger',
        isPaused: false,
        isOverdue: true,
        isResolved: false,
        remainingText: null,
        overdueText: formatDurationMs(Math.abs(diffMs))
      };
    }

    if (ticket.slaWarnedAt || diffMs <= 6 * 3600 * 1000) {
      return {
        stateKey: 'warning_l0',
        tone: 'warning',
        isPaused: false,
        isOverdue: false,
        isResolved: false,
        remainingText: formatDurationMs(diffMs),
        overdueText: null
      };
    }

    return {
      stateKey: 'on_track',
      tone: 'info',
      isPaused: false,
      isOverdue: false,
      isResolved: false,
      remainingText: formatDurationMs(diffMs),
      overdueText: null
    };
  }

  return {
    stateKey: 'on_track',
    tone: 'info',
    isPaused: false,
    isOverdue: false,
    isResolved: false,
    remainingText: null,
    overdueText: null
  };
}
