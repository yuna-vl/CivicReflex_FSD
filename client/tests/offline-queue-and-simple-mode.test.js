import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  queueReport,
  getQueuedReports,
  getQueuedCount,
  getAttentionQueuedReports,
  updateQueuedReport,
  removeQueuedReport,
  flushQueue,
  computeBackoffMs
} from '../src/utils/offlineQueue.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientRoot = path.resolve(__dirname, '..');

function createMockStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear()
  };
}

describe('Area A — Offline Report Queue Data Integrity', () => {
  beforeEach(() => {
    globalThis.localStorage = createMockStorage();
    Object.defineProperty(globalThis, 'navigator', {
      value: { onLine: true },
      configurable: true,
      writable: true
    });
  });

  const samplePayload = {
    title: 'Broken water pipe',
    category: 'drainage',
    description: 'Water leaking onto main street',
    landmark: 'Near Metro Gate 2',
    latitude: 12.9716,
    longitude: 77.5946,
    photoUrl: 'data:image/jpeg;base64,/9j/4AAQ',
    media: [{ type: 'image', url: 'data:image/jpeg;base64,/9j/4AAQ', name: 'pipe.jpg' }],
    idempotencyKey: 'cr-test-key-1'
  };

  it('1. Successful submission with confirmed report identity removes item from queue', async () => {
    queueReport(samplePayload);
    assert.equal(getQueuedCount(), 1);

    const res = await flushQueue(async (payload) => {
      assert.equal(payload.idempotencyKey, 'cr-test-key-1');
      assert.equal(payload.media.length, 1);
      assert.equal(payload.latitude, 12.9716);
      return { report: { reportId: 'REP-2026-5001' }, ticket: { ticketNumber: 'CR-2026-5001' } };
    });

    assert.equal(res.sent, 1);
    assert.equal(res.remaining, 0);
    assert.equal(getQueuedCount(), 0);
  });

  it('2. Preserves queued report if backend response lacks confirmed report identity', async () => {
    queueReport(samplePayload);
    const res = await flushQueue(async () => ({ ok: true }));
    assert.equal(res.sent, 0);
    assert.equal(res.remaining, 1);
    assert.equal(getQueuedCount(), 1);
    assert.equal(getQueuedReports()[0].attempts, 1);
  });

  it('3. Preserves queued report after network failure with exponential backoff', async () => {
    queueReport(samplePayload);
    const res = await flushQueue(async () => {
      const err = new Error('Network error');
      err.status = 0;
      throw err;
    }, { nowFn: () => 10000, randomFn: () => 0 });

    assert.equal(res.sent, 0);
    assert.equal(res.remaining, 1);
    const item = getQueuedReports()[0];
    assert.equal(item.status, 'pending');
    assert.equal(item.attempts, 1);
    assert.equal(item.nextRetryAt, 12000);
  });

  it('4. Preserves queued report as needs_attention on HTTP 400 without deleting it', async () => {
    queueReport(samplePayload);
    const res = await flushQueue(async () => {
      const err = new Error('Description too short');
      err.status = 400;
      throw err;
    });

    assert.equal(res.sent, 0);
    assert.equal(res.remaining, 1);
    assert.equal(res.invalidCount, 1);
    const attention = getAttentionQueuedReports();
    assert.equal(attention.length, 1);
    assert.equal(attention[0].lastStatus, 400);
    assert.equal(attention[0].payload.photoUrl, samplePayload.photoUrl);

    // User fixes & updates queued report -> resets to pending with same idempotencyKey
    const updated = updateQueuedReport(attention[0].queueId, {
      ...attention[0].payload,
      description: 'Updated valid description of leaking pipe'
    });
    assert.equal(updated.status, 'pending');
    assert.equal(updated.idempotencyKey, 'cr-test-key-1');
  });

  it('5. Preserves queued report and pauses sync on HTTP 401 (expired auth)', async () => {
    queueReport(samplePayload);
    queueReport({ ...samplePayload, idempotencyKey: 'cr-test-key-2', title: 'Second report' });

    let calls = 0;
    const res = await flushQueue(async () => {
      calls += 1;
      const err = new Error('Session expired');
      err.status = 401;
      throw err;
    });

    assert.equal(calls, 1); // stopped after 401
    assert.equal(res.authRequired, true);
    assert.equal(res.remaining, 2);
    assert.equal(getQueuedCount(), 2);
  });

  it('6. Preserves queued report on HTTP 500 and HTTP 408 timeout', async () => {
    queueReport(samplePayload);
    const res500 = await flushQueue(async () => {
      const err = new Error('Internal Server Error');
      err.status = 500;
      throw err;
    }, { force: true });
    assert.equal(res500.remaining, 1);

    const resTimeout = await flushQueue(async () => {
      const err = new Error('Request timed out');
      err.status = 408;
      throw err;
    }, { force: true });
    assert.equal(resTimeout.remaining, 1);
    assert.equal(getQueuedReports()[0].attempts, 2);
  });

  it('7. Preserves queued report when browser goes offline during submission', async () => {
    queueReport(samplePayload);
    let online = true;
    const res = await flushQueue(
      async () => {
        online = false;
        globalThis.navigator.onLine = false;
        throw new Error('Failed to fetch');
      },
      { checkOnline: () => online }
    );

    assert.equal(res.pausedOffline, true);
    assert.equal(res.remaining, 1);
    assert.equal(getQueuedReports()[0].status, 'pending');
  });

  it('8. Prevents concurrent synchronization (single-flight lock)', async () => {
    queueReport(samplePayload);
    let submitCount = 0;

    const slowSubmit = async () => {
      submitCount += 1;
      await new Promise((r) => setTimeout(r, 30));
      return { report: { reportId: 'REP-CONC-1' } };
    };

    const [r1, r2] = await Promise.all([flushQueue(slowSubmit), flushQueue(slowSubmit)]);
    assert.equal(submitCount, 1);
    assert.equal(r1.sent, 1);
    assert.equal(r2.sent, 1);
    assert.equal(getQueuedCount(), 0);
  });

  it('9. Bounded exponential backoff with jitter & retry scheduling', () => {
    assert.equal(computeBackoffMs(1, 2000, 60000, () => 0), 2000);
    assert.equal(computeBackoffMs(2, 2000, 60000, () => 0), 4000);
    assert.equal(computeBackoffMs(10, 2000, 60000, () => 1), 60000);
  });

  it('10. Partial sync recovery & idempotency across simulated page refresh', async () => {
    queueReport({ ...samplePayload, idempotencyKey: 'cr-part-1', title: 'First' });
    // Duplicate queueReport with same idempotencyKey is ignored
    queueReport({ ...samplePayload, idempotencyKey: 'cr-part-1', title: 'First' });
    queueReport({ ...samplePayload, idempotencyKey: 'cr-part-2', title: 'Second' });
    assert.equal(getQueuedCount(), 2);

    let count = 0;
    const partialRes = await flushQueue(async (payload) => {
      count += 1;
      if (count === 1) return { report: { reportId: 'REP-PART-1' } };
      const err = new Error('503');
      err.status = 503;
      throw err;
    });

    assert.equal(partialRes.sent, 1);
    assert.equal(partialRes.remaining, 1);
    // Simulate reload: read directly from localStorage
    const afterReload = getQueuedReports();
    assert.equal(afterReload.length, 1);
    assert.equal(afterReload[0].idempotencyKey, 'cr-part-2');

    // Manual removal works cleanly
    assert.equal(removeQueuedReport(afterReload[0].queueId), true);
    assert.equal(getQueuedCount(), 0);
  });

  it('11. ReportIssuePage awaits submitReport and Layout mounts OfflineBanner', () => {
    const reportPage = fs.readFileSync(
      path.join(clientRoot, 'src/pages/Reports/ReportIssuePage.jsx'),
      'utf8'
    );
    assert.match(reportPage, /flushQueue\(async \(item\) => submitReport\(item\)\)/);

    const layout = fs.readFileSync(
      path.join(clientRoot, 'src/components/layout/Layout.jsx'),
      'utf8'
    );
    assert.match(layout, /<OfflineBanner\s*\/>/);
  });
});

describe('Area B — Functional Simple Mode', () => {
  it('1. AccessibilityContext exposes simpleMode, setSimpleMode, toggleSimpleMode and persists in localStorage', () => {
    const ctxSrc = fs.readFileSync(
      path.join(clientRoot, 'src/context/AccessibilityContext.jsx'),
      'utf8'
    );
    assert.match(ctxSrc, /localStorage\.getItem\('civicreflex_simple_mode'\)/);
    assert.match(ctxSrc, /localStorage\.setItem\('civicreflex_simple_mode'/);
    assert.match(ctxSrc, /document\.documentElement\.classList\.toggle\('simple-mode',\s*simpleMode\)/);
    assert.match(ctxSrc, /simpleMode,\s*setSimpleMode,\s*toggleSimpleMode/);
  });

  it('2. TopUtilityBar and Layout provide accessible Simple Mode controls, navigation links, and Return to Normal View', () => {
    const topBarSrc = fs.readFileSync(
      path.join(clientRoot, 'src/components/layout/TopUtilityBar.jsx'),
      'utf8'
    );
    assert.match(topBarSrc, /aria-pressed=\{Boolean\(simpleMode\)\}/);
    assert.match(topBarSrc, /onClick=\{toggleSimpleMode\}/);

    const layoutSrc = fs.readFileSync(
      path.join(clientRoot, 'src/components/layout/Layout.jsx'),
      'utf8'
    );
    assert.match(layoutSrc, /Return to Normal View/);
    assert.match(layoutSrc, /to="\/report"/);
    assert.match(layoutSrc, /to="\/track"/);
    assert.match(layoutSrc, /to="\/dashboard"/);
    assert.match(layoutSrc, /to="\/notifications"/);
    assert.match(layoutSrc, /!simpleMode && <AnnouncementTicker \/>/);
  });

  it('3. global.css implements typography, hierarchy, 44px touch targets, focus-visible, and reduced motion for Simple Mode', () => {
    const cssSrc = fs.readFileSync(path.join(clientRoot, 'src/styles/global.css'), 'utf8');
    assert.match(cssSrc, /html\.simple-mode\s*\{\s*font-size:\s*18px;/);
    assert.match(cssSrc, /\.simple-mode\s+\.btn/);
    assert.match(cssSrc, /min-height:\s*44px/);
    assert.match(cssSrc, /prefers-reduced-motion:\s*reduce/);
    assert.match(cssSrc, /\.simple-mode\s+:focus-visible/);
  });
});
