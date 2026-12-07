# CivicReflex Implementation Status & Audit Report

This document strictly distinguishes what is **fully implemented and live end-to-end**, what is **partially implemented / disconnected between frontend and backend**, and what is **unimplemented, buggy, or technical debt** based on direct inspection of all source files.

---

## 1. Fully Implemented Features

### Backend API & Data Layer (`server/`)
- **Database Models & Indexes:** `User`, `Report` (`2dsphere`, compound, sparse unique `idempotencyKey`), `Ticket`, `AuditLog`, `Department`, `GovernmentOfficer`, `OfficerAssignment`, `DirectorateImportLog`, `Category`, `Ward`, `WardImportLog`, `OfficialNotice`, `Notification`, `Settings`, `Counter`.
- **Report Creation & Ticket Auto-Generation (`reports.service.js`):** Atomic `REP-<year>-<seq>` + `CR-<year>-<seq>` generation, `Idempotency-Key` deduplication, active `Category` validation, GeoJSON `[lng, lat]` point creation, SLA deadline computation (`sla.js`), rollback if ticket save fails.
- **Public Geospatial & Paginated Queries (`GET /api/reports`):** Filtering (`wardNumber`, `type`, `category`, `status`, `timeOfDay`), escaped regex keyword search, `parseBbox` `$geoWithin` bounding-box queries, Base64 cursor and page pagination, privacy redaction/coordinate rounding for anonymous records when caller is not `authority`/`admin`.
- **Citizen Community Verification & Flagging:** Atomic duplicate-proof citizen verification (`POST /api/reports/:id/verify` -> `409` on repeat vote) and flagging (`POST /api/reports/:id/flag`).
- **Ticket Lifecycle State Machine (`tickets.service.js` & `ticketTransitions.js`):** Strict role-and-status transition matrix (`Reported` -> `Assigned` -> `In Progress` -> `Resolved` -> `Citizen-Confirmed` / `Reopened - Under Investigation` / `Escalated`) with optimistic concurrency locking (`findOneAndUpdate({ ticketNumber, currentStatus })`) and mirroring back onto linked `Report` records.
- **Field Officer Inspection Workflow (`POST /api/tickets/:ticketNumber/inspection`):** Enforces officer ownership and sequential preconditions (`start_inspection` -> `submit_remarks` -> `mark_in_progress`, `upload_before_photo`, `upload_after_photo`, `submit_completion`).
- **Backend Auth & RBAC (`modules/auth/`, `requireRole.js`):** Bcrypt hashing, JWT access/refresh token issuance, SHA-256 refresh token rotation + reuse detection, 5-attempt 15-minute lockout, account suspension checks, and `NODE_ENV=production` secret safety validation (`config/env.js`).
- **Backend Admin Governance & Forensic Audit (`modules/admin/`, `modules/audit/`):** Serialized FIFO SHA-256 hash-chained `AuditLog` writer + full-chain tamper detector (`GET /api/admin/audit-logs/verify`), CSV export, user management/suspension, 5 moderation decisions, wards with `Ticket.aggregate` stats, departments, categories, singleton settings, and overview metrics.
- **Automated Jest Test Suite (`server/tests/*.test.js`):** 10 Jest suites (69 tests) running against isolated `MongoMemoryServer` (enforced by `server/tests/setup.js` Atlas guard).
- **Strict JWT Auth & RBAC (`middleware/auth.js`, `optionalAuth.js`, `requireRole.js`, `AuthContext.jsx`):** Bearer JWT + DB-backed `User` verification with HttpOnly refresh cookies (`POST /api/auth/login`, `/register`, `/refresh`, `/logout`, `/me`); header-spoofing (`x-actor-id`, `x-actor-role`) and auto-upsert fallbacks removed and verified by `tests/p0-security.test.js`.
- **Official Notices, Live Ticker & Private Notifications (`modules/notices/`, `modules/notifications/`, `modules/ticker/`):** `OfficialNotice` and `Notification` MongoDB models + REST endpoints (`/api/notices`, `/api/admin/notices`, `/api/notifications`, `/api/ticker`) integrated into `HomePage.jsx`, `AnnouncementTicker.jsx`, `NotificationsPage.jsx`, and `AdminNoticesPage.jsx`.
- **GBA 369-Ward Delimitation & Provenance (`modules/wards/`):** GeoJSON `Polygon`/`MultiPolygon` `Ward` schema, `WardImportLog` with rollback snapshots, GPS ward detection, and legacy ward migration.
- **Municipal Directorate Registry (`modules/departments/`):** Extended `Department` with strict positive verification masking (`verificationStatus === 'verified'` required to expose `nodalOfficer`, `contactEmail`, and `budgetAllocated`), live MongoDB-aggregated operational metrics (`engineersCount`, `activeCases`, `slaComplianceRate`), safe soft-deactivation (`DELETE /api/admin/departments/:code`), idempotent GBA & Five City Corporations CSV importer (`importDirectorate.js` with 85 `GovernmentOfficer` and 88 `OfficerAssignment` records as of `2025-12-08`), and admin-only `/api/admin/directorate/*` UI/APIs.

### Frontend Application (`client/`)
- **Live Grievance Flows (`ReportsContext.jsx` when `VITE_USE_MOCK !== 'true'`):**
  - Public homepage live KPI counters, live category active counts, cumulative redressal bar, departmental SLA bars, and Quick Grievance Tracker (`HomePage.jsx`).
  - Citizen issue submission (`ReportIssuePage.jsx`) with inline `<canvas>` image compression (`imageUtils.js`), Leaflet `CoordinatePicker.jsx`, browser GPS, Web Speech dictation (`VoiceInput.jsx`), and offline `localStorage` queue (`offlineQueue.js`).
  - Blind Spots spatial dashboard (`BlindSpotsPage.jsx` + `BlindSpotsMap.jsx`) with Leaflet + Supercluster pins, 165m density grid, day/night audit toggle, map click coordinate picking, and live verification voting.
  - Grievance tracking & citizen resolution confirmation/dispute (`TrackComplaintPage.jsx`) with before/after photo zoom modal and Web Speech status read-aloud (`SpeakButton.jsx`).
  - Authority assignment (`AuthorityAssignmentsPage.jsx`), status transition & register (`AuthorityGrievancesPage.jsx`), and Blind Spot cluster escalation (`AuthorityBlindSpotsPage.jsx`).
  - Field Officer assigned work filtering and 6-step inspection execution (`OfficerDashboardPage.jsx`, `OfficerAssignedWorkPage.jsx`, `OfficerInspectionsPage.jsx`).
- **UI Infrastructure & Deployment Support:** `ErrorBoundary.jsx`, `vite-plugin-pwa` service worker, `client/vercel.json` SPA rewrites, EN/HI `i18next` localization, font scaling, High Contrast mode, and clean empty states on `NotificationsPage.jsx`.

---

## 2. Partially Implemented / Disconnected Features

| Area | What Exists | What Is Disconnected / Incomplete |
| :--- | :--- | :--- |
| **Frontend Authentication (`AuthContext.jsx`, `LoginPage.jsx`)** | Implemented end-to-end: `AuthContext.jsx` calls `/api/auth/login`, `/register`, `/refresh`, and `/logout`, stores in-memory access tokens, and clears legacy `localStorage` keys. | *(None — legacy `DEMO_USERS` fallback removed.)* |
| **Admin Console (`client/src/pages/Admin/*`)** | Backend `/api/admin/*` endpoints, `/api/admin/directorate/*`, `/api/admin/notices`, and `DELETE /api/admin/departments/:code` (safe deactivation) are live and integrated in `AdminDepartmentsPage.jsx`, `AdminNoticesPage.jsx`, and `ReportsContext.jsx`. | Some non-department admin pages still retain `IS_MOCK_MODE` branches for local simulation when `VITE_USE_MOCK=true`. |
| **Notifications & Municipal Gazette** | `OfficialNotice` & `Notification` models, `/api/notices`, `/api/notifications`, `/api/ticker`, `HomePage.jsx`, `AnnouncementTicker.jsx`, `NotificationsPage.jsx`, and `AdminNoticesPage.jsx` are live end-to-end. | Email/SMS/Push channel dispatch in `notificationsWorker.js` remains a placeholder. |
| **BullMQ Queues & Workers (`server/src/queues/`, `server/src/workers/`)** | 5 queues, producers, DLQ routing/replay helpers, `redisConnection.js` (`REDIS_URL` + TLS), and `worker.js` lifecycle runner exist. | All 4 worker processors are **placeholders** (logging only, with `TODO` comments for ML classification, duplicate detection, SLA breach escalation, and email/push/SMS). None of `reports.service.js` or `tickets.service.js` call any `enqueue*` producer. |
| **Blind Spot Cluster Aggregation** | Frontend renders `mockClusters` / `DEFAULT_BLIND_SPOTS` and computes visual grid cells in `mapGeo.js`. | In live mode (`!IS_MOCK_MODE`), `ReportsContext` initializes `blindSpotClusters = []`; `AuthorityBlindSpotsPage.jsx` shows no live clustered candidates unless backend/client grid clustering feeds it. |
| **Authority Analytics & Dashboard (`AuthorityDashboardPage.jsx`, `AuthorityAnalyticsPage.jsx`)** | Top KPI cards, category/priority counts, and `wardMetrics` (`AuthorityAnalyticsPage.jsx`) compute live from `reports`. | `wardData`, `trendDays` (`AuthorityDashboardPage.jsx`), and `departmentSla` (`AuthorityAnalyticsPage.jsx`) still contain hardcoded static sample arrays. |
| **Citizen Categories & Report Flagging** | Backend exposes `GET /api/categories` and `POST /api/reports/:id/flag`. | Frontend uses static `CIVIC_CATEGORIES` from `client/src/data/mockReports.js` and does not expose a citizen UI button calling `POST /api/reports/:id/flag`. |
| **Multilingual UI (`TopUtilityBar.jsx`)** | Language selector offers 6 languages (`en`, `hi`, `ta`, `te`, `bn`, `mr`). | Only `en.json` and `hi.json` exist in `client/src/locales/` (`i18n/index.js`); Tamil, Telugu, Bengali, and Marathi fall back to English. |
| **TanStack React Query** | `@tanstack/react-query` is installed and `QueryClientProvider` wraps `<App />` in `main.jsx`. | No component uses `useQuery` or `useMutation`; all fetching is imperative inside `ReportsContext.jsx`. |

---

## 3. Unimplemented / Planned Features

- **Real-Time WebSockets / Socket.IO:** Not installed or implemented on client or server. Only an in-process Node `EventEmitter` (`server/src/utils/events.js`) logging to stdout exists.
- **Email / Push / SMS Gateway Integrations:** Mentioned in `notificationsWorker.js` comments (Nodemailer/SendGrid, FCM, Twilio) and `Settings` fields (`enableSmsAlerts`, `enableEmailAlerts`), not implemented.
- **AI / ML Classification & NLP Deduplication:** Mentioned in `classificationWorker.js` and `duplicateDetectionWorker.js` comments, not implemented.
- **Automated SLA Breach Escalation Cron / Scheduler:** `slaWorker.js` is a stub and nothing schedules delayed SLA jobs.
- **Cloud Object Storage (S3 / Cloudinary / GCS):** All uploaded images are currently stored as compressed Base64 JPEG strings (`<= 60 KB`) or external URLs directly in MongoDB documents.

---

## 4. Known Bugs, Security Caveats & Technical Debt

1. **Strict JWT Authentication (Resolved):**
   - `server/src/middleware/auth.js` and `optionalAuth.js` enforce Bearer JWT verification + DB `User` lookup (`x-actor-id` / `x-actor-role` fallbacks removed and covered by `tests/p0-security.test.js`).
2. **Broken `Simple Mode` Context Exposure (`AccessibilityContext.jsx`):**
   - `client/src/context/AccessibilityContext.jsx` manages `simpleMode` and `toggleSimpleMode` state internally (lines 15–19, 57–59) and `TopUtilityBar.jsx` destructures them via `useAccessibility()` (line 16), **but `AccessibilityContext.Provider`'s `value` prop (lines 67–74) omits `simpleMode` and `toggleSimpleMode`**, causing the Simple Mode button in `TopUtilityBar` to be a no-op (`undefined`).
3. **Offline Queue `flushQueue` Missing `await` (`ReportIssuePage.jsx`):**
   - In `client/src/pages/Reports/ReportIssuePage.jsx` line 56–58:
     ```javascript
     flushQueue(async (item) => {
       submitReport(item);
     });
     ```
     Because `submitReport(item)` is not `await`ed or returned, `flushQueue()` treats every queued submission as immediately resolved and clears it from `localStorage` even if the API call fails.
4. **Broken Require Paths in `smoke-test.js`:**
   - `server/src/queues/smoke-test.js` imports `require('../../config/env')` (line 27) and `require('../../config/logger')` (line 44), which resolve to non-existent `server/config/*` instead of `../config/*`.
5. **Validated Route on `PATCH /api/admin/departments/:code` (Resolved):**
   - Now validated by `departmentCodeParamSchema` and `updateDepartmentSchema` in `server/src/modules/admin/admin.routes.js`, with `adminService.updateDepartment` returning masked/metrics-enriched responses and logging `DEPARTMENT_UPDATED`.
6. **Unused / Orphaned Files in Client:**
   - `client/src/components/common/OfflineBanner.jsx` (never imported/rendered in `Layout.jsx` or `App.jsx`).
   - `client/src/components/common/LocationPicker.jsx` (superseded by `CoordinatePicker.jsx` + GPS controls).
   - `client/src/utils/compressImage.js` (superseded by `client/src/lib/imageUtils.js`).
   - `client/src/utils/idempotency.js` (unused; `ReportIssuePage` generates `cr-${Date.now()}-...` directly).
7. **Unused Validation Schema & Service Helper:**
   - `verifyReportSchema` in `server/src/modules/reports/reports.validation.js` is exported but never attached to `reports.routes.js`.
   - `verifyReport` in `ReportsContext.jsx` sends `{ userId: voterId }` in the POST body, which the backend ignores in favor of `req.user.userCode`.
   - `setCachedSlaHours` in `server/src/constants/sla.js` is updated only when `adminService.getSettings()` or `updateSettings()` runs — `server.js` does not load `Settings` from MongoDB at startup, so `calculateExpectedResolutionDate` uses hardcoded defaults (`24`/`48`/`120`) until an admin hits settings.

---

## 5. Module Dependencies & Recommended Next Steps for Development

### Dependency Flow
```text
server/src/config/env.js
  ├── server/src/config/db.js ──▶ server.js
  ├── server/src/utils/token.js ──▶ auth.service.js, middleware/auth.js, middleware/optionalAuth.js
  └── server/src/queues/redisConnection.js ──▶ queueDefinitions.js ──▶ index.js, deadLetter.js, workers/*, worker.js

reports.service.js ──▶ Report, Ticket, Category, Counter, sla.js, bbox.js, audit.service.js, events.js
tickets.service.js ──▶ Ticket, Report, ticketTransitions.js, sla.js, audit.service.js, events.js
admin.service.js   ──▶ User, Report, Ticket, Ward, Category, Settings, Department, Counter, audit.service.js, sla.js
```

### Priority Next Steps to Complete Full Production Integration
1. **Wire Real JWT Authentication on Frontend:** Update `AuthContext.jsx` and `LoginPage.jsx` to call `POST /api/auth/login`, `/register`, `/refresh`, and `/logout`, then remove header/auto-upsert fallback in `server/src/middleware/auth.js` and `optionalAuth.js`.
2. **Connect Admin Console to `/api/admin/*`:** Update `ReportsContext.jsx` (and Admin pages) so user governance, moderation, wards, departments, categories, settings, and audit log viewing/verification/CSV export hit live MongoDB endpoints instead of `localStorage`.
3. **Fix Immediate Client/Worker Bugs:** Export `simpleMode` & `toggleSimpleMode` in `AccessibilityContext.jsx`, `return submitReport(item)` in `ReportIssuePage.jsx`'s `flushQueue`, mount `OfflineBanner` in `Layout.jsx`, replace hardcoded `wardData`/`trendDays`/`departmentSla` in `AuthorityDashboardPage.jsx` and `AuthorityAnalyticsPage.jsx`, and fix `smoke-test.js` import paths.
4. **Activate BullMQ Pipelines:** Load `Settings` on `server.js` startup, wire `enqueueClassification` / `enqueueDuplicateCheck` / `enqueueSlaCheck` / `enqueueNotification` into `reports.service.js` and `tickets.service.js`, and implement real logic inside `server/src/workers/*`.
