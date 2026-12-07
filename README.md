# CivicReflex – Citizen Civic Services & Accountability Portal

> **"Your City. Your Voice. Accountable Action."**  
> A full-stack MERN civic grievance redressal, pedestrian safety auditing ("Blind Spots"), and municipal accountability platform modeled after Indian Government GIGW 2.0 public service portals.

---

## 1. Project Introduction & Objectives

**CivicReflex** enables citizens, municipal authorities, field engineers, and system administrators to coordinate urban infrastructure repairs and pedestrian safety audits on a single verifiable lifecycle.

### Core Objectives
1. **Citizen Civic Issue Reporting (Module A):** Provide geotagged grievance submission (potholes, waste, streetlights, drainage, footpaths, public safety) with idempotency guarantees, offline queueing, SLA target calculation, and chronological tracking (`CR-<year>-<seq>` / `REP-<year>-<seq>`).
2. **Blind Spots & Pedestrian Safety Audits (Module B):** Allow residents to log experiential safety hazards (unlit night stretches, missing ramps, missing sidewalks, unsafe corridors) mapped on a Leaflet + Supercluster grid with day/night comparisons, community verification endorsements, and authority cluster escalation.
3. **Closed-Loop Municipal Accountability:** Enforce a role-governed state machine (`Reported` -> `Assigned` -> `In Progress` -> `Resolved` -> `Citizen-Confirmed` or `Reopened - Under Investigation`) where field officers cannot close tickets without photographic after-repair proof and citizen confirmation.
4. **Administrative Governance & Auditability:** Provide moderation workflows, ward/department/category registries, operational SLA settings, and a SHA-256 hash-chained `AuditLog` ledger.

---

## 2. Implemented Features & User Roles

> For a strict breakdown of what is wired end-to-end versus implemented in backend-only or local-state-only form, see [`IMPLEMENTATION_STATUS.md`](./IMPLEMENTATION_STATUS.md).

### User Roles
The backend `User` schema (`server/src/modules/users/user.model.js`) and frontend `ProtectedRoute` (`client/src/components/common/ProtectedRoute.jsx`) define four roles:

| Role | Identifier | Capabilities | Portal Routes |
| :--- | :--- | :--- | :--- |
| **Citizen** | `citizen` | Submit issues & Blind Spot audits, track complaints, cast community verification votes (`POST /api/reports/:id/verify`), confirm or dispute resolved tickets (`POST /api/tickets/:ticketNumber/confirm`). | `/`, `/report`, `/blind-spots`, `/track`, `/notifications`, `/dashboard`, `/my-complaints` |
| **Municipal Authority** | `authority` | View all tickets, review unblurred anonymous coordinates (`GET /api/reports`), assign tickets to departments & officers (`POST /api/tickets/:ticketNumber/assign`), adjust priorities, transition ticket statuses, escalate Blind Spot clusters. | `/authority/dashboard`, `/authority/grievances`, `/authority/assignments`, `/authority/blind-spots`, `/authority/analytics`, `/authority/profile` |
| **Field Officer** | `field_officer` | View assigned work orders, start on-site inspection, submit remarks, upload before/after photo proof, mark work `In Progress`, submit completion -> `Resolved` (`POST /api/tickets/:ticketNumber/inspection`). | `/officer/dashboard`, `/officer/assigned-work`, `/officer/inspections`, `/officer/profile` |
| **System Administrator** | `admin` | Supervisor role inheriting `authority` permissions plus `/api/admin/*`: manage/suspend/reinstate users, moderate flagged reports, manage wards/departments/categories/SLA settings, verify/export SHA-256 audit log chain. *(Note: Frontend `/admin/*` pages currently mutate local React state rather than calling `/api/admin/*`; see [`IMPLEMENTATION_STATUS.md`](./IMPLEMENTATION_STATUS.md).)* | `/admin/dashboard`, `/admin/users`, `/admin/moderation`, `/admin/wards`, `/admin/departments`, `/admin/categories`, `/admin/audit-logs`, `/admin/settings`, `/admin/profile` |

### Key Capabilities
- **Geospatial Mapping & Clustering:** Interactive Leaflet maps (`client/src/components/map/BlindSpotsMap.jsx`, `CoordinatePicker.jsx`) with `supercluster` pin clustering, OpenStreetMap tiles, browser geolocation, and a MongoDB `2dsphere` geospatial index supporting bounding-box queries (`?bbox=west,south,east,north`).
- **Offline Queue & PWA:** Service worker precaching via `vite-plugin-pwa`, client-side offline report queueing in `localStorage` (`client/src/utils/offlineQueue.js`), and header-based `Idempotency-Key` deduplication.
- **Accessibility & Localization:** GIGW 2.0 utility bar (`TopUtilityBar.jsx`) with font-size scaling (`small`, `normal`, `large`), High Contrast toggle, Web Speech API voice dictation (`VoiceInput.jsx`) and read-aloud (`SpeakButton.jsx`), plus `i18next` translations for English (`en.json`) and Hindi (`hi.json`).
- **Async Queue Infrastructure (Optional Worker):** BullMQ + `ioredis` queue definitions (`classification`, `duplicate-detection`, `sla`, `notifications`, `dead-letter`) in `server/src/queues/` and placeholder workers in `server/worker.js` / `server/src/workers/`. Express API operates normally even when Redis is unavailable.

---

## 3. Technology Stack

### Frontend (`client/package.json`)
- **Framework:** React `^19.3.1`, Vite `^8.3.5` (`@vitejs/plugin-react` `^6.1.2`)
- **Routing:** `react-router-dom` `^7.18.5` (with route-level `React.lazy` code splitting)
- **Maps & Clustering:** `leaflet` `^1.9.4`, `react-leaflet` `^5.0.0`, `supercluster` `^9.1.0`
- **Localization:** `i18next` `^27.2.9`, `react-i18next` `^18.0.3`
- **Data Fetching / State:** React Context (`AuthContext`, `ReportsContext`, `AccessibilityContext`), native `fetch` wrapper (`client/src/lib/api.js`), `@tanstack/react-query` `^5.108.4` (`QueryClientProvider` mounted in `client/src/main.jsx`)
- **UI & Icons:** Custom GIGW 2.0 CSS design system (`client/src/styles/`), `lucide-react` `^1.66.0`
- **PWA & Tooling:** `vite-plugin-pwa` `^2.0.0`, `oxlint` `^1.89.0`

### Backend (`server/package.json`)
- **Runtime & Framework:** Node.js (CommonJS), Express `^4.21.2`
- **Database & ODM:** MongoDB (Atlas or local), Mongoose `^8.10.1`
- **Security & Middleware:** `helmet` `^8.0.0`, `cors` `^2.8.5`, `compression` `^1.8.2`, `express-rate-limit` `^8.7.5`, `jsonwebtoken` `^9.0.3`, `bcryptjs` `^3.0.3`
- **Validation & Logging:** `zod` `^4.6.7`, `pino` `^9.6.0` (`pino-pretty` `^13.0.0` in non-production)
- **Queues (Standalone Worker):** `bullmq` `^5.52.3`, `ioredis` `^5.6.1`
- **Testing:** `jest` `^30.5.2`, `supertest` `^7.3.2`, `mongodb-memory-server` `^11.4.0`, `nodemon` `^3.1.9`

---

## 4. Complete Folder Structure

```text
CivicReflex_FSD/
├── .github/workflows/
│   └── server-tests.yml               # GitHub Actions CI running `npm test` in server/
├── .gitignore
├── README.md                          # Project overview (this file)
├── ARCHITECTURE.md                    # System, data-flow, auth, queue, and media architecture
├── API_DOCUMENTATION.md               # Complete REST API endpoint specifications
├── DATABASE_SCHEMA.md                 # MongoDB/Mongoose collections, validation, indexes
├── DEVELOPMENT_GUIDE.md               # Setup, testing, debugging, and coding conventions
├── IMPLEMENTATION_STATUS.md           # Honest implementation audit, gaps, and known bugs
│
├── client/                            # React + Vite SPA / PWA
│   ├── .env.example                   # Client env template (VITE_API_URL, VITE_USE_MOCK)
│   ├── .gitignore
│   ├── .oxlintrc.json                 # Oxlint configuration
│   ├── index.html
│   ├── package.json
│   ├── vercel.json                    # Vercel SPA rewrite (`/(.*)` -> `/`)
│   ├── vite.config.js                 # Vite + VitePWA configuration
│   └── src/
│       ├── App.jsx                    # Router, providers, ErrorBoundary, lazy routes
│       ├── main.jsx                   # React root + QueryClientProvider + i18n bootstrap
│       ├── components/
│       │   ├── common/                # Alert, Badge, Breadcrumbs, Button, Card, CategoryPicker,
│       │   │                          # Emblem, ErrorBoundary, LiveDataNotice, LocationPicker,
│       │   │                          # OfflineBanner, ProtectedRoute, SpeakButton, StatsCard,
│       │   │                          # Table, VoiceInput
│       │   ├── layout/                # Layout, TopUtilityBar, BrandingHeader, Footer,
│       │   │                          # AuthorityLayout, OfficerLayout, AdminLayout
│       │   ├── map/                   # BlindSpotsMap, CoordinatePicker
│       │   └── navigation/            # Navbar, AnnouncementTicker
│       ├── context/                   # AccessibilityContext, AuthContext, ReportsContext
│       ├── data/                      # mockNotifications, mockReports, mockStatistics,
│       │                              # mockTickets, mockUsers (mock-mode & reference data)
│       ├── hooks/                     # useAccessibility, useAuth, useReports
│       ├── i18n/index.js              # i18next initialization
│       ├── lib/                       # api.js, imageUtils.js, mapGeo.js, normalizers.js
│       ├── locales/                   # en.json, hi.json
│       ├── pages/
│       │   ├── About/                 # AboutPage
│       │   ├── Admin/                 # AdminDashboard, AdminUsers, AdminModeration, AdminWards,
│       │   │                          # AdminDepartments, AdminCategories, AdminAuditLogs,
│       │   │                          # AdminSettings, AdminProfile
│       │   ├── Auth/                  # LoginPage
│       │   ├── Authority/             # AuthorityDashboard, AuthorityGrievances,
│       │   │                          # AuthorityAssignments, AuthorityBlindSpots,
│       │   │                          # AuthorityAnalytics, AuthorityProfile
│       │   ├── BlindSpots/            # BlindSpotsPage
│       │   ├── Citizen/               # CitizenServicesPage, CitizenDashboardPage
│       │   ├── Home/                  # HomePage
│       │   ├── Notifications/         # NotificationsPage
│       │   ├── Officer/               # OfficerDashboard, OfficerAssignedWork,
│       │   │                          # OfficerInspections, OfficerProfile
│       │   ├── Reports/               # ReportIssuePage
│       │   └── Tracking/              # TrackComplaintPage
│       ├── styles/                    # variables.css, global.css, components.css
│       └── utils/                     # compressImage.js, idempotency.js, offlineQueue.js
│
└── server/                            # Node.js / Express API + BullMQ Worker
    ├── .env.example                   # Server env template
    ├── .gitignore
    ├── jest.config.js                 # Jest config (targets tests/**/*.test.js)
    ├── package.json
    ├── README.md                      # Backend API quickstart
    ├── worker.js                      # Standalone BullMQ worker process entry point
    ├── test-suite-part-b.js           # Manual live-server verification script for tickets
    ├── docs/
    │   └── civicreflex.postman_collection.json
    ├── scripts/
    │   └── e2e-branch2.js             # Manual end-to-end verification script
    ├── tests/
    │   ├── setup.js                   # MongoMemoryServer Jest setup (aborts if MONGO_URI has mongodb.net)
    │   ├── helpers.js                 # Test fixtures & JWT helpers
    │   ├── auth.test.js               # Auth & RBAC Jest suite
    │   ├── reports.test.js            # Reports, idempotency, verification Jest suite
    │   ├── tickets.test.js            # Ticket lifecycle & transitions Jest suite
    │   ├── admin-moderation-audit.test.js # Moderation & audit hash-chain Jest suite
    │   └── deployment-readiness.js    # Standalone deployment config check script
    └── src/
        ├── app.js                     # Express middleware stack, CORS, /health, route mounting
        ├── server.js                  # HTTP server bootstrap, DB connect, non-blocking Redis ping
        ├── config/                    # db.js, env.js, logger.js
        ├── constants/                 # sla.js, statuses.js, ticketTransitions.js
        ├── events/                    # logListeners.js (terminal logging for EventEmitter)
        ├── middleware/                # auth.js, optionalAuth.js, requireRole.js, errorHandler.js
        ├── modules/
        │   ├── admin/                 # admin.routes.js, controller, service, validation
        │   ├── audit/                 # auditLog.model.js, audit.service.js
        │   ├── auth/                  # auth.routes.js, controller, service, validation
        │   ├── categories/            # category.model.js, categories.routes.js
        │   ├── departments/           # department.model.js, governmentOfficer.model.js, officerAssignment.model.js,
        │   │                          # directorateImportLog.model.js, directorateImporter.js, directorate.service.js,
        │   │                          # controller, routes, service, validation
        │   ├── reports/               # report.model.js, controller, routes, service, validation
        │   ├── settings/              # settings.model.js
        │   ├── tickets/               # ticket.model.js, controller, routes, service, validation
        │   ├── users/                 # user.model.js
        │   └── wards/                 # ward.model.js
        ├── notifications/             # index.js (placeholder enqueue helpers)
        ├── queues/                    # index.js, queueDefinitions.js, producers.js,
        │                              # deadLetter.js, redisConnection.js, smoke-test.js
        ├── scripts/                   # createAdmin.js, generate-postman.js, verify-performance.js,
        │                              # importGbaWards.js, migrateLegacyWards.js, importDirectorate.js,
        │                              # backfillDepartmentVerification.js
        ├── seed/                      # seed.js + data/{defaultSettings,mockReports,mockTickets,mockUsers}.js
        ├── utils/                     # ApiError.js, bbox.js, counter.js, events.js, token.js
        └── workers/                   # classificationWorker.js, duplicateDetectionWorker.js,
                                       # slaWorker.js, notificationsWorker.js (all placeholders)
```

*(Note: A nested directory `CivicReflex_FSD/` and root `package-lock.json` exist locally in the workspace and are excluded via root `.gitignore`.)*

---

## 5. Installation & Startup Commands

### Prerequisites
- **Node.js** v18+ / v20+ (CI uses Node 20 in `.github/workflows/server-tests.yml`) and **npm**
- **MongoDB** (local `mongod` or MongoDB Atlas URI)
- **Redis** (optional — required only if running `worker.js` or BullMQ smoke scripts; the Express API starts and serves HTTP traffic without Redis)

### 1. Install Dependencies
```bash
# Install backend dependencies
cd server
npm install

# Install frontend dependencies
cd ../client
npm install
```

### 2. Configure Environment Files
```bash
# Backend configuration
cp server/.env.example server/.env

# Frontend local configuration (optional; defaults to http://localhost:5000/api if omitted)
cp client/.env.example client/.env.local
```
Populate `MONGO_URI` and strong `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` values in `server/.env`. Never commit `.env` or `.env.local` files.

### 3. Optional: Seed Development Data or Bootstrap Admin
```bash
cd server

# Populate sample wards, departments, categories, settings, accounts, and ~300 demo reports (blocked if NODE_ENV=production)
npm run seed

# Create or promote a System Administrator account via CLI
npm run create-admin -- --email <admin-email> --name "<Admin Name>" --password "<secure-password>"
```

### 4. Start Services
```bash
# Terminal 1: Start Express API (development with nodemon)
cd server
npm run dev

# Terminal 1 (alternative): Start Express API (production)
cd server
NODE_ENV=production npm start

# Terminal 2 (optional): Start BullMQ background worker (requires Redis)
cd server
npm run worker         # or `npm run worker:dev` for nodemon

# Terminal 3: Start React + Vite frontend dev server (default port 5173)
cd client
npm run dev
```

### 5. Build, Lint & Test Commands
```bash
# Build frontend production bundle (output in client/dist/)
cd client
VITE_API_URL=https://<your-api-domain>/api npm run build

# Lint frontend with oxlint
cd client
npm run lint

# Run automated backend Jest test suite (uses isolated MongoMemoryServer)
cd server
npm test
```

---

## 6. Environment Variables Reference

### Server (`server/src/config/env.js`, `server/src/queues/redisConnection.js`, `server/.env.example`)

| Variable Name | Required | Default | Purpose |
| :--- | :--- | :--- | :--- |
| `PORT` | No | `5000` | HTTP port Express listens on (`server.js`). |
| `NODE_ENV` | Recommended | `development` | Runtime mode (`development`, `production`, `test`). When `production`, enforces non-default JWT secrets and JSON Pino logging; blocks `seed.js`. |
| `MONGO_URI` | **Yes** | *(none)* | MongoDB connection string (`db.js` throws if missing/empty). |
| `CLIENT_URL` | Yes (prod) | `http://localhost:5173` | Allowed CORS origin(s); supports comma-separated URLs (`app.js`). |
| `JWT_ACCESS_SECRET` | **Yes (prod)** | Dev fallback string | Secret for signing access JWTs. Production startup throws `[FATAL]` if missing or equal to known dev defaults. |
| `JWT_REFRESH_SECRET` | **Yes (prod)** | Dev fallback string | Secret for signing refresh JWTs. Production startup throws `[FATAL]` if missing or equal to known dev defaults. |
| `ACCESS_TTL` | No | `15m` | Access JWT expiration (`token.js`). |
| `REFRESH_TTL` | No | `7d` | Refresh JWT expiration (`token.js`). |
| `REDIS_URL` | No | *(none)* | Full Redis URI (`redis://` or `rediss://` for TLS). Takes precedence over `REDIS_HOST`/`REDIS_PORT`. |
| `REDIS_TLS_REJECT_UNAUTHORIZED` | No | `false` (strictly `=== 'true'`) | Controls TLS certificate verification when `REDIS_URL` starts with `rediss://`. |
| `REDIS_HOST` | No | `127.0.0.1` | Local Redis host (used when `REDIS_URL` is unset). |
| `REDIS_PORT` | No | `6379` | Local Redis port. |
| `REDIS_PASSWORD` | No | *(none)* | Local Redis password if required. |
| `REDIS_DB` | No | `0` | Redis logical database index. |
| `WORKER_CONCURRENCY_CLASSIFICATION` | No | `5` | Concurrency for `classification` BullMQ worker. |
| `WORKER_CONCURRENCY_DUPLICATE_DETECTION` | No | `3` | Concurrency for `duplicate-detection` BullMQ worker. |
| `WORKER_CONCURRENCY_SLA` | No | `5` | Concurrency for `sla` BullMQ worker. |
| `WORKER_CONCURRENCY_NOTIFICATIONS` | No | `10` | Concurrency for `notifications` BullMQ worker. |
| `LOG_LEVEL` | No | `info` (`debug` in dev logger) | Pino log level (`logger.js`). |

> Note: `tests/setup.js` also sets `JWT_ACCESS_EXPIRES_IN` and `JWT_REFRESH_EXPIRES_IN`, though `server/src/config/env.js` actually reads `ACCESS_TTL` and `REFRESH_TTL`.

### Client (`client/src/lib/api.js`, `client/.env.example`)

| Variable Name | Required | Default | Purpose |
| :--- | :--- | :--- | :--- |
| `VITE_API_URL` | Yes (prod) | `http://localhost:5000/api` | Backend API base URL baked in at Vite build time (`resolveApiBaseUrl()` automatically appends `/api` if omitted on an `http(s)://` origin). |
| `VITE_USE_MOCK` | No | `false` (`undefined` treated as false) | Set to `'true'` to run the frontend purely from `client/src/data/*` and `localStorage` without backend calls. |
