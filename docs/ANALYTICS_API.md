# CivicReflex — Authority Production Analytics API Specification

All authority analytics endpoints are backed by live MongoDB aggregation pipelines in [analytics.service.js](file:///Users/syashasvi/Antigravity_proj/CivicReflex_FSD/server/src/modules/analytics/analytics.service.js) with zero Redis dependency.

## Authentication & RBAC
- Protected by `auth` + `requireRole('authority', 'admin')` at route layer and `resolveAnalyticsScope()` at service layer.
- `citizen` and `field_officer` roles are rejected with `403 Forbidden`.
- Scoped `authority` users (`department`, `ward`, `corporationId`) are restricted to their authorized scope; cross-scope query parameters return `403 Forbidden`.

## Common Data Accuracy Rules
- **Seed exclusion**: `isSeed: { $ne: true }`.
- **Canonical deduplication**: Canonical metrics exclude duplicate-linked records (`canonicalReportId: null, status: { $ne: 'Duplicate' }` on `Report`; `canonicalTicketNumber: null, currentStatus: { $ne: 'Duplicate' }` on `Ticket`).
- **Rejected records**: `Rejected by Moderation` reports are counted in `rejectedReports` and excluded from active workload (`openReports`, `inProgressReports`, `overdueTickets`).
- **Division by zero**: `resolutionRate` and `slaComplianceRate` return `null` when the denominator is `0`.
- **Resolution time**: Calculated as `(resolvedAt - submissionDate - slaTotalPausedMs) / 3600000` (clamped `>= 0`) only for resolved tickets with valid timestamps (`null` otherwise).

## Endpoints

### 1. `GET /api/authority/analytics/overview`
Query filters: `range` (`7d|30d|90d|custom|all`), `startDate`, `endDate`, `corporationId`, `wardUid`, `ward`, `department`, `category`, `status`.
Response:
```json
{
  "success": true,
  "data": {
    "totalReports": 0,
    "openReports": 0,
    "verifiedReports": 0,
    "inProgressReports": 0,
    "resolvedReports": 0,
    "rejectedReports": 0,
    "duplicateReports": 0,
    "overdueTickets": 0,
    "resolutionRate": null,
    "avgResolutionTimeHours": null
  }
}
```

### 2. `GET /api/authority/analytics/wards`
Groups strictly by globally unique `wardUid` (never bare `wardNumber`). Supports `page` and `limit` pagination.

### 3. `GET /api/authority/analytics/trends`
Supports `range` (`7d|30d|90d|custom`) and `startDate`/`endDate`. Buckets `reportedAt` in **UTC** (`%Y-%m-%d`) and zero-fills missing days.

### 4. `GET /api/authority/analytics/departments`
Groups canonical tickets by `assignedAuthority.department`. Computes `slaCompliant`, `slaBreached`, `slaComplianceRate`, and `avgResolutionTimeHours` using actual `slaBreachedAt`, `escalationLevel`, `slaPausedAt`, `expectedResolutionDate`, and `resolvedAt` fields (paused tickets are not counted as breached while paused).
