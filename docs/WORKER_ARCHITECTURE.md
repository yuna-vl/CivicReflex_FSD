# CivicReflex — Worker Architecture & Background Orchestration

## 1. End-to-End Architecture Flow
`Business Event` → `MongoDB ACID Transaction (Business Mutation + AuditLog + NotificationOutbox)` → `Producer / Outbox & Recovery Sweepers` → `BullMQ Queue (Redis)` → `Standalone Worker Process (server/worker.js)` → `Domain Service` → `MongoDB Update + AuditLog`

- **Durable in MongoDB**: `NotificationOutbox`, `SlaSweepLog`, `DistributedLock`, `WorkerHeartbeat`, `Report` (`duplicateCheckedAt`, `duplicateCandidateIds`), `Ticket`, `AuditLog`.
- **Transient in Redis (recoverable from MongoDB)**: BullMQ `duplicate-detection`, `sla`, `notifications`, `dead-letter` jobs.

## 2. Production Producer-to-Worker Mapping

| Queue | Production Producer | Worker | Purpose |
|---|---|---|---|
| `sla` | `registerSlaScheduler()` (`upsertJobScheduler`, `sla-sweep`) | [slaWorker.js](file:///Users/syashasvi/Antigravity_proj/CivicReflex_FSD/server/src/workers/slaWorker.js) | Runs `runSlaSweep()` under MongoDB `DistributedLock` (`sla-periodic-sweep`, 5m TTL, 60s renewal) |
| `duplicate-detection` | `enqueueDuplicateCheck(reportId)` in [reports.service.js](file:///Users/syashasvi/Antigravity_proj/CivicReflex_FSD/server/src/modules/reports/reports.service.js) & `recoverPendingDuplicateChecks()` in [duplicates.service.js](file:///Users/syashasvi/Antigravity_proj/CivicReflex_FSD/server/src/modules/duplicates/duplicates.service.js) | [duplicateDetectionWorker.js](file:///Users/syashasvi/Antigravity_proj/CivicReflex_FSD/server/src/workers/duplicateDetectionWorker.js) | Runs `$geoNear` candidate discovery only (never auto-merges) |
| `notifications` | `enqueueNotification(payload)` in `notifications.service.js` / `outbox-sweep` | [notificationsWorker.js](file:///Users/syashasvi/Antigravity_proj/CivicReflex_FSD/server/src/workers/notificationsWorker.js) | Processes `outbox-sweep` and email delivery jobs (`Notification.emailDelivery`) |
| `dead-letter` | `deadLetter.routeToDlq(job, err)` | Manual Admin Replay (`POST /api/admin/queues/dlq/:jobId/replay`) | Stores exhausted jobs with redacted payloads; validated & audited on replay |

## 3. Workflow Design Decisions
- **Classification (Synchronous)**: Report category, severity, and ward assignment (`wardUid`, `wardAssignmentStatus`) are computed synchronously during `createReport` in `reports.service.js`. No ML/AI auto-reclassification exists, and `createReport` directly enqueues `duplicate-detection` when enabled. The unused `classification` queue, `classificationWorker.js`, and `enqueueClassification()` producer were removed.
- **SLA Scheduling (Authoritative Periodic Sweep)**: `registerSlaScheduler()` (`sla-sweep`) already evaluates assignment timeouts, L0 (80% warning), L1 (breach), and L2 (admin escalation) idempotently across all active tickets, handling pauses, reopens, and severity updates without stale per-ticket timers. The unused `enqueueSlaCheck()` delayed producer was removed.

## 4. Duplicate-Detection Recovery & Redis Outage Behaviour
- **Durable Pending State**: Eligible geo-located reports are persisted in MongoDB with `duplicateCheckedAt: null` inside the `createReport` transaction. `createReport` calls `enqueueDuplicateCheck(reportId)` inside a non-blocking `try/catch` so a Redis outage never fails citizen report submission.
- **Recovery Sweeper**: `server/worker.js` runs `recoverPendingDuplicateChecks()` every 30s (gated on `DUPLICATE_DETECTION_ENABLED && DUPLICATE_WORKER_ENABLED`) under a MongoDB `DistributedLock` (`duplicate-recovery-sweep`, 2m TTL).
- **Eligibility & Idempotency**: The sweeper queries eligible reports (`duplicateCheckedAt: null`, `isSeed !== true`, `canonicalReportId: null`, `status` not in `INELIGIBLE_STATUSES`, `geo.coordinates.1` exists, `createdAt <= now - 15s`). It checks BullMQ for `dupcheck:<reportId>`:
  - If `waiting`/`active`/`delayed`/`prioritized`, it skips (prevents duplicate jobs).
  - If `failed`/`completed` while `duplicateCheckedAt` is still `null` (e.g. worker crash or flag disabled), it removes the stale job and re-enqueues.
- **Completion Guarantee**: `duplicateCheckedAt` is **only** updated by `duplicateDetectionWorker.js` after `findDuplicateCandidates()` finishes successfully.

## 5. Distributed SLA Lease Renewal
- `slaWorker.js` acquires `DistributedLock` (`sla-periodic-sweep`, 5-minute TTL) atomically via `acquireLease(lockKey, holderId, ttlMs)`.
- While `runSlaSweep()` executes, a `.unref()` renewal timer calls `renewLease(lockKey, holderId, ttlMs)` every 60 seconds, verifying exact `lockKey`, `holderId`, and `expiresAt > now`.
- If renewal returns `false` or throws (ownership lost or lock expired), or if `worker.js` begins shutting down, `shouldContinue()` becomes `false` and `runSlaSweep()` aborts before initiating further ticket escalations.
- On completion or error, `finally` clears the renewal timer and calls `releaseLease(lockKey, holderId)` (which deletes only when `holderId` matches).

## 6. Dead-Letter Queue (DLQ) Replay Contract & Security
- **Shared Contract**: `deadLetter.replayDeadLetterJob(dlqJobId)` returns `{ replayed: boolean, newJobId: string | null, queueName: string | null, reason?: string }`.
- **Allowlists & Schema Validation**: Replay validates `originalQueue` (`duplicate-detection`, `sla`, `notifications`), `originalJobName` per queue (`check-duplicate`, `sla-sweep`, `send-notification`, `outbox-sweep`), and payload schema before re-enqueueing.
- **Idempotency & Audit Integrity**: Re-enqueueing uses deterministic `jobId: 'dlq-replay:' + dlqJobId` and checks `dlqJob.data.replayedAt` to block duplicate replays (`409 Conflict`). `admin.service.js` throws `ApiError` (`404`/`409`/`400`/`502`) if `replayed !== true`, ensuring `requireAudit('DLQ_JOB_REPLAYED')` is only appended after successful enqueueing.
- **Cross-Store Guarantee**: Across Redis (BullMQ) and MongoDB (`AuditLog`), DLQ replay is **at-least-once** with idempotent `jobId` deduplication; if `dlqJob.remove()` fails after `targetQueue.add()` succeeds, the deterministic `dlq-replay:<id>` prevents duplicate execution.

## 7. Feature Flags (All Outbound/Automation Disabled by Default)
- `SLA_MONITORING_ENABLED=false`
- `NOTIFICATION_WORKER_ENABLED=false`
- `EMAIL_NOTIFICATIONS_ENABLED=false`
- `OUTBOX_PROCESSOR_ENABLED=false`
- `DUPLICATE_DETECTION_ENABLED=false`
- `DUPLICATE_WORKER_ENABLED=false`
- `DAILY_DIGEST_ENABLED=false`

## 8. Running API & Workers Independently (Local Development)
- **API Server**: `npm run dev --prefix server` (or `npm start --prefix server`)
- **Worker Process**: `npm run worker:dev --prefix server` (or `npm run worker --prefix server`)
- **Frontend Client**: `npm run dev --prefix client`

## 9. SLA Settings Initialization & Startup Sequencing
- **Authoritative Source**: `server/src/modules/settings/settings.service.js` loads the authoritative MongoDB `Settings` document (`sort({ isSeed: 1, updatedAt: -1 })`), preferring non-seed admin-configured documents and never overwriting existing values with seed defaults.
- **API Server Startup (`server/src/server.js`)**: `connectDB()` → `initializeSlaSettings()` → Redis ping → `app.listen()`.
- **Worker Startup (`server/worker.js`)**: `connectDB()` → `ensureSlaWorkerAndScheduler()` (`initializeSlaSettings()` before `createSlaWorker()` and `registerSlaScheduler()`) → `recordHeartbeat()`.
- **Failure & Recovery**: If MongoDB is unavailable or settings fail validation (`highSlaHours`, `mediumSlaHours`, `lowSlaHours` in `1..8760`, `autoEscalationDays` in `0..365`), `slaInitState` enters `degraded: true`, `getEffectiveSlaSettings()` throws rather than silently falling back to hardcoded defaults, `/health` reports `status: 'degraded'`, and `worker.js` defers starting the SLA worker/scheduler while retrying `ensureSlaWorkerAndScheduler()` every 30s until DB connectivity/valid settings recover.
- **Admin Updates**: `PUT /api/admin/settings` validates bounds, persists to MongoDB, and refreshes `setCachedSlaHours()` so subsequent SLA calculations reflect changes immediately without restart.

## 10. Frontend Reliability & Accessibility (Offline Queue & Simple Mode)
- **Offline Report Queue (`client/src/utils/offlineQueue.js`)**:
  - Persists structured queue entries (`queueId`, `idempotencyKey`, `payload`, `attempts`, `nextRetryAt`, `status`, `lastError`) in `localStorage`.
  - Uses a single-flight concurrency lock in `flushQueue()`, validates confirmed report identity before removal, applies bounded exponential backoff with jitter (`2s`–`60s`) for network/timeout/`429`/`5xx` errors, pauses on `401`/`403` auth expiry, and retains `400`/`422` items as `needs_attention` for user correction in `ReportIssuePage.jsx` / `OfflineBanner.jsx`.
- **Simple Mode (`AccessibilityContext.jsx`, `Layout.jsx`, `global.css`)**:
  - Persists `civicreflex_simple_mode` in `localStorage`, applies `html.simple-mode` + `data-simple-mode="true"`, hides ticker distractions, provides an Essential Services bar with `Return to Normal View`, increases base typography/line-height, simplifies grids, and enforces `>= 44px` action targets and prominent `:focus-visible` outlines.

## 11. Delivery Guarantees & Remaining Operational Limitations
- **In-App Notifications**: Effectively **exactly-once** per `(recipientId, eventKey)` via MongoDB unique index + `NotificationOutbox` atomic leasing.
- **SMTP Email**: **At-least-once**; if an SMTP provider accepts an email and the worker crashes before recording `status: 'dispatched'`, a retry may send a duplicate unless the provider supports idempotency keys.
- **Duplicate-Detection Recovery**: Reports without `geo.coordinates` are intentionally excluded from geospatial duplicate checks; recovery latency after a Redis outage depends on the 30s sweeper interval.
- **Test Environment**: Automated Jest worker/DLQ suites run against `MongoMemoryReplSet` with mocked BullMQ queues/jobs rather than a live Redis server.
