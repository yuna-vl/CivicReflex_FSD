# CivicReflex — Controlled Production Rollout & Hardening Runbook

> **Status:** Rollout Preparation Complete — **All automation feature flags remain `false` by default.** Do not execute production migrations, backfills, or flag activations without explicit authorization.

---

## 1. Production Environment Variable Inventory & Feature Flags

| Variable | Default | Purpose | Required for Rollout |
|---|---|---|---|
| `NODE_ENV` | `development` | Must be `production` in prod | Yes |
| `PORT` | `5000` | Express HTTP port | Yes |
| `MONGO_URI` | — | MongoDB Atlas replica set URI | Yes |
| `CLIENT_URL` | `http://localhost:5173` | CORS origin (`https://civicreflexfsd-client.vercel.app`) | Yes |
| `JWT_ACCESS_SECRET` | — | ≥ 32 chars, distinct from refresh secret | Yes |
| `JWT_REFRESH_SECRET` | — | ≥ 32 chars, distinct from access secret | Yes |
| `REDIS_URL` / `REDIS_HOST` / `REDIS_PORT` / `REDIS_PASSWORD` | `127.0.0.1:6379` | BullMQ Redis connection | Yes (for workers) |
| `SLA_MONITORING_ENABLED` | `false` | Enables SLA sweep scheduler | Phase A (dry-run first) |
| `SLA_DRY_RUN` | `false` | Runs sweep without mutating tickets | Set `true` before live |
| `SLA_SWEEP_INTERVAL_MS` | `600000` (10m) | Sweep cadence | Optional |
| `SLA_ASSIGNMENT_DEADLINE_HOURS` | `12` | Unassigned escalation threshold | Optional |
| `SLA_WARNING_THRESHOLD_RATIO` | `0.8` | L0 warning threshold (80%) | Optional |
| `IN_APP_NOTIFICATIONS_ENABLED` | `true` (`!== 'false'`) | Persists private in-app notifications | Step 1 |
| `OUTBOX_PROCESSOR_ENABLED` | `false` | Drains `NotificationOutbox` reliably | Step 2 |
| `NOTIFICATION_WORKER_ENABLED` | `false` | Enables BullMQ `notifications` worker | Step 3 |
| `EMAIL_NOTIFICATIONS_ENABLED` | `false` | Enables outbound email transport | Step 4 (staging test first) |
| `EMAIL_PROVIDER` | `disabled` | `smtp` or `disabled` | Step 4 |
| `EMAIL_FROM_ADDRESS` / `EMAIL_FROM_NAME` | `noreply@civicreflex.local` | Verified sender identity | Step 4 |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS` | — | SMTP credentials (env/secret store only) | Step 4 |
| `DUPLICATE_DETECTION_ENABLED` | `false` | Enables `$geoNear` candidate discovery | Step 6 |
| `DUPLICATE_WORKER_ENABLED` | `false` | Enables BullMQ `duplicate-detection` worker | Step 7 |
| `DUPLICATE_RADIUS_METERS` | `50` | Clamped `[30, 50]` metres | Step 6 |
| `DUPLICATE_WINDOW_DAYS` | `30` | Recent-report lookback window (days) | Step 6 |
| `DAILY_DIGEST_ENABLED` | `false` | Daily summary digest | Step 8 |

---

## 2. Secret Configuration Checklist

- [ ] `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` generated via `openssl rand -hex 32` (distinct values, ≥ 32 chars).
- [ ] `MONGO_URI` points to replica-set-enabled Atlas cluster (required for `runInAuditTransaction()` ACID transactions).
- [ ] `REDIS_URL` / `REDIS_PASSWORD` uses TLS (`rediss://`) in managed Redis.
- [ ] `SMTP_USER` / `SMTP_PASS` stored in secret manager (never committed to `.env` or repo).
- [ ] `Settings.enableEmailAlerts` verified in MongoDB `settings` (`isSeed: false`).

---

## 3. Infrastructure & Backup Procedures

### MongoDB Atlas Backup & Restore
1. **Before any migration or backfill**, trigger an on-demand Atlas Cloud Backup Snapshot (or `mongodump --uri="$MONGO_URI" --archive=backup-$(date +%F).gz --gzip`).
2. **Restore test**: Verify snapshot restore on an isolated staging cluster before touching production.

### Redis Provisioning Requirements
- Dedicated Redis ≥ 6.2 instance for BullMQ.
- Configure `maxmemory-policy noeviction` (mandatory for BullMQ job reliability).
- Enable AOF persistence (`appendonly yes`).

---

## 4. Index & Schema Migration Plan (Staging First)

New/updated indexes to ensure via `Model.syncIndexes()` / `createIndex()` in maintenance window:
1. `Report`: `{ geo: '2dsphere' }`, `{ category: 1, status: 1, reportedAt: -1 }`, `{ canonicalReportId: 1 }`.
2. `MergeRecord`: `{ duplicateReportId: 1 }` (`unique: true`, `partialFilterExpression: { status: 'active' }`), `{ canonicalReportId: 1, mergedAt: -1 }`, `{ status: 1, mergedAt: -1 }`.
3. `Notification`: `{ recipientId: 1, eventKey: 1 }` (`unique: true`), `{ recipientId: 1, read: 1, createdAt: -1 }`.
4. `NotificationOutbox`: `{ eventId: 1 }` (`unique: true`), `{ idempotencyKey: 1 }` (`unique: true`), `{ status: 1, nextRetryAt: 1, createdAt: 1 }`.
5. `AuditChainHead`: `{ _id: 1 }` (already exists; bootstraps on first write from latest `AuditLog.hash`).

---

## 5. Deployment Order & Feature Flag Sequencing

### Deployment Order
1. Deploy updated MongoDB indexes on staging -> verify `explain()` uses `2dsphere` and compound indexes.
2. Deploy backend API (`server`) with **all rollout flags `false`**.
3. Verify `GET /health` returns `200 OK` and `GET /api/admin/audit-logs/verify` returns expected status.
4. Deploy BullMQ worker process (with `SLA_MONITORING_ENABLED=false`, `NOTIFICATION_WORKER_ENABLED=false`).
5. Deploy frontend (`client`) build to Vercel.

### Feature Flag Activation Sequence
1. `IN_APP_NOTIFICATIONS_ENABLED=true` (verify citizen `GET /api/notifications` + `unread-count`).
2. `OUTBOX_PROCESSOR_ENABLED=true` (drains `NotificationOutbox` safely).
3. `NOTIFICATION_WORKER_ENABLED=true` (processes BullMQ `notifications` queue).
4. `EMAIL_NOTIFICATIONS_ENABLED=true` with a **single verified staging recipient** first; verify `GET /api/admin/notifications/delivery` shows `sent` without errors.
5. `SLA_MONITORING_ENABLED=true` + `SLA_DRY_RUN=true` -> inspect `GET /api/admin/sla-health` sweep logs -> execute controlled overdue backfill (Section 6) -> set `SLA_DRY_RUN=false`.
6. `DUPLICATE_DETECTION_ENABLED=true` (submission-time candidate preview + authority console).
7. `DUPLICATE_WORKER_ENABLED=true` (background candidate indexing only; never auto-merges).
8. `DAILY_DIGEST_ENABLED=true` (optional, last).

---

## 6. Controlled Overdue-Ticket Backfill Plan (7 Existing Overdue Tickets)

During the earlier production audit, **7 overdue tickets** were identified (`expectedResolutionDate < now` while still in active non-terminal statuses).

**Critical Rule:** **Do NOT automatically notify citizens** for historical overdue transitions when notifications are first enabled.

1. **Read-Only Dry-Run Identification** (no writes):
   ```js
   db.tickets.find({
     currentStatus: { $nin: ['Resolved', 'Citizen-Confirmed', 'Rejected by Moderation', 'Duplicate'] },
     slaPausedAt: null,
     expectedResolutionDate: { $lt: new Date() },
     slaBreachedAt: null
   }, { ticketNumber: 1, currentStatus: 1, expectedResolutionDate: 1, ward: 1, department: 1 });
   ```
2. **Controlled Backfill Execution** (only after staging sign-off & backup):
   - Keep `EMAIL_NOTIFICATIONS_ENABLED=false` and `NOTIFICATION_WORKER_ENABLED=false` during backfill.
   - Run an admin-approved backfill script that stamps `slaBreachedAt` / `escalationLevel` + `AuditLog` inside `runInAuditTransaction` **without** enqueueing citizen email/in-app alerts for historical breaches (or marks any generated outbox rows `dispatched` / suppressed).
   - Verify `GET /api/admin/audit-logs/verify` and `GET /api/admin/sla-health` before enabling live notifications.

---

## 7. Health Checks, Monitoring & Rollback

- **Health & Telemetry Endpoints**:
  - `GET /health`
  - `GET /api/admin/sla-health` (admin-only)
  - `GET /api/admin/queues/dlq` (admin-only)
  - `GET /api/admin/notifications/delivery` (admin-only)
  - `GET /api/admin/audit-logs/verify` (admin-only)
- **Rollback Procedure**:
  1. Immediately toggle affected feature flag(s) to `false` (`EMAIL_NOTIFICATIONS_ENABLED=false`, `SLA_MONITORING_ENABLED=false`, `DUPLICATE_DETECTION_ENABLED=false`) and restart API/worker.
  2. In-app/outbox records remain safely stored without sending emails.
  3. If schema/data rollback is required, restore from the pre-rollout Atlas snapshot.

---

## 8. Known Historical Audit-Chain Limitation

- The earlier Atlas audit-chain inspection documented a genesis `prevHash` mismatch at index `0` for `AUD-2026-1002` (missing `AUD-2026-1001` historical record). All subsequent links from `AUD-2026-1002` onward and all new `AuditChainHead` transactional appends preserve intact SHA-256 chaining. Historical records must **not** be rewritten or deleted.


---

## Reverse Proxy, Safari Cookie Compatibility & Media Object Storage Migration

### 1. Reverse Proxy & Safari-Compatible Domain Topology
- Set `TRUST_PROXY=1` on Render / single-hop reverse proxy deployments (never blind `true`) so `express-rate-limit` reads the true client IP without trusting arbitrary client `X-Forwarded-For` headers.
- For Safari ITP compatibility on refresh-token cookies (`civicreflex_rt`), host frontend and backend under the same eTLD+1 (e.g. `app.civicreflex.example` and `api.civicreflex.example`) or reverse-proxy `/api/*` from the frontend origin, and set:
  - `COOKIE_SAME_SITE=lax`
  - `COOKIE_SECURE=true`
  - `COOKIE_DOMAIN=.civicreflex.example` (omit if reverse-proxied under the exact same origin)

### 2. Safe Migration Plan for Existing Base64 Images
- Existing `Report.photoUrl` and `Report.media[].url` base64 data URLs remain readable indefinitely.
- To migrate historical base64 images to S3-compatible/GCS object storage without downtime or data loss:
  1. Take an Atlas backup snapshot before running any migration.
  2. Configure `STORAGE_PROVIDER=s3`, `STORAGE_BUCKET`, `STORAGE_REGION`, `STORAGE_ENDPOINT`, `STORAGE_ACCESS_KEY_ID`, and `STORAGE_SECRET_ACCESS_KEY` via environment variables.
  3. Run a batched, idempotent dry-run/apply migration script in staging first: decode `data:image/*;base64,...`, validate magic bytes, upload to `reports/<yyyy>/<mm>/<createdBy>/<uuid>.<ext>`, create the corresponding `MediaAsset` record, and update `Report.photoUrl` / `Report.media[].url` to `/api/media/<encodedKey>` only after verified upload.
  4. Never delete or overwrite existing reports if an upload fails; log and retry safely.
