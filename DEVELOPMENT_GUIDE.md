# CivicReflex Development Guide

This guide covers setting up, running, testing, debugging, and extending **CivicReflex** consistently with existing codebase conventions.

---

## 1. Prerequisites & Initial Setup

- **Node.js:** v18+ / v20+ (CI workflow uses Node 20 in `.github/workflows/server-tests.yml`)
- **npm:** Included with Node.js
- **MongoDB:** MongoDB Atlas cluster or local `mongod` instance
- **Redis (Optional):** Required only when running the BullMQ worker (`server/worker.js`) or queue scripts. Not required for the Express API or React client.

### Install Dependencies
```bash
cd server && npm install
cd ../client && npm install
```

### Environment Configuration
Create local environment files from templates (never commit `.env` or `.env.local`):
```bash
cp server/.env.example server/.env
cp client/.env.example client/.env.local
```

Key environment variable checklist (set values appropriate for your local machine):
- `server/.env`:
  - `PORT` (e.g., `5000` or `5001` — note that on macOS, AirPlay Receiver often occupies `5000`, so `5001` is commonly used locally)
  - `NODE_ENV=development`
  - `MONGO_URI` (local MongoDB or MongoDB Atlas connection string)
  - `CLIENT_URL=http://localhost:5173`
  - `JWT_ACCESS_SECRET` & `JWT_REFRESH_SECRET` (required to be non-default secrets when `NODE_ENV=production`)
  - Optional Redis settings: `REDIS_URL` (for `redis://` or `rediss://`), or `REDIS_HOST` / `REDIS_PORT` / `REDIS_PASSWORD` / `REDIS_DB`
- `client/.env.local`:
  - `VITE_API_URL=http://localhost:5001/api` (match whatever `PORT` the Express server listens on; default fallback in `client/src/lib/api.js` is `http://localhost:5000/api`)
  - `VITE_USE_MOCK=false` (set to `'true'` only to run standalone UI without backend)

---

## 2. Running the Application

### Development Mode
Run each component in its own terminal:
```bash
# Terminal 1: Backend Express API (nodemon hot reload)
cd server && npm run dev

# Terminal 2: Frontend Vite Dev Server (port 5173)
cd client && npm run dev

# Terminal 3 (Optional): BullMQ Async Worker (requires Redis)
cd server && npm run worker:dev
```

### Production Commands
```bash
# Frontend static bundle (bakes VITE_API_URL at build time)
cd client && VITE_API_URL=https://<api-domain>/api npm run build

# Preview built frontend locally
cd client && npm run preview

# Backend API Server
cd server && NODE_ENV=production npm start

# Backend BullMQ Worker
cd server && NODE_ENV=production npm run worker
```

### Seeding & Admin CLI Utilities (`server/`)
- **Seed Database (non-production only):**
  ```bash
  cd server && npm run seed
  ```
  Refuses execution if `NODE_ENV === 'production'`. Deletes only `isSeed: true` records and inserts wards, departments, categories, settings, seeded users (defined in `server/src/seed/data/mockUsers.js`), and ~300 demo reports/tickets.
- **Bootstrap Admin Account:**
  ```bash
  cd server && npm run create-admin -- --email <email> --name "<name>" --password "<min-8-chars>"
  ```
- **Regenerate Postman Collection:**
  ```bash
  node server/src/scripts/generate-postman.js
  ```
  Writes `server/docs/civicreflex.postman_collection.json`.
- **Import Official GBA & City Corporations Directorate CSVs:**
  ```bash
  cd server && npm run import:directorate -- --dry-run --offline   # Offline CSV analysis
  cd server && npm run import:directorate -- --dry-run             # Read-only DB diff (autoIndex: false, autoCreate: false)
  cd server && npm run import:directorate -- --apply               # Idempotent apply
  ```
- **Backfill Legacy Demo Department Verification Status:**
  ```bash
  cd server && node src/scripts/backfillDepartmentVerification.js --dry-run
  cd server && node src/scripts/backfillDepartmentVerification.js --apply
  ```

---

## 3. Testing, Linting & Verification

### Backend Automated Test Suite (`Jest` + `Supertest` + `MongoMemoryServer`)
```bash
cd server && npm test
```
- Configured in `server/jest.config.js` (`testMatch: ['**/tests/**/*.test.js']`).
- `server/tests/setup.js` enforces an **airtight Atlas safety guard**: it aborts immediately if `process.env.MONGO_URI` contains `mongodb.net`, spinning up an isolated `MongoMemoryServer` instead.
- Covered suites:
  - `server/tests/auth.test.js` — Registration, duplicate email 409, login, suspension, RBAC.
  - `server/tests/reports.test.js` — Server-enforced fields, `Idempotency-Key`, citizen verification 409.
  - `server/tests/tickets.test.js` — Full 5-stage ticket lifecycle, invalid transition 409, officer ownership 403.
  - `server/tests/admin-moderation-audit.test.js` — Moderation decisions, SHA-256 audit chain integrity & tamper detection.
  - `server/tests/directorate-registry.test.js` — Official GBA/City Corporations CSV importer, RBAC, filters, dynamic metrics, and safe deactivation.
  - `server/tests/directorate-dryrun-safety.test.js` — Read-only `connectDB({ autoIndex: false, autoCreate: false })` dry-run safety guards.
  - `server/tests/department-verification-masking.test.js` — Strict positive verification contact/budget masking and safe department backfill.
- **CI:** `.github/workflows/server-tests.yml` runs `npm test` on PRs targeting `develop`, `feature/backend-reports`, and `feature/auth-admin`.

### Additional Standalone Verification Scripts (`server/`)
- `node server/tests/deployment-readiness.js` — Verifies production JWT guard, `REDIS_URL` TLS parsing, CORS origin normalization, and Express router/body parser setup.
- `node server/src/scripts/verify-performance.js` — Runs `.explain('executionStats')` to verify `IXSCAN` index usage on `Report` and `Ticket` queries (falls back to `MongoMemoryServer` if remote DB is unreachable).
- `node server/scripts/e2e-branch2.js` — Self-contained E2E script testing Auth, Admin, Audit, Moderation, and Ticket lifecycles against `server/.env`'s `MONGO_URI` (note: creates and cleans test documents against the configured DB).
- `node server/test-suite-part-b.js` — Live-server script targeting `http://localhost:<PORT>/api`.

### Frontend Linting & Build
```bash
cd client && npm run lint    # Runs oxlint (client/.oxlintrc.json)
cd client && npm run build   # Runs Vite production build + PWA generation
```

---

## 4. Debugging & Logging

- **Backend Structured Logging (`server/src/config/logger.js`):**
  - Uses `pino` + `pino-pretty` when `NODE_ENV !== 'production'` (`LOG_LEVEL`, default `debug` in dev, `info` in production).
  - HTTP route files, `server.js`, and `db.js` also log lifecycle milestones via `console.log`/`console.error` and `EventEmitter` terminal listeners (`server/src/events/logListeners.js`).
- **Health Check:** `GET http://localhost:<PORT>/health` verifies Express is responsive without touching auth or MongoDB queries.
- **Frontend API Diagnostics:** `client/src/lib/api.js` wraps fetch failures in `ApiClientError(message, status, payload)` and surfaces connectivity banners via `LiveDataNotice.jsx` (`isLoading`, `apiError`, `refreshData` from `useReports()`).
- **React Crash Protection:** `ErrorBoundary.jsx` wraps `<Routes>` in `App.jsx` and logs stack traces to `console.error`.

---

## 5. Adding New Modules & Extending the Codebase

### Backend Module Convention (`server/src/modules/<feature>/`)
1. `<feature>.model.js`: Define Mongoose schema, explicit indexes, and `toJSON` transform removing `__v` and mapping `ret.id`.
2. `<feature>.validation.js`: Export Zod schemas (`z.object(...)`).
3. `<feature>.service.js`: Encapsulate all Mongoose queries, throw `ApiError(statusCode, message)` on operational errors, call `logAudit(...)` on state mutations, and emit domain events via `safeEmit(...)`.
4. `<feature>.controller.js`: `try { ... res.status(...).json({ success: true, data }); } catch (err) { next(err); }`.
5. `<feature>.routes.js`: Mount `auth`, `optionalAuth`, `requireRole(...)`, and `validateBody(schema)` middleware, then register the router in `server/src/app.js`.

### Frontend Module Convention (`client/src/`)
1. **Pages:** Place role-specific pages under `client/src/pages/<Role>/`, lazy-import in `client/src/App.jsx`, and wrap privileged routes with `<ProtectedRoute allowedRoles={[...]} />`.
2. **Styling:** Follow the GIGW 2.0 CSS token system (`client/src/styles/variables.css`, `global.css`, `components.css`). **Tailwind CSS is not installed**; use semantic CSS classes (`.portal-container`, `.btn`, `.badge`, `.form-control`, `.grid-2`) or inline styles referencing CSS custom properties (`var(--color-primary-navy)`, etc.).
3. **API & Data Normalization:** Route HTTP calls through `apiRequest()` in `client/src/lib/api.js` and normalize server documents in `client/src/lib/normalizers.js` so dates, `id` vs `reportId`/`_id`, and nested `inspection`/`assignedAuthority` shapes match UI expectations.
4. **Localization:** Wrap user-facing strings with `useTranslation()` (`t('key')`) and add keys to both `client/src/locales/en.json` and `client/src/locales/hi.json`.

---

## 6. Coding Conventions

- **Module Systems:** Backend (`server/`) uses **CommonJS** (`require`/`module.exports`); Frontend (`client/`) uses **ES Modules** (`import`/`export`, `"type": "module"`).
- **Lint Rules (`client/.oxlintrc.json`):** Enforces `react/rules-of-hooks` (`error`) and `react/only-export-components` (`warn`). Note that context files split context object definitions (`authContextInstance.js`, `reportsContextInstance.js`) from provider components to satisfy `only-export-components`.
- **Security Rules:** Strip client-untrusted fields via Zod before passing `req.body` to Mongoose; escape user regex inputs before constructing `new RegExp(...)` (see `escapeRegex` in `reports.service.js`).

---

## 7. Common Errors & Solutions

| Error / Symptom | Root Cause | Solution |
| :--- | :--- | :--- |
| `EADDRINUSE` on port `5000` (macOS) | macOS AirPlay Receiver listens on port 5000 by default, or duplicate Node process running. | Set `PORT=5001` in `server/.env` and `VITE_API_URL=http://localhost:5001/api` in `client/.env.local`, or run `lsof -i :5001` to terminate duplicate Node processes. |
| `[FATAL] Production startup aborted: JWT_ACCESS_SECRET...` | `NODE_ENV=production` with missing or dev-default JWT secret (`server/src/config/env.js`). | Generate and set strong unique `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` environment variables in production. |
| Frontend in production hits `http://localhost:5000/api` | `VITE_API_URL` was not defined at `vite build` time. | Rebuild with `VITE_API_URL=https://<backend-domain>/api npm run build` (or configure env vars in Vercel before triggering build). |
| CORS `Origin ... not allowed by CORS` (`403`) | `CLIENT_URL` on backend does not match deployed frontend origin. | Set `CLIENT_URL` in `server/.env` / Render (supports comma-separated origins, trailing slash normalized). |
| `[Redis] Connection error` logs on API startup | Local Redis not running or `REDIS_URL` missing. | Safe to ignore if not running `worker.js` (Express API works without Redis). For cloud Redis (`rediss://`), ensure `REDIS_URL` and `REDIS_TLS_REJECT_UNAUTHORIZED=false` (if needed) are set. |
| Image upload fails with `Selected image could not be compressed under 60 KB` | `compressImageFileToDataUrl()` (`client/src/lib/imageUtils.js`) caps inline Base64 data URLs at `60 KB`. | Choose a less complex image or provide an external `http(s)://` image URL. |
| `npm test` hangs or fails in offline environments | `MongoMemoryServer` downloads the MongoDB binary on first run if not cached locally. | Ensure internet access or pre-cache the `mongodb-memory-server` binary before running `npm test`. |
| Vercel page refresh returns `404` on `/track` or `/admin` | Static host lacks SPA fallback rewrite. | Ensure `client/vercel.json` (`rewrites: [{ source: "/(.*)", destination: "/" }]`) is present and deployed with Root Directory = `client`. |


---

## Proxy, Cookie & Object Storage Configuration

- Set `TRUST_PROXY=1` behind single-hop reverse proxies (e.g. Render).
- For Safari ITP compatibility, prefer same-site domain topology (`COOKIE_SAME_SITE=lax`, `COOKIE_SECURE=true`, `COOKIE_DOMAIN=.example.com`) or frontend `/api` reverse-proxying.
- Configure `STORAGE_PROVIDER=s3` with `STORAGE_BUCKET`, `STORAGE_REGION`, `STORAGE_ENDPOINT`, `STORAGE_ACCESS_KEY_ID`, and `STORAGE_SECRET_ACCESS_KEY` for signed object-storage uploads (`POST /api/media/presign-upload`).
