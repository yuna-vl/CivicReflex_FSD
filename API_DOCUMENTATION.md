# CivicReflex API Documentation

All API routes are mounted in `server/src/app.js`. Every controller follows a standardized JSON envelope unless noted otherwise (e.g., CSV export).

**Base URL (Local Default):** `http://localhost:5000` (API prefix `/api`)

---

## 1. Global Middleware, Response Envelope & Error Handling

### Middleware Stack (`server/src/app.js`)
1. `compression()` — Compresses JSON/text responses.
2. `generalLimiter` — `200` requests / `15 minutes` / IP (disabled when `NODE_ENV === 'test'`).
3. `helmet()` — Security response headers.
4. `cors()` — Allows origins listed in `CLIENT_URL` (comma-separated, normalized without trailing slashes), `http://localhost:5173`, `http://localhost:5174`, `http://127.0.0.1:5173`, `http://127.0.0.1:5174`, and requests with no `Origin` header. Rejects disallowed origins with HTTP `403`.
5. `express.json({ limit: '10mb' })` & `express.urlencoded({ extended: true, limit: '10mb' })`.

### Standard Response Envelopes
**Success:**
```json
{
  "success": true,
  "data": { ... }
}
```
*(Exceptions: `POST /api/auth/logout` and `POST /api/auth/change-password` return `{ "success": true, "message": "..." }`; `GET /api/admin/audit-logs?format=csv` returns raw `text/csv`.)*

**Error (`server/src/middleware/errorHandler.js`):**
```json
{
  "success": false,
  "error": {
    "message": "Human-readable error description"
  }
}
```

| Error Condition | HTTP Status | Source |
| :--- | :--- | :--- |
| Zod validation failure (`ZodError`) | `400` | `validateBody(schema)` + `errorHandler.js` (`path: message` joined) |
| Mongoose `ValidationError` / `CastError` | `400` | `errorHandler.js` |
| Invalid credentials / JWT / missing user | `401` | `auth.service.js`, `requireRole.js`, `tickets.controller.js`, `reports.controller.js` |
| Forbidden role / ownership / suspended / CORS | `403` | `requireRole.js`, `auth.js`, `tickets.service.js`, `app.js` |
| Resource or route not found | `404` | Services & catch-all 404 handler in `app.js` |
| Duplicate unique field (`code === 11000`), duplicate verify, invalid status transition, concurrency lock mismatch | `409` | `errorHandler.js`, `auth.service.js`, `reports.service.js`, `tickets.service.js`, `admin.service.js` |
| Account locked (5 failed logins) | `423` | `auth.service.js` |
| Rate limit exceeded | `429` | `express-rate-limit` |
| Unhandled exception | `500` | `errorHandler.js` |

### Authentication & RBAC Middleware Behavior
- **`auth` (`server/src/middleware/auth.js`):**
  1. Checks `Authorization: Bearer <accessToken>` (`decoded.sub` -> `userCode`, or `decoded.id` -> `_id`).
  2. **Important Current Fallback:** If no valid JWT is provided, `auth.js` resolves `x-actor-id` or `x-actor-role` headers, and if still unresolved, auto-provisions/upserts a default user in MongoDB (defaulting to `citizen` `USR-88219`). Rejects `403` if `user.accountStatus === 'Suspended'`.
- **`optionalAuth` (`server/src/middleware/optionalAuth.js`):**
  - Attaches `req.user` if Bearer JWT or `x-actor-id` / `x-actor-role` matches a non-suspended user; otherwise continues without `req.user`.
- **`requireRole(...allowedRoles)` (`server/src/middleware/requireRole.js`):**
  - Requires `req.user` (`401` otherwise).
  - Allows direct role match, `admin` on `authority` routes, and `admin` on non-`field_officer` routes.

---

## 2. Health Check

### `GET /health`
- **Access:** Public
- **Response (`200 OK`):**
```json
{
  "success": true,
  "data": {
    "status": "ok"
  }
}
```

---

## 3. Authentication API (`/api/auth`)

Routes: `server/src/modules/auth/auth.routes.js` | Controller: `auth.controller.js` | Validation: `auth.validation.js`

### `POST /api/auth/register`
- **Access:** Public
- **Validation (`registerSchema`):**
  - `name` (string, required, trimmed, min 1)
  - `email` (string, valid email, required)
  - `password` (string, min 8 chars, required)
  - `phone` (string, optional)
  - `ward` (string, optional)
- **Behavior:** Forces `role: 'citizen'`, generates `USR-<seq>` via `nextSequence('users', 1001)`, hashes password with `bcryptjs` (10 rounds), writes `USER_REGISTERED` audit log.
- **Responses:** `201 Created` (`User` JSON without hashes), `400 Bad Request`, `409 Conflict` (`Email is already registered`).

### `POST /api/auth/login`
- **Access:** Public
- **Rate Limit:** `loginLimiter` (`10` attempts / `15 minutes` / IP, skipped in `NODE_ENV === 'test'`).
- **Validation (`loginSchema`):** `email` (valid email), `password` (min 1).
- **Behavior:** Checks `lockUntil` (locks for 15 min after 5 failed attempts), verifies bcrypt hash, verifies `accountStatus !== 'Suspended'`, signs `accessToken` + `refreshToken`, persists SHA-256 `refreshTokenHash`, logs `LOGIN_SUCCESS` or `LOGIN_FAILED`.
- **Responses:** `200 OK` `{ success: true, data: { accessToken, refreshToken, user } }`, `401 Unauthorized`, `403 Forbidden` (suspended), `423 Locked`.

### `POST /api/auth/refresh`
- **Access:** Public
- **Validation (`refreshSchema`):** `refreshToken` (string, required).
- **Behavior:** Verifies refresh JWT, compares SHA-256 hash against `user.refreshTokenHash`. If mismatched (reuse detection), clears `refreshTokenHash` and returns `401`. Otherwise rotates both `accessToken` and `refreshToken`.
- **Responses:** `200 OK` `{ success: true, data: { accessToken, refreshToken, user } }`, `401 Unauthorized`, `403 Forbidden`.

### `POST /api/auth/logout`
- **Access:** `auth`
- **Behavior:** Unsets `refreshTokenHash` on `req.user`.
- **Response (`200 OK`):** `{ "success": true, "message": "Logged out successfully" }`

### `GET /api/auth/me`
- **Access:** `auth`
- **Response (`200 OK`):** `{ "success": true, "data": <req.user> }`

### `POST /api/auth/change-password`
- **Access:** `auth`
- **Validation (`changePasswordSchema`):** `currentPassword` (min 1), `newPassword` (min 8).
- **Behavior:** Verifies `currentPassword`, updates `passwordHash`, clears `refreshTokenHash` (forces re-login), logs `PASSWORD_CHANGED` audit entry.
- **Responses:** `200 OK` `{ "success": true, "message": "Password updated successfully" }`, `400 Bad Request`, `404 Not Found`.

---

## 4. Public Categories & Departments APIs

### `GET /api/categories`
- **File:** `server/src/modules/categories/categories.routes.js`
- **Access:** Public
- **Behavior:** Calls `adminService.getCategories(false)` returning `Category` documents where `status === 'Active'`, sorted by `name` ascending.
- **Response (`200 OK`):** `{ "success": true, "data": [ ...categories ] }`

### `GET /api/departments`
- **File:** `server/src/modules/departments/departments.routes.js`, `departments.controller.js`, `departments.service.js`
- **Access:** Public
- **Query Params:** `q` (search name/code/corporation/description), `administrativeScope`, `verificationStatus`, `includeInactive` (`'true'` to include deactivated), `page`, `limit`.
- **Behavior:** Returns active `Department` documents sorted by `name` ascending, enriched with live MongoDB-aggregated `engineersCount`, `activeCases`, `slaEligibleCases`, and `slaComplianceRate` (`null` if 0 eligible). Applies strict positive verification masking: `nodalOfficer`, `nodalOfficerDetails`, `contactEmail`, `budgetAllocation`, and `budgetAllocated` are returned **only** when `verificationStatus === 'verified'` (otherwise `null`).
- **Response (`200 OK`):** `{ "success": true, "data": [ ...departments ] }`

### `GET /api/departments/:code`
- **Access:** Public
- **Behavior:** Looks up department by `code.toUpperCase()` with live operational metrics and positive verification masking.
- **Responses:** `200 OK`, `404 Not Found`.

### `POST /api/departments`
- **Access:** `auth`, `requireRole('admin')`
- **Validation (`createDepartmentSchema`):** `name` (required), `code` (required, uppercased), `description`, `administrativeScope` (`'GBA' | 'City Corporation' | 'CivicReflex Operational'`), `corporationName`, `parentAuthority`, `applicableZones[]`, `officialWebsite`, `contactEmail`, `departmentContact`, `budgetAllocation`, `source`, `verificationStatus`.
- **Responses:** `201 Created`, `400 Bad Request`, `403 Forbidden`, `409 Conflict`.

---

## 5. Reports API (`/api/reports`)

Routes: `server/src/modules/reports/reports.routes.js` | Controller: `reports.controller.js` | Validation: `reports.validation.js`

### `POST /api/reports`
- **Access:** `auth`
- **Headers:** `Idempotency-Key` (optional string; prevents duplicate creation if retried).
- **Validation (`createReportSchema`):**
  - Required: `title` (string, min 1), `category` (string, min 1), `description` (string, min 1), `wardNumber` (string, min 1)
  - Optional: `type` (`'issue' | 'experience'`), `subcategory`, `location`, `zone`, `landmark`, `photoUrl` (URL or compressed Base64 data URL), `severity` (`'Low' | 'Medium' | 'High' | 'Critical'`), `timeOfDay`, `isAnonymous` (boolean), `latitude` (`-90..90`), `longitude` (`-180..180`).
  - *(Note: System fields such as `status`, `upvotes`, `verifiedCount` are stripped by Zod.)*
- **Behavior:**
  - If `Category` collection is non-empty, validates that `category` exists with `status: 'Active'` (`400` otherwise).
  - Checks `idempotencyKey`; if found, returns `{ success: true, data: existingReport }` with HTTP `200`.
  - Generates `REP-<year>-<seq>` and `CR-<year>-<seq>` atomically via `nextSequence()`, computes `slaTargetDate`, builds GeoJSON `geo.coordinates = [longitude, latitude]`, saves `Report` (`status: 'Reported'`), and saves linked 6-stage `Ticket` (rolling back the `Report` if ticket creation fails).
  - Writes `GRIEVANCE_LODGED` audit entry and emits `report.created`.
- **Responses:** `201 Created` (new), `200 OK` (idempotent replay), `400 Bad Request`.

### `GET /api/reports`
- **Access:** `optionalAuth` (if `req.user.role` is `'authority'` or `'admin'`, returns unblurred anonymous coordinates & creator; otherwise blurs/redacts anonymous experience reports).
- **Query Parameters:**
  - `wardNumber`, `type`, `category`, `status`, `timeOfDay`
  - `search` — Case-insensitive escaped regex across `title` and `description`
  - `bbox` — `"west,south,east,north"` validated by `parseBbox()` (`$geoWithin` `$geometry` Polygon query; returns `400` if invalid)
  - `cursor` — Base64 `<reportedAtIso>|<objectId>` cursor
  - `page` (default `1`), `limit` (default `20`, capped at `50`)
- **Response (`200 OK`):** `{ success: true, data: { items, nextCursor, page, limit, total } }`

### `GET /api/reports/:id`
- **Access:** `optionalAuth` (`isAuthority` unblurs `toJSON` output).
- **Params:** `id` matches `Report.reportId` (e.g., `REP-2026-1001`).
- **Responses:** `200 OK`, `404 Not Found`.

### `POST /api/reports/:id/verify`
- **Access:** `auth`
- **Behavior:** Atomically adds `req.user.userCode` to `verifiedBy` and increments `verifiedCount` by 1 if not already present (`verifiedBy: { $ne: userId }`), pushes an `actionsTaken` entry, emits `report.verified`. *(Note: `verifyReportSchema` exists in `reports.validation.js` but is not attached to the route; `reports.controller.js` reads `req.user.userCode` directly.)*
- **Responses:** `200 OK`, `404 Not Found`, `409 Conflict` (`You have already verified this report`).

### `POST /api/reports/:id/flag`
- **Access:** `auth`
- **Request Body:** `{ "reason": "string (required, non-empty)" }`
- **Behavior:** Sets `isFlagged: true`, `flagReason`, `moderationStatus: 'Pending'`, and appends `{ action: 'flagged', by, reason, at }` to `moderationHistory`.
- **Responses:** `200 OK`, `400 Bad Request` (missing reason), `404 Not Found`.

---

## 6. Tickets API (`/api/tickets`)

Routes: `server/src/modules/tickets/tickets.routes.js` | Controller: `tickets.controller.js` | Validation: `tickets.validation.js`

### `GET /api/tickets`
- **Access:** `auth`
- **RBAC:**
  - `citizen` -> `403 Forbidden`
  - `field_officer` -> automatically scopes filter to `assignedOfficerId = req.user.userCode`
  - `authority` / `admin` -> sees all tickets
- **Query Parameters:** `currentStatus`, `ward`, `category`, `assignedOfficerId`, `cursor`, `page` (default `1`), `limit` (default `20`, max `50`).
- **Response (`200 OK`):** `{ success: true, data: { items, nextCursor, page, limit, total } }`

### `GET /api/tickets/:ticketNumber`
- **Access:** Public
- **Params:** `ticketNumber` (case-insensitive, uppercased before lookup, e.g., `CR-2026-9001`).
- **Responses:** `200 OK` (full `Ticket` document including `timeline` and `inspection`), `404 Not Found`.

### `POST /api/tickets/:ticketNumber/assign`
- **Access:** `auth`, `requireRole('authority', 'admin')`
- **Validation (`assignTicketSchema`):**
  - Required: `department`, `officerId`, `officerName`
  - Optional: `designation`, `contact`, `priority` (`'Low' | 'Medium' | 'High' | 'Critical'`), `directives`
- **Behavior:** Allowed only when `currentStatus` is one of `['Reported', 'Verified', 'Under Review', 'Escalated', 'Reopened - Under Investigation', 'Assigned']` (`409` otherwise). Sets `assignedOfficerId`, `assignedAuthority`, recalculates SLA deadline if `priority` provided, mirrors to linked `Report`s, transitions to `Assigned` (or records reassignment if already `Assigned`), emits `ticket.assigned`, and logs `TICKET_ASSIGNED`.
- **Responses:** `200 OK`, `400 Bad Request`, `403 Forbidden`, `404 Not Found`, `409 Conflict`.

### `PATCH /api/tickets/:ticketNumber/status`
- **Access:** `auth`
- **Validation (`updateStatusSchema`):** `status` (enum `REPORT_STATUSES`), `note` (optional string).
- **Behavior:** Checks `checkTransition(currentStatus, newStatus, actor.role)` (`src/constants/ticketTransitions.js`). Returns `409` for invalid lifecycle transitions, `403` if role is unauthorized or if a `field_officer` does not match `ticket.assignedOfficerId`. Uses optimistic locking (`findOneAndUpdate({ ticketNumber, currentStatus })`), updates `timeline`, mirrors status to linked `Report`s, logs `STATUS_CHANGED`, and emits `ticket.statusChanged`.
- **Responses:** `200 OK`, `400 Bad Request`, `403 Forbidden`, `404 Not Found`, `409 Conflict`.

### `POST /api/tickets/:ticketNumber/inspection`
- **Access:** `auth`, `requireRole('field_officer')` (and caller `userCode` must match `ticket.assignedOfficerId`, else `403`).
- **Validation (`inspectionActionSchema`):**
  - `action`: `'start_inspection' | 'submit_remarks' | 'mark_in_progress' | 'upload_before_photo' | 'upload_after_photo' | 'submit_completion'`
  - Optional: `remarks`, `photoUrl`, `note`
- **Action State Rules:**
  - `start_inspection`: Requires `currentStatus === 'Assigned'`; sets `inspection.startedAt` and marks `Field Inspection` stage completed.
  - `submit_remarks`: Requires `inspection.startedAt` (`409` otherwise) and non-empty `remarks` (`400`).
  - `mark_in_progress`: Requires `inspection.startedAt` and `currentStatus === 'Assigned'`; transitions to `In Progress`.
  - `upload_before_photo`: Requires non-empty `photoUrl`; sets `inspection.beforePhotoUrl`.
  - `upload_after_photo`: Requires non-empty `photoUrl` and `currentStatus === 'In Progress'`; sets `inspection.afterPhotoUrl`.
  - `submit_completion`: Requires `inspection.afterPhotoUrl` and `currentStatus === 'In Progress'`; sets `completionNote` + `completedAt` and transitions to `Resolved`.
- **Responses:** `200 OK`, `400 Bad Request`, `403 Forbidden`, `404 Not Found`, `409 Conflict`.

### `POST /api/tickets/:ticketNumber/confirm`
- **Access:** `auth`, `requireRole('citizen')` (caller `userCode` must match `ticket.createdBy` when set, else `403`).
- **Validation (`confirmTicketSchema`):** `decision` (`'confirm' | 'dispute'`), `comment` (required if `decision === 'dispute'`).
- **Behavior:** Requires `currentStatus === 'Resolved'` (`409` otherwise). `'confirm'` -> `'Citizen-Confirmed'`; `'dispute'` -> `'Reopened - Under Investigation'` (resets `Verification` and `Closure` timeline stages).
- **Responses:** `200 OK`, `400 Bad Request`, `403 Forbidden`, `404 Not Found`, `409 Conflict`.

---

## 7. Admin Governance API (`/api/admin`)

Routes: `server/src/modules/admin/admin.routes.js` | Controller: `admin.controller.js` | Validation: `admin.validation.js`  
**Global Route Middleware:** `router.use(auth, requireRole('admin'))` — Every endpoint below requires `admin` role (`403` for other roles).

### User Governance
| Method & Path | Query / Body | Description |
| :--- | :--- | :--- |
| `GET /api/admin/users` | Query: `role`, `accountStatus`, `q`, `sort` (`memberSince` or `name`), `page`, `limit` (max 100) | Paginated user directory search (`{ items, page, limit, total }`). |
| `POST /api/admin/users` | Body (`createUserSchema`): `name`, `email`, `password` (min 8), optional `role`, `designation`, `department`, `ward`, `phone`, `badgeNumber` | Creates user with `USR-<seq>`, returns `201`. Logs `USER_CREATED`. |
| `PATCH /api/admin/users/:id/suspend` | Params: `id` (`userCode` or Mongo `_id`); Body: `{ reason }` (required) | Sets `accountStatus: 'Suspended'`, clears `refreshTokenHash`. Blocks self-suspension (`400`). Logs `USER_SUSPENDED`. |
| `PATCH /api/admin/users/:id/reinstate` | Params: `id` (`userCode` or Mongo `_id`) | Restores `accountStatus: 'Active'`, clears `suspensionReason`. Logs `USER_REINSTATED`. |

### Forensic Audit Logs
| Method & Path | Query | Description |
| :--- | :--- | :--- |
| `GET /api/admin/audit-logs` | `role`, `action`, `q`, `page`, `limit` (max 100), `format` (`csv` optional) | Returns paginated audit entries, or streams `audit-logs.csv` attachment when `format=csv`. |
| `GET /api/admin/audit-logs/verify` | *(none)* | Recomputes SHA-256 hash chain from genesis (`64 * '0'`). Returns `{ status: 'intact', count }` or `{ status: 'broken', brokenAuditId, index, reason }`. |

### Content Moderation
| Method & Path | Query / Body | Description |
| :--- | :--- | :--- |
| `GET /api/admin/moderation` | Query: `view` (`'queue'` default, or `'history'`) | Lists flagged/pending reports (`queue`) or previously moderated reports (`history`). |
| `POST /api/admin/moderation/:reportId/decision` | Body (`moderationDecisionSchema`): `action` (`'approve' \| 'reject' \| 'duplicate' \| 'clarify' \| 'escalate'`), `reason` (required for `reject`/`clarify`/`escalate`), `duplicateOf` (required for `duplicate`) | Updates `Report.status` & `moderationStatus`, mirrors to linked `Ticket`, logs `REPORT_MODERATED`. |

### Municipal Wards, Departments, Categories & Settings
| Method & Path | Query / Body | Description |
| :--- | :--- | :--- |
| `GET /api/admin/wards` | *(none)* | Lists all `Ward` docs enriched via `Ticket.aggregate` (`totalGrievances`, `resolvedGrievances`, `resolutionRate`). |
| `POST /api/admin/wards` | Body (`wardSchema`): `wardNumber`, `wardName`, `zone`, optional `assignedAuthority`, `fieldOfficers[]`, `status` | Creates ward (`201`, or `409` if `wardNumber` exists). |
| `PATCH /api/admin/wards/:wardNumber` | Body (`updateWardSchema`): `wardName`, `zone`, `assignedAuthority`, `fieldOfficers[]`, `status` | Updates ward (`404` if missing). |
| `PATCH /api/admin/departments/:code` | Params (`departmentCodeParamSchema`); Body (`updateDepartmentSchema`): `name`, `description`, `administrativeScope`, `corporationName`, `parentAuthority`, `officialWebsite`, `nodalOfficer`, `nodalOfficerId`, `budgetAllocated`, `budgetAllocation`, `contactEmail`, `departmentContact`, `verificationStatus`, `isActive` | Updates department by uppercase `code`, logs `DEPARTMENT_UPDATED`, returns masked/metrics-enriched response (`404` if missing). |
| `DELETE /api/admin/departments/:code` | Params (`departmentCodeParamSchema`) | Safely deactivates department (`isActive: false`, `deactivatedAt`) without deleting or orphaning linked `Report`, `Ticket`, or `Category` records; logs `DEPARTMENT_DEACTIVATED`. |
| `GET /api/admin/directorate/officers` | Query: `administrativeLevel`, `corporation`, `zone`, `departmentId`, `verificationState`, `hasConflict`, `q`, `page`, `limit` | Paginated list of official GBA & City Corporation `GovernmentOfficer` records with their `OfficerAssignment`s, facets, and last import summary. |
| `GET /api/admin/directorate/officers/:officerUid` | Params: `officerUid` | Detailed officer view including source provenance, assignments, data-quality flags, and conflict peers. |
| `PATCH /api/admin/directorate/officers/:officerUid/verify` | Body (`verifyOfficerSchema`): `verificationState`, `verificationStatus` | Marks officer `manuallyVerified: true`, sets `lastVerifiedAt`, and logs `DIRECTORATE_OFFICER_VERIFIED`. |
| `PATCH /api/admin/directorate/assignments/:assignmentKey/department` | Body (`linkAssignmentSchema`): `departmentId` (`ObjectId` or `null`) | Explicitly links or unlinks an `OfficerAssignment` to a `Department` (`manuallyVerified: true`), logging `DIRECTORATE_ASSIGNMENT_LINKED`/`UNLINKED`. |
| `GET /api/admin/directorate/import-logs` | *(none)* | Lists up to 20 recent `DirectorateImportLog` entries. |
| `POST /api/admin/directorate/import` | Body (`importDirectorateSchema`): `mode` (`'dry-run'` default, or `'apply'`) | Executes the idempotent GBA/City Corporations CSV importer in dry-run or apply mode. |
| `GET /api/admin/categories` | *(none)* | Lists all categories (both `Active` and `Inactive`). |
| `POST /api/admin/categories` | Body (`categorySchema`): `name`, `department`, optional `defaultPriority`, `defaultSlaHours`, `status`, `description` | Creates category (`201`, or `409` if duplicate `name`). |
| `PATCH /api/admin/categories/:id` | Params: Mongo `_id`; Body (`updateCategorySchema`) | Updates category (`404` if missing). |
| `GET /api/admin/settings` | *(none)* | Fetches singleton `Settings` doc (auto-creating default if absent) and refreshes in-memory SLA cache. |
| `PUT /api/admin/settings` | Body (`settingsSchema`): identity, SLA hours, auto-escalation, geo radius, spam/alert toggles | Updates singleton `Settings`, refreshes SLA cache, logs `SETTINGS_UPDATED`. |
| `GET /api/admin/overview` | *(none)* | Aggregates counts for users by role, reports, tickets by status, pending moderation, wards, and departments. |


---

## Foundation Gap Endpoints (Public Stats, Live Blind Spots, Signed Media)

- `GET /api/reports/public-stats` — Public endpoint returning authoritative MongoDB counts (`totalReports`, `resolvedReports`, `pendingReports`, `blindSpotReports`, `resolutionRate`, `avgResolutionHours`, `slaTargets`) excluding seed, duplicate, and rejected records.
- `GET /api/authority/analytics/blind-spots` — Authority/Admin-only endpoint returning live geospatial blind-spot clusters scoped by `corporationId`, `wardUid`, `category`, `range`, and `minCount`.
- `POST /api/reports/:id/flag` — Authenticated citizen flagging endpoint (`{ reason }`); prevents duplicate flags per user (`409 Conflict`), logs `REPORT_FLAGGED` in `AuditLog`, and never alters `verifiedCount` or `status`.
- `POST /api/media/presign-upload` — Authenticated endpoint validating MIME type, size, and optional magic-byte header before returning an AWS SigV4 presigned `PUT` URL and `MediaAsset` key.
- `GET /api/media/:key` — Authenticated endpoint enforcing `MediaAsset` ownership or `authority`/`admin`/`officer` role before issuing a presigned `GET` URL.
