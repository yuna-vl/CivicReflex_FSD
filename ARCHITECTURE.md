# CivicReflex System Architecture

This document describes the **actual implemented architecture** of CivicReflex across the React/Vite client, Express/Mongoose backend, MongoDB data layer, Redis/BullMQ worker subsystem, and client-side media workflow, derived directly from source code inspection.

---

## 1. High-Level System Architecture

CivicReflex separates concerns into two primary deployable runtimes (`client/` and `server/` HTTP API) plus an optional asynchronous worker runtime (`server/worker.js`):

```mermaid
flowchart TD
    User["Citizen / Authority / Officer / Admin Browser"] -->|"HTTPS / SPA Navigation"| Client["React 19 + Vite PWA (client/)"]
    Client -->|"REST JSON + Bearer / x-actor-* Headers"| API["Express 4 API Server (server/src/server.js)"]
    Client -.->|"Offline fallback queue"| LocalStorage["Browser localStorage & Service Worker"]
    Client -->|"Map Tiles"| OSM["OpenStreetMap Tile Server"]

    API -->|"Mongoose ODM (Required at startup)"| Mongo["MongoDB / MongoDB Atlas"]
    API -.->|"Non-blocking ping() at startup"| Redis["Redis / Cloud Redis (Optional)"]

    Worker["Standalone BullMQ Worker (server/worker.js)"] -.->|"BLPOP / Job Processing"| Redis
    Worker -.->|"Placeholder stubs (not yet mutating DB)"| Mongo
```

---

## 2. Frontend Architecture (`client/`)

### 2.1 Application Entry & Provider Hierarchy
In `client/src/main.jsx` and `client/src/App.jsx`, the React component tree wraps routes in the following order:

```text
StrictMode (main.jsx)
└── QueryClientProvider (@tanstack/react-query, instantiated but unused in pages)
    └── AccessibilityProvider (fontSize, highContrast, language, simpleMode state)
        └── AuthProvider (user, role, isAuthenticated, login, loginAsDemo, logout)
            └── ReportsProvider (reports, tickets, userReports, admin state, API sync)
                └── BrowserRouter
                    └── Suspense (fallback spinner/text)
                        └── ErrorBoundary (client/src/components/common/ErrorBoundary.jsx)
                            └── Routes
```

### 2.2 Layouts & Route Splitting
`client/src/App.jsx` lazy-loads all page components via `React.lazy()` and groups them under four layout shells:
- **Public & Citizen Layout (`Layout.jsx`):** `TopUtilityBar` -> `BrandingHeader` -> `Navbar` -> `AnnouncementTicker` -> `<Outlet />` -> `Footer`.
  - Routes: `/`, `/about`, `/services`, `/report`, `/blind-spots`, `/track`, `/notifications`, `/login`, and role-guarded `/dashboard`, `/my-complaints` (`citizen`).
- **Authority Portal (`AuthorityLayout.jsx` + `ProtectedRoute allowedRoles={['authority']}`):**
  - Routes: `/authority`, `/authority/dashboard`, `/authority/grievances`, `/authority/assignments`, `/authority/blind-spots`, `/authority/analytics`, `/authority/profile`.
- **Field Officer Portal (`OfficerLayout.jsx` + `ProtectedRoute allowedRoles={['field_officer']}`):**
  - Routes: `/officer`, `/officer/dashboard`, `/officer/assigned-work`, `/officer/inspections`, `/officer/profile`.
- **Admin Portal (`AdminLayout.jsx` + `ProtectedRoute allowedRoles={['admin']}`):**
  - Routes: `/admin`, `/admin/dashboard`, `/admin/users`, `/admin/moderation`, `/admin/wards`, `/admin/departments`, `/admin/categories`, `/admin/audit-logs`, `/admin/settings`, `/admin/profile`.

### 2.3 Frontend State Management (`ReportsContext.jsx` vs `AuthContext.jsx`)
- **`AuthContext.jsx`:** Currently operates purely on the client side using `DEMO_USERS` (`client/src/data/mockUsers.js`) and `localStorage` (`civicreflex_auth_user_v4`, `civicreflex_all_users_v4`). It initializes visitors as `DEMO_USERS.CITIZEN` by default if no stored session exists. It does **not** invoke `POST /api/auth/login` or obtain JWTs from the server.
- **`ReportsContext.jsx`:** Operates in two modes controlled by `IS_MOCK_MODE` (`import.meta.env.VITE_USE_MOCK === 'true'`):
  - **Live API Mode (`IS_MOCK_MODE === false`):** On mount (`useEffect` -> `loadLiveSnapshot()`), fetches `GET /api/reports` (paginated), `GET /api/tickets` (paginated, `.catch(() => ({ items: [] }))` for public/citizen callers who receive `403`), and `GET /api/departments`. `AdminDepartmentsPage` also queries `/api/admin/directorate/officers` and `/api/admin/directorate/officers/:officerUid` for the GBA & City Corporations directory, and `saveDepartment` / `deleteDepartment` call `/api/departments`, `/api/admin/departments/:code`, and `DELETE /api/admin/departments/:code` (safe deactivation). Normalizes API payloads via `normalizeReport()` and `normalizeTicket()` in `client/src/lib/normalizers.js`. Tracks reports submitted from the current browser in `localStorage` key `civicreflex_my_ticket_ids_v4` to populate `userReports`.
  - **Mock Mode (`IS_MOCK_MODE === true`):** Seeds React state from `client/src/data/*` and persists mutations to `localStorage` (`civicreflex_*_v4`).
  - **Important Caveat:** The Milestone 4 Admin methods in `ReportsContext.jsx` (`toggleUserSuspension`, `updateUser`, `createUser`, `recordModerationDecision`, `saveWard`, `deleteWard`, `saveDepartment`, `deleteDepartment`, `saveCategory`, `toggleCategoryStatus`, `saveSystemSettings`, `addAuditLog`) always update local React state and `localStorage`, even when `IS_MOCK_MODE` is `false`.

### 2.4 Geospatial & Accessibility Subsystems
- **Leaflet + Supercluster (`BlindSpotsMap.jsx`, `mapGeo.js`):** Renders OpenStreetMap tiles, plots issue markers colored by status (`statusPinColor`), clusters dense pins via `Supercluster`, aggregates `type: 'experience'` reports into `0.0015` deg grid cells (~165m micro-zones) via `buildBlindSpotGrid()`, and supports interactive pin placement (`CoordinatePicker.jsx`).
- **Offline Queue & PWA:** `vite-plugin-pwa` generates `sw.js` and `manifest.webmanifest`. `ReportIssuePage.jsx` detects `!navigator.onLine` on submit, saves payloads to `localStorage` via `queueReport()`, and flushes on window `online` events.
- **Accessibility & i18n:** `AccessibilityContext.jsx` applies `data-font-size`, `.high-contrast`, and `.simple-mode` classes on `document.documentElement`, and switches `i18next` between `en.json` and `hi.json`. Browser Web Speech API powers `VoiceInput.jsx` (`SpeechRecognition`) and `SpeakButton.jsx` (`speechSynthesis`).

---

## 3. Backend Architecture (`server/`)

### 3.1 Process Entry Points
1. **HTTP API Server (`server/src/server.js`):**
   - Loads env config (`src/config/env.js`).
   - Connects to MongoDB (`await connectDB()` — mandatory; process exits with code `1` on failure).
   - Performs a non-blocking `redisConnection.ping()` check (`try/catch` + promise `.catch()`); logs warning and proceeds if Redis is unreachable.
   - Binds Express `app` on `PORT` (`5000` default) and attaches `SIGTERM`/`SIGINT` graceful shutdown handlers closing HTTP server and Mongoose connection.
2. **Standalone BullMQ Worker (`server/worker.js`):**
   - Separate Node process (`npm run worker`) starting 4 workers (`classification`, `duplicate-detection`, `sla`, `notifications`) sharing a single `ioredis` connection (`redisConnection`).
   - Handles `SIGTERM`, `SIGINT`, `unhandledRejection`, and `uncaughtException` to drain and close workers and queues cleanly.

### 3.2 Express Middleware Pipeline (`server/src/app.js`)
Requests flow through `server/src/app.js` in this exact order:
1. `compression()` — HTTP gzip/deflate compression.
2. `generalLimiter` (`express-rate-limit`) — 200 requests per 15 minutes per IP (skipped when `NODE_ENV === 'test'`).
3. `helmet()` — Security HTTP headers.
4. `cors()` — Normalizes comma-separated `CLIENT_URL` entries + localhost/127.0.0.1 ports (`5173`, `5174`); permits requests with no `Origin` header; returns `403 ApiError` for disallowed origins; `credentials: true`.
5. `express.json({ limit: '10mb' })` & `express.urlencoded({ extended: true, limit: '10mb' })`.
6. `GET /health` — Returns `{ success: true, data: { status: 'ok' } }`.
7. Route Modules: `/api/auth`, `/api/admin`, `/api/categories`, `/api/reports`, `/api/departments`, `/api/tickets`.
8. 404 Catch-all (`new ApiError(404, ...)`).
9. Central `errorHandler` (`server/src/middleware/errorHandler.js`) formatting `{ success: false, error: { message } }`.

### 3.3 Module Pattern
Each domain module under `server/src/modules/<module>/` follows a layered pattern:
- `*.routes.js`: Express router, `validateBody(zodSchema)` middleware, `auth`/`optionalAuth`/`requireRole` guards.
- `*.validation.js`: Zod schemas stripping unaccepted fields.
- `*.controller.js`: Extracts `req.user`, `req.params`, `req.query`, `req.headers`, delegates to service, returns `{ success: true, data: ... }`.
- `*.service.js`: Business logic, Mongoose queries, atomic updates, `logAudit()`, and `safeEmit()`.
- `*.model.js`: Mongoose schema, indexes, and `toJSON`/`toObject` privacy transforms.

---

## 4. Authentication & Authorization Architecture

CivicReflex currently has a **hybrid / transitional authentication setup**:

```mermaid
sequenceDiagram
    participant C as "React Client (api.js)"
    participant A as "auth.js Middleware"
    participant R as "requireRole.js"
    participant DB as "MongoDB Users"

    C->>A: "HTTP Request (+ Bearer JWT if present, + x-actor-id / x-actor-role / x-actor-name)"
    alt "Valid Bearer JWT in Authorization header"
        A->>DB: "User.findOne({ userCode: decoded.sub })"
    else "No JWT or Invalid/Expired JWT"
        A->>DB: "Lookup by x-actor-id or active x-actor-role"
        alt "Still not found in DB"
            A->>DB: "Auto-upsert fallback user (defaults to citizen USR-88219)"
        end
    end
    A->>A: "Reject 403 if accountStatus === 'Suspended'"
    A->>R: "Attach req.user and call next()"
    R->>R: "Verify role (admin inherits authority routes)"
```

### Key Details Verified in Source
1. **Backend Auth Endpoints (`server/src/modules/auth/`):**
   - Full JWT lifecycle implemented: `bcryptjs` (`10` salt rounds), short-lived `accessToken` (`15m`), long-lived `refreshToken` (`7d`), SHA-256 `refreshTokenHash` stored on `User`, refresh token rotation with reuse detection (clears session on token reuse), and 5-failure 15-minute account lock (`lockUntil`).
   - Production startup guard (`server/src/config/env.js`): When `NODE_ENV === 'production'`, server startup aborts with `[FATAL]` if `JWT_ACCESS_SECRET` or `JWT_REFRESH_SECRET` is missing or matches known development defaults.
2. **Auth Middleware (`server/src/middleware/auth.js` & `optionalAuth.js`):**
   - `auth.js` first checks `Authorization: Bearer <token>`. However, **if no valid Bearer token is present**, it falls back to `x-actor-id` / `x-actor-role` headers sent by `client/src/lib/api.js` and will even auto-upsert a default user (`USR-88219` citizen or corresponding role account) if not found in MongoDB. This was added to prevent auth errors while frontend `AuthContext` still uses simulated demo logins, and means `auth`-protected routes are currently permissive unless hardened.
3. **RBAC (`server/src/middleware/requireRole.js`):**
   - Checks `allowedRoles.includes(req.user.role)`.
   - Explicitly allows `admin` to access `authority` routes (`isAdminInheritingAuthority`) and any route except those strictly scoped to `field_officer` (`!allowedRoles.includes('field_officer')`).

---

## 5. API Communication Pattern

- **Client HTTP Layer (`client/src/lib/api.js`):**
  - Resolves `API_BASE_URL` from `VITE_API_URL` (default `http://localhost:5000/api`), normalizing trailing slashes and appending `/api` if omitted on an `http(s)://` URL.
  - Attaches `Content-Type: application/json`, `Authorization: Bearer <token>` (if stored in `localStorage`), `x-actor-role` / `x-actor-id` / `x-actor-name` headers from `getStoredActor()`, optional `Idempotency-Key`, and `credentials: 'include'`.
  - Automatically unwraps `{ success: true, data }` responses and throws `ApiClientError(message, status, payload)` on HTTP errors or `success: false`.
  - `fetchAllPaginated()` iterates up to 20 pages (`limit=50` per page) to hydrate full lists in `ReportsContext`.
- **Server Pagination & Projections:**
  - `GET /api/reports` and `GET /api/tickets` support both page-based (`?page=&limit=`, max 50) and Base64 cursor-based (`?cursor=`) pagination, returning `{ items, nextCursor, page, limit, total }` using `.lean()` and field projections (`REPORT_LIST_PROJECTION`, `TICKET_LIST_PROJECTION`).

---

## 6. Socket.IO, Event Emitter, Redis & BullMQ Reality Check

### 6.1 Socket.IO Status
- **Not Implemented:** Neither `client/package.json` nor `server/package.json` includes `socket.io` or `socket.io-client`. There are **no** WebSocket servers, Socket.IO namespaces/rooms, or client socket listeners anywhere in the codebase.
- **What Actually Exists (`server/src/utils/events.js` & `server/src/events/logListeners.js`):**
  - The server uses an in-process Node.js `EventEmitter` wrapped in `safeEmit(name, payload)` so listener errors never crash HTTP requests.
  - `registerLogListeners()` subscribes in `app.js` and logs 4 events to stdout: `report.created`, `report.verified`, `ticket.assigned`, `ticket.statusChanged`.
  - `server/src/workers/notificationsWorker.js` contains only a comment mentioning `"in-app – Stored in DB, surfaced via WebSocket / polling"` as future work.

### 6.2 Redis Integration (`server/src/queues/redisConnection.js`)
- Uses a single shared `ioredis` instance configured with `maxRetriesPerRequest: null` and `enableReadyCheck: false` (required by BullMQ blocking commands).
- Supports two connection modes:
  1. `REDIS_URL` (for cloud Redis such as Render Redis / Upstash; automatically attaches `tls: { rejectUnauthorized: process.env.REDIS_TLS_REJECT_UNAUTHORIZED === 'true' }` when URL starts with `rediss://`).
  2. Local fallback via `REDIS_HOST` (`127.0.0.1`), `REDIS_PORT` (`6379`), `REDIS_PASSWORD`, `REDIS_DB` (`0`).
- **API Safety Without Redis:** `server/src/server.js` pings Redis non-blockingly and catches failures with a console warning. None of `server/src/modules/*` import Redis or queues, so **all Express HTTP endpoints function without Redis**.

### 6.3 BullMQ Background Processing (`server/src/queues/` & `server/src/workers/`)
```mermaid
flowchart LR
    P["Producers (producers.js) - currently uncalled by HTTP services"] -->|enqueue| Q1["classification"]
    P -->|enqueue| Q2["duplicate-detection"]
    P -->|enqueue| Q3["sla (delayed)"]
    P -->|enqueue| Q4["notifications"]

    Q1 --> W1["classificationWorker (stub)"]
    Q2 --> W2["duplicateDetectionWorker (stub)"]
    Q3 --> W3["slaWorker (stub)"]
    Q4 --> W4["notificationsWorker (stub)"]

    W1 & W2 & W3 & W4 -->|"After 5 failed attempts"| DLQ["deadLetterQueue (deadLetter.js)"]
    DLQ -->|"replayDeadLetterJob()"| Q1
```
- **Queues Defined (`queueDefinitions.js`):** `classification`, `duplicate-detection`, `sla`, `notifications` (each configured with `attempts: 5`, exponential backoff `2000ms` base, `removeOnComplete: { age: 86400, count: 1000 }`, `removeOnFail: false`), plus `dead-letter`.
- **Current State:**
  - All 4 worker processors log metadata and return immediately as documented **PLACEHOLDER** implementations (containing `TODO` blocks for ML classification, cosine/Levenshtein duplicate checks, SLA breach escalation, and Email/Push/SMS delivery).
  - None of the `enqueue*` producers (`server/src/queues/producers.js` or `server/src/notifications/index.js`) are currently called by `reports.service.js`, `tickets.service.js`, or any HTTP route; they are only exercised in `server/src/queues/smoke-test.js`.

---

## 7. Image Upload Workflow

CivicReflex does **not** use `multer`, local disk `/uploads`, AWS S3, or Cloudinary. Instead, images are stored inline as compressed Base64 JPEG Data URLs or external `http(s)://` URLs directly in MongoDB string fields (`Report.photoUrl`, `Ticket.inspection.beforePhotoUrl`, `Ticket.inspection.afterPhotoUrl`):

1. **Client Compression (`client/src/lib/imageUtils.js`):**
   - `compressImageFileToDataUrl(file)` reads an image file into an HTML `<canvas>` and iterates downscaling/quality steps (`720px @ 0.72`, `0.54`, `520px @ 0.42`, `380px @ 0.30`) until the Base64 `image/jpeg` data URL length is `<= 60 KB` (`MAX_INLINE_IMAGE_BYTES = 60 * 1024`).
   - Used in `ReportIssuePage.jsx` (citizen evidence) and `OfficerInspectionsPage.jsx` (before/after remediation proof).
   - `validatePhotoValueForApi()` validates either a `data:image/*` string under `60 KB` or a valid `http://` / `https://` URL.
2. **Backend Transport & Storage (`server/src/app.js` & Mongoose Models):**
   - Express parses JSON payloads up to `10mb` (`express.json({ limit: '10mb' })`).
   - `reports.validation.js` and `tickets.validation.js` accept `photoUrl` as an optional trimmed string and persist it on the `Report` or `Ticket` document.
