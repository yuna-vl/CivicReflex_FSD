import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeSlaPresentation,
  formatLocalDateTime,
  formatDurationMs
} from '../src/lib/slaPresentation.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientRoot = path.resolve(__dirname, '..');

function collectKeys(obj, prefix = '') {
  const keys = [];
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      keys.push(...collectKeys(v, full));
    } else {
      keys.push(full);
    }
  }
  return keys;
}

describe('Phase 4 Frontend Integration & Presentation Suite', () => {
  it('1. Citizen SLA display: computes on_track, warning_l0, breached_l1, escalated_l2, and met states', () => {
    const now = new Date('2026-12-05T12:00:00.000Z');

    const onTrack = computeSlaPresentation(
      {
        currentStatus: 'In Progress',
        expectedResolutionDate: '2026-12-06T12:00:00.000Z'
      },
      now
    );
    assert.equal(onTrack.stateKey, 'on_track');
    assert.equal(onTrack.isPaused, false);
    assert.equal(onTrack.remainingText, '1d 0h');

    const warningL0 = computeSlaPresentation(
      {
        currentStatus: 'In Progress',
        slaWarnedAt: '2026-12-05T10:00:00.000Z',
        expectedResolutionDate: '2026-12-05T15:00:00.000Z'
      },
      now
    );
    assert.equal(warningL0.stateKey, 'warning_l0');

    const breachedL1 = computeSlaPresentation(
      {
        currentStatus: 'Escalated',
        escalationLevel: 1,
        slaBreachedAt: '2026-12-05T10:00:00.000Z',
        expectedResolutionDate: '2026-12-05T10:00:00.000Z'
      },
      now
    );
    assert.equal(breachedL1.stateKey, 'breached_l1');
    assert.equal(breachedL1.isOverdue, true);
    assert.equal(breachedL1.overdueText, '2h 0m');

    const escalatedL2 = computeSlaPresentation(
      {
        currentStatus: 'Escalated',
        escalationLevel: 2,
        adminEscalatedAt: '2026-12-05T11:00:00.000Z',
        expectedResolutionDate: '2026-12-02T12:00:00.000Z'
      },
      now
    );
    assert.equal(escalatedL2.stateKey, 'escalated_l2');

    const met = computeSlaPresentation(
      {
        currentStatus: 'Resolved',
        expectedResolutionDate: '2026-12-06T12:00:00.000Z',
        resolvedAt: '2026-12-05T11:00:00.000Z'
      },
      now
    );
    assert.equal(met.stateKey, 'met');
    assert.equal(met.isResolved, true);
  });

  it('2. Paused SLA presentation hides countdown and overdue timers', () => {
    const now = new Date('2026-12-05T12:00:00.000Z');
    const paused = computeSlaPresentation(
      {
        currentStatus: 'Clarification Requested',
        slaPausedAt: '2026-12-05T09:00:00.000Z',
        expectedResolutionDate: '2026-12-05T10:00:00.000Z'
      },
      now
    );
    assert.equal(paused.stateKey, 'paused');
    assert.equal(paused.isPaused, true);
    assert.equal(paused.remainingText, null);
    assert.equal(paused.overdueText, null);
  });

  it('3. Formats local timestamps and durations safely', () => {
    assert.equal(formatLocalDateTime(null), '—');
    assert.equal(formatLocalDateTime('invalid-date'), '—');
    const formatted = formatLocalDateTime('2026-12-05T12:00:00.000Z', 'en-IN');
    assert.ok(formatted.includes('2026'));
    assert.equal(formatDurationMs(90 * 60 * 1000), '1h 30m');
  });

  it('4. EN and HI locale files have full key parity for Phase 4 namespaces', () => {
    const en = JSON.parse(fs.readFileSync(path.join(clientRoot, 'src/locales/en.json'), 'utf8'));
    const hi = JSON.parse(fs.readFileSync(path.join(clientRoot, 'src/locales/hi.json'), 'utf8'));

    const namespaces = ['sla', 'duplicates', 'notifications', 'preferences', 'monitoring'];
    for (const ns of namespaces) {
      assert.ok(en[ns], `Missing en.${ns}`);
      assert.ok(hi[ns], `Missing hi.${ns}`);
      const enKeys = collectKeys(en[ns], ns).sort();
      const hiKeys = collectKeys(hi[ns], ns).sort();
      assert.deepEqual(hiKeys, enKeys, `Key mismatch in ${ns}`);
    }
  });

  it('5. Authority duplicate merge route is RBAC-protected and citizen submission never auto-merges', () => {
    const appSrc = fs.readFileSync(path.join(clientRoot, 'src/App.jsx'), 'utf8');
    assert.ok(appSrc.includes('allowedRoles={[\'authority\']}'));
    assert.ok(appSrc.includes('path="duplicates"'));

    const noticeSrc = fs.readFileSync(
      path.join(clientRoot, 'src/components/common/DuplicateCandidatesNotice.jsx'),
      'utf8'
    );
    assert.ok(!noticeSrc.includes('/duplicates/merge'));
    assert.ok(!noticeSrc.includes('coordinates'));
  });
});
