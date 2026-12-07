# CivicReflex MongoDB Database Schema

CivicReflex uses **MongoDB** via **Mongoose (`^8.10.1`)**. Connection lifecycle is managed by `server/src/config/db.js`, which reuses an open Mongoose connection (`readyState === 1`) and validates `MONGO_URI`.

---

## 1. Collections & Entity Relationships

Rather than MongoDB `ObjectId` foreign keys (`ref`), CivicReflex links collections using **human-readable string identifiers** (`userCode`, `reportId`, `ticketNumber`, `wardNumber`, `department` name/code):

```mermaid
erDiagram
    User ||--o{ Report : "createdBy -> userCode"
    User ||--o{ Ticket : "assignedOfficerId -> userCode"
    Report }o--|| Ticket : "ticketNumber <-> reportIds[]"
    Ward ||--o{ Ticket : "wardNumber <-> ward"
    Department ||--o{ Category : "name <-> department"
    AuditLog }o--|| User : "relatedRecord / user"
    AuditLog }o--|| Report : "relatedRecord -> reportId"
    AuditLog }o--|| Ticket : "relatedRecord -> ticketNumber"
```

---

## 2. Mongoose Models

### 2.1 `User` (`server/src/modules/users/user.model.js`)
Collection: `users` | `timestamps: true`

| Field | Type | Required / Unique | Constraints / Defaults |
| :--- | :--- | :--- | :--- |
| `userCode` | `String` | Required, Unique | Trimmed (e.g., `USR-1001`, `USR-88219`, `OFF-PWD-014`, `AUTH-EXEC-001`, `ADM-SYS-001`) |
| `name` | `String` | Required | Trimmed |
| `email` | `String` | Required, Unique | Lowercase, trimmed |
| `passwordHash` | `String` | Required | `select: false` (excluded from queries unless `.select('+passwordHash')`) |
| `role` | `String` | — | Enum `['citizen', 'authority', 'field_officer', 'admin']`, default `'citizen'` |
| `designation` | `String` | — | Trimmed |
| `department` | `String` | — | Trimmed |
| `ward` | `String` | — | Trimmed |
| `phone` | `String` | — | Trimmed |
| `badgeNumber` | `String` | — | Trimmed |
| `memberSince` | `Date` | — | Default `Date.now` |
| `accountStatus` | `String` | — | Enum `['Active', 'Suspended']`, default `'Active'` |
| `suspensionReason` | `String` | — | Trimmed |
| `trustScore` | `Number` | — | Default `0` |
| `refreshTokenHash` | `String` | — | `select: false` (SHA-256 hex digest) |
| `failedLoginAttempts` | `Number` | — | Default `0` (locks after 5 attempts) |
| `lockUntil` | `Date` | — | 15-minute lockout timestamp |
| `isSeed` | `Boolean` | — | Default `false` |

- **Indexes:**
  - `userCode: 1` (unique)
  - `email: 1` (unique)
  - `{ role: 1, accountStatus: 1 }`
  - Text index: `{ name: 'text', email: 'text', phone: 'text', ward: 'text', userCode: 'text' }`
- **Serialization (`toJSON` & `toObject`):** Sets `ret.id = ret.userCode`; deletes `passwordHash`, `refreshTokenHash`, `__v`.

---

### 2.2 `Report` (`server/src/modules/reports/report.model.js`)
Collection: `reports` | `timestamps: true`

| Field | Type | Required / Unique | Constraints / Defaults |
| :--- | :--- | :--- | :--- |
| `reportId` | `String` | Required, Unique | Trimmed (`REP-<year>-<seq>`, starting at `1001`) |
| `ticketNumber` | `String` | — | Trimmed (`CR-<year>-<seq>`, starting at `9001`) |
| `type` | `String` | — | Enum `['issue', 'experience']`, default `'issue'` |
| `title` | `String` | Required | Trimmed |
| `category` | `String` | Required | Trimmed |
| `subcategory` | `String` | — | Trimmed |
| `description` | `String` | Required | Trimmed |
| `location` | `String` | — | Trimmed |
| `zone` | `String` | — | Trimmed |
| `wardNumber` | `String` | Required | Trimmed (e.g., `'Ward 14'`) |
| `landmark` | `String` | — | Trimmed |
| `geo` | `pointSchema` (`_id: false`) | Optional | `{ type: 'Point', coordinates: [longitude, latitude] }` |
| `photoUrl` | `String` | — | Trimmed (URL or compressed Base64 `data:image/*`) |
| `status` | `String` | — | Enum `REPORT_STATUSES` (`statuses.js`), default `'Reported'` |
| `severity` | `String` | — | Enum `['Low', 'Medium', 'High', 'Critical']`, default `'Medium'` |
| `upvotes` | `Number` | — | Default `0` |
| `verifiedCount` | `Number` | — | Default `0` |
| `verifiedBy` | `[String]` | — | Default `[]` (array of `userCode`s for duplicate vote prevention) |
| `isAnonymous` | `Boolean` | — | Default `false` |
| `timeOfDay` | `String` | — | Trimmed |
| `reportedAt` | `Date` | — | Default `Date.now` |
| `actionsTaken` | `[actionTakenSchema]` (`_id: false`) | — | `[{ timestamp: Date, action: String (required) }]`, default `[]` |
| `assignedDepartment` | `String` | — | Trimmed |
| `assignedOfficer` | `String` | — | Trimmed |
| `slaTargetDate` | `Date` | — | Calculated from severity (`sla.js`) |
| `createdBy` | `String` | — | Trimmed (`User.userCode`) |
| `isFlagged` | `Boolean` | — | Default `false` |
| `flagReason` | `String` | — | Trimmed |
| `moderationStatus` | `String` | — | Enum `['None', 'Pending', 'Approved', 'Rejected', 'Duplicate', 'Clarification Requested', 'Escalated']`, default `'None'` |
| `moderationHistory` | `[SubSchema]` (`_id: false`) | — | `[{ action (req), by (req), reason, duplicateOf, at (Date.now) }]`, default `[]` |
| `idempotencyKey` | `String` | Sparse Unique | Trimmed |
| `isSeed` | `Boolean` | — | Default `false` |

- **Canonical `REPORT_STATUSES` (`server/src/constants/statuses.js`):**
  `'Reported'`, `'Verified'`, `'Under Review'`, `'Assigned'`, `'In Progress'`, `'Resolved'`, `'Citizen-Confirmed'`, `'Reopened - Under Investigation'`, `'Escalated'`, `'Rejected by Moderation'`, `'Duplicate'`, `'Clarification Requested'`.
- **Indexes:**
  - `reportId: 1` (unique)
  - `{ geo: '2dsphere' }` — Geospatial bounding-box (`$geoWithin`) queries
  - `{ wardNumber: 1, status: 1, reportedAt: -1, _id: -1 }` — Filtered listing + cursor pagination
  - `{ reportedAt: -1, _id: -1 }` — Chronological listing + cursor pagination
  - `{ idempotencyKey: 1 }` (`unique: true, sparse: true`) — Prevents duplicate submissions
- **Privacy Serialization (`toJSON` & `toObject`):**
  - Sets `ret.id = ret.reportId`, deletes `__v`.
  - Unless `options.isAuthority === true`: deletes `idempotencyKey` and `verifiedBy`; if `isAnonymous === true`, deletes `createdBy` and rounds `geo.coordinates` to 2 decimal places (`Math.round(c * 100) / 100`).
  - Note: In `reports.service.js` `getReports()`, `.lean()` queries manually apply redaction when `!isAuthority && item.type === 'experience' && item.isAnonymous` (sets `createdBy = '[Protected]'` and rounds `geo.coordinates`).

---

### 2.3 `Ticket` (`server/src/modules/tickets/ticket.model.js`)
Collection: `tickets` | `timestamps: true`

| Field | Type | Required / Unique | Constraints / Defaults |
| :--- | :--- | :--- | :--- |
| `ticketNumber` | `String` | Required, Unique | Trimmed (`CR-<year>-<seq>`, starting at `9001`) |
| `reportIds` | `[String]` | — | Default `[]` (`Report.reportId` strings) |
| `source` | `String` | — | Enum `['manual', 'auto-escalated']`, default `'manual'` |
| `currentStatus` | `String` | — | Enum `REPORT_STATUSES`, default `'Reported'` |
| `urgencyLevel` | `String` | — | Enum `['Low', 'Medium', 'High', 'Critical']`, default `'Medium'` |
| `ward` | `String` | Required | Trimmed |
| `category` | `String` | Required | Trimmed |
| `issueType` | `String` | — | Trimmed |
| `subject` | `String` | Required | Trimmed |
| `address` | `String` | — | Trimmed |
| `submissionDate` | `Date` | — | Default `Date.now` |
| `expectedResolutionDate` | `Date` | — | Calculated SLA deadline |
| `assignedOfficerId` | `String` | — | Trimmed, default `null` (`User.userCode`) |
| `assignedAuthority` | `assignedAuthoritySchema` (`_id: false`) | — | `{ name, designation, department, contact }` |
| `inspection` | `inspectionSchema` (`_id: false`) | — | `{ startedAt, remarks, beforePhotoUrl, afterPhotoUrl, completionNote, completedAt }` (all default `null`) |
| `priorityScore` | `Number` | — | Default `0` |
| `createdBy` | `String` | — | Trimmed (`User.userCode`) |
| `timeline` | `[timelineStageSchema]` (`_id: false`) | — | `[{ stage (req), title (req), description, date (null), completed (false), officer (null) }]` (6 standard stages initialized in `createReport`) |
| `isSeed` | `Boolean` | — | Default `false` |

- **Indexes:**
  - `ticketNumber: 1` (unique)
  - `{ currentStatus: 1, ward: 1, submissionDate: -1, _id: -1 }`
  - `{ submissionDate: -1, _id: -1 }`
- **Serialization (`toJSON` & `toObject`):** Sets `ret.id = ret._id`, deletes `__v`.

---

### 2.4 `AuditLog` (`server/src/modules/audit/auditLog.model.js`)
Collection: `auditlogs` | `timestamps: true`

| Field | Type | Required / Unique | Constraints / Defaults |
| :--- | :--- | :--- | :--- |
| `auditId` | `String` | Required, Unique | Trimmed (`AUD-<year>-<seq>`, starting at `1001`) |
| `timestamp` | `Date` | Required | Default `Date.now` |
| `action` | `String` | Required | Trimmed (e.g., `GRIEVANCE_LODGED`, `STATUS_CHANGED`, `LOGIN_SUCCESS`) |
| `relatedRecord` | `String` | — | Trimmed (`reportId`, `ticketNumber`, `userCode`, `'SYSTEM_SETTINGS'`) |
| `user` | `String` | Required | Trimmed (`"Name (userCode)"`) |
| `role` | `String` | Required | Trimmed |
| `description` | `String` | Required | Trimmed |
| `prevHash` | `String` | Required | Previous entry's `hash`, or 64 `'0'` chars (`GENESIS_HASH`) |
| `hash` | `String` | Required | SHA-256 hex digest of `[prevHash, auditId, ISO_timestamp, action, relatedRecord, user, role, description].join('|')` |
| `isSeed` | `Boolean` | — | Default `false` |

- **Indexes:** `auditId: 1` (unique), `{ timestamp: -1 }`, `{ role: 1, action: 1 }`, `{ relatedRecord: 1 }`.
- **Serialization (`toJSON`):** Sets `ret.id = ret.auditId`, deletes `__v`.

---

### 2.5 `Department` (`server/src/modules/departments/department.model.js`)
Collection: `departments` | `timestamps: true`

| Field | Type | Required / Unique | Constraints / Defaults |
| :--- | :--- | :--- | :--- |
| `name` | `String` | Required | Trimmed |
| `code` | `String` | Required, Unique | Trimmed, `uppercase: true` |
| `description` | `String` | — | Trimmed, default `''` |
| `administrativeScope` | `String` | — | Enum `['GBA', 'City Corporation', 'CivicReflex Operational']`, default `'CivicReflex Operational'` |
| `corporationName` | `String` | — | Trimmed, default `''` |
| `parentAuthority` | `String` | — | Trimmed, default `'Greater Bengaluru Authority'` |
| `applicableZones` | `[String]` | — | Default `[]` |
| `officialWebsite` | `String` | — | Trimmed, default `''` |
| `nodalOfficer` | `String` | — | Legacy display field; masked to `null` in API unless `verificationStatus === 'verified'` |
| `nodalOfficerId` | `ObjectId` | — | Ref `'GovernmentOfficer'`, default `null` |
| `officerCount` | `Number` | — | Default `0` (overridden dynamically by live `User` aggregation) |
| `budgetAllocated` | `String` | — | Legacy display field; masked to `null` unless verified |
| `budgetAllocation` | `Object` | — | `{ amount, financialYear, category, sourceTitle, sourceUrl }` |
| `contactEmail` | `String` | — | Legacy display field; masked to `null` unless `verificationStatus === 'verified'` |
| `departmentContact` | `Object` | — | `{ email, phone }` |
| `verificationStatus` | `String` | — | Enum `['verified', 'published_unreverified', 'awaiting_verification', 'demo_unverified']`, default `'awaiting_verification'` |
| `source` | `Object` | — | `{ title, url, asOfDate }` |
| `lastVerifiedAt` | `Date` | — | Default `null` |
| `isActive` | `Boolean` | — | Default `true` (soft-deactivated via `DELETE /api/admin/departments/:code`) |
| `deactivatedAt` | `Date` | — | Default `null` |
| `deactivatedReason` | `String` | — | Trimmed, default `''` |
| `isSeed` | `Boolean` | — | Default `false` |

- **Serialization (`toJSON` & `toObject`):** Sets `ret.id = ret._id`, deletes `__v`.

---

### 2.5b `GovernmentOfficer` (`server/src/modules/departments/governmentOfficer.model.js`)
Collection: `governmentofficers` | `timestamps: true`

| Field | Type | Required / Unique | Constraints / Defaults |
| :--- | :--- | :--- | :--- |
| `officerUid` | `String` | Required, Unique | Deterministic SHA-256-derived UID (e.g., `GBA-HO-...`, `BCC-...`) |
| `nameAsPublished` | `String` | Required | Preserved verbatim as published |
| `designationAsPublished` | `String` | Required | Preserved verbatim as published |
| `phoneAsPublished` | `String` | — | Stored as String to preserve formatting |
| `phoneNormalizedDigits` | `String` | — | Digits-only helper for search & conflict detection |
| `emailAsPublished` | `String` | — | Preserved verbatim (including source typos) |
| `administrativeLevel` | `String` | Required | Enum `['GBA Head Office', 'City Corporation', 'Zone']` |
| `dataQualityFlags` | `[String]` | — | E.g., `blank_email`, `invalid_email_syntax`, `non_10_digit_phone`, `shared_phone_number` |
| `conflictGroupKey` | `String` | — | Nullable (`PHONE:<digits>` or `NAME:<normalizedName>`) |
| `source` | `Object` | Required | `{ title, url, asOfDate, datasetFile, serialNo }` |
| `verificationStatus` | `String` | Required | Default `'Source snapshot: 08 Dec 2025 — current appointment not reverified'` |
| `verificationState` | `String` | — | Enum `['published_unreverified', 'verified', 'awaiting_verification', 'conflict_flagged']` |
| `lastVerifiedAt` | `Date` | — | Default `null` |
| `manuallyVerified` | `Boolean` | — | Default `false` (protects record from re-import overwrites) |
| `isActive` | `Boolean` | — | Default `true` |

- **Indexes:** `officerUid: 1` (unique), `{ administrativeLevel: 1, nameAsPublished: 1 }`, `{ phoneNormalizedDigits: 1 }`, `{ verificationState: 1 }`.

---

### 2.5c `OfficerAssignment` (`server/src/modules/departments/officerAssignment.model.js`)
Collection: `officerassignments` | `timestamps: true`

| Field | Type | Required / Unique | Constraints / Defaults |
| :--- | :--- | :--- | :--- |
| `assignmentKey` | `String` | Required, Unique | Deterministic key (`ASN-...`) per source row |
| `officerId` | `ObjectId` | Required | Ref `'GovernmentOfficer'` |
| `departmentId` | `ObjectId` | — | Ref `'Department'`, default `null` (never inferred from designation) |
| `administrativeLevel` | `String` | Required | Enum `['GBA Head Office', 'City Corporation', 'Zone']` |
| `corporationAsPublished` | `String` | Required | `Greater Bengaluru Authority` or one of the 5 City Corporations |
| `zoneAsPublished` | `String` | Required | `'Head Office'`, `'Corporation-wide'`, `'Zone 01'`, `'Zone 02'` |
| `roleAsPublished` | `String` | Required | Preserved verbatim |
| `functionalResponsibility` | `String` | — | Trimmed |
| `effectiveDate` | `Date` | — | Default `null` |
| `source` | `Object` | Required | `{ title, url, asOfDate, datasetFile, rowNumber }` |
| `verificationStatus` | `String` | Required | Default `'Source snapshot: 08 Dec 2025 — current appointment not reverified'` |
| `manuallyVerified` | `Boolean` | — | Default `false` |
| `isActive` | `Boolean` | — | Default `true` |

- **Indexes:** `assignmentKey: 1` (unique), `{ officerId: 1 }`, `{ corporationAsPublished: 1, zoneAsPublished: 1 }`, `{ administrativeLevel: 1 }`, `{ departmentId: 1 }`.

---

### 2.5d `DirectorateImportLog` (`server/src/modules/departments/directorateImportLog.model.js`)
Collection: `directorateimportlogs` | `timestamps: true`

Stores `importId` (unique), `mode` (`'dry-run' | 'apply'`), `asOfDate`, `sourceFiles[]`, `summary` (`totalSourceRows`, `gbaRows`, `corporationRows`, `officersCreated/Updated/Unchanged`, `assignmentsCreated/Updated/Unchanged`, `conflictsCount`, `dataQualityFlagsCount`), `conflicts[]`, and `executedBy`.

---

### 2.6 `Category` (`server/src/modules/categories/category.model.js`)
Collection: `categories` | `timestamps: true`

| Field | Type | Required / Unique | Constraints / Defaults |
| :--- | :--- | :--- | :--- |
| `name` | `String` | Required, Unique | Trimmed |
| `department` | `String` | Required | Trimmed |
| `defaultPriority` | `String` | — | Enum `['Low', 'Medium', 'High', 'Critical']`, default `'Medium'` |
| `defaultSlaHours` | `Number` | — | Default `48` |
| `status` | `String` | — | Enum `['Active', 'Inactive']`, default `'Active'` |
| `description` | `String` | — | Trimmed |
| `isSeed` | `Boolean` | — | Default `false` |

- **Serialization (`toJSON`):** Sets `ret.id = ret._id`, deletes `__v`.

---

### 2.7 `Ward` (`server/src/modules/wards/ward.model.js`)
Collection: `wards` | `timestamps: true`

| Field | Type | Required / Unique | Constraints / Defaults |
| :--- | :--- | :--- | :--- |
| `wardUid` | `String` | Required, Partial Unique | Stable UID `GBA-<corporationId>-<3-digit wardNo>` |
| `corporationId` | `Number` | Required | `1`: Central, `2`: North, `3`: East, `4`: South, `5`: West |
| `corporationCode` | `String` | Required | Trimmed |
| `corporationName` | `String` | Required | Trimmed (plus optional `corporationNameKn`) |
| `wardNo` | `Number` | Required | Compound partial unique with `corporationId` |
| `wardNumber` | `String` | Required | Trimmed (e.g., `'Ward 14'`, `'101'`) |
| `wardName` | `String` | Required | Trimmed (plus optional `wardNameKn`, `displayLabel`) |
| `geometry` | `GeoJSON` | Required | `Polygon` or `MultiPolygon` in WGS84 `[lng, lat]` (`2dsphere` indexed) |
| `bbox` / `centroid` | `[Number]` / `Point` | — | Precomputed bounding box & GeoJSON `Point` |
| `populationCensusYear` | `Number` | — | Default `2011` |
| `population` | `Object` | — | `{ total, male, female, scTotal, scMale, scFemale, stTotal, stMale, stFemale }` |
| `assemblyConstituency` | `Object` | — | `{ no, name, nameKn, label }` |
| `division` / `subdivision` | `Object` | — | `{ code, name }` |
| `sourceDataset` / `sourceVersion` | `String` | — | Default `'GBA 369 Wards Final Delimitation'` / `'2025-12-01'` |
| `effectiveDate` / `importedAt` | `Date` | — | Provenance dates |
| `sourceFeatureId` / `geometryHash` | `String` | — | Feature ID and geometry digest |
| `sourceDiscrepancy` | `Object` | — | `{ hasDiscrepancy, status, note, alternateName, referenceDocument }` |
| `assignedAuthority` | `String` | — | Trimmed |
| `fieldOfficers` | `[String]` | — | Default `[]` |
| `status` | `String` | — | Enum `['Active', 'Inactive']`, default `'Active'` |
| `isSeed` | `Boolean` | — | Default `false` |

- **Indexes:** Partial unique `{ wardUid: 1 }`, partial unique `{ corporationId: 1, wardNo: 1 }`, `{ wardNumber: 1 }`, `{ geometry: '2dsphere' }`, `{ corporationId: 1, 'division.code': 1, 'subdivision.code': 1 }`, `{ corporationCode: 1, status: 1 }`.
- **Serialization (`toJSON`):** Sets `ret.id = ret.wardUid`, deletes `__v`.

---

### 2.7b `WardImportLog` (`server/src/modules/wards/wardImportLog.model.js`)
Collection: `wardimportlogs` | `timestamps: true`

Tracks `importId` (unique), `sourceDataset`, `sourceVersion`, `effectiveDate`, `mode` (`'dry-run' | 'apply' | 'rollback'`), `summary` (`totalSource`, `newWards`, `renamedWards`, `changedBoundaries`, `changedMappings`, `unchangedWards`, `potentiallyRemoved`), `previousSnapshot[]` (for rollback), `rolledBackAt`, and `executedBy`.

---

### 2.7c `OfficialNotice` (`server/src/modules/notices/officialNotice.model.js`) & `Notification` (`server/src/modules/notifications/notification.model.js`)
- **`officialnotices`:** Public municipal circulars/gazette notices (`noticeId`, `title`, `summary`, `category`, `sourceName`, `sourceUrl`, `publishedAt`, `expiresAt`, `isActive`, `createdBy`).
- **`notifications`:** Private user notifications (`notificationId`, `recipientUserCode`, `type`, `title`, `message`, `relatedTicketNumber`, `relatedReportId`, `isRead`, `readAt`).

---

### 2.8 `Settings` (`server/src/modules/settings/settings.model.js`)
Collection: `settings` (Singleton document) | `timestamps: true`

| Field | Type | Default |
| :--- | :--- | :--- |
| `portalName` | `String` | `'CivicReflex'` |
| `municipalCorporation` | `String` | `'Greater Bengaluru Authority (GBA)'` |
| `helpline` | `String` | `'1533'` |
| `portalUrl` | `String` | `process.env.CLIENT_URL \|\| 'http://localhost:5173'` |
| `highSlaHours` | `Number` | `24` |
| `mediumSlaHours` | `Number` | `48` |
| `lowSlaHours` | `Number` | `120` |
| `autoEscalationDays` | `Number` | `3` |
| `duplicateGeoRadiusMeters` | `Number` | `15` |
| `autoQuarantineSpam` | `Boolean` | `true` |
| `aiSpamSensitivity` | `String` | `'Standard'` |
| `enableSmsAlerts` | `Boolean` | `true` |
| `enableEmailAlerts` | `Boolean` | `true` |
| `dailyDigestTime` | `String` | `'08:00 AM'` |
| `isSeed` | `Boolean` | `false` |

- **Serialization (`toJSON`):** Deletes `_id` and `__v`.

---

### 2.9 `Counter` (`server/src/utils/counter.js`)
Collection: `counters`

| Field | Type | Required / Unique | Constraints / Defaults |
| :--- | :--- | :--- | :--- |
| `name` | `String` | Required, Unique | e.g., `'reports'`, `'tickets'`, `'users'`, `'audit'` |
| `seq` | `Number` | — | Default `0` |

---

## 3. Key Database Operations & Integrity Guarantees

1. **Atomic Sequence Generation (`nextSequence(name, startingValue)` in `server/src/utils/counter.js`):**
   - Uses `Counter.findOneAndUpdate({ name }, { $inc: { seq: 1 } }, { new: true, upsert: true })` and bumps to `startingValue` if below threshold (`1001` for `reports`, `users`, `audit`; `9001` for `tickets`).
2. **Compensating Rollback (`createReport` in `reports.service.js`):**
   - Saves `Report`, then attempts to save the linked 6-stage `Ticket`. If saving `Ticket` throws, `Report.findByIdAndDelete(savedReport._id)` rolls back the report.
3. **Optimistic Concurrency Locking (`applyStatusChange` in `tickets.service.js`):**
   - Executes `Ticket.findOneAndUpdate({ ticketNumber, currentStatus }, { $set: { currentStatus: newStatus, timeline: updatedTimeline } }, { new: true })`. Concurrent state transitions fail safely with `409 Conflict`, then updates mirror to linked `Report`s via `Report.updateMany()`.
4. **Atomic Deduplicated Citizen Verification (`verifyReport` in `reports.service.js`):**
   - Uses `Report.findOneAndUpdate({ reportId, verifiedBy: { $ne: userId } }, { $push: { verifiedBy: userId, actionsTaken: ... }, $inc: { verifiedCount: 1 } }, { new: true })`. Prevents race conditions on duplicate votes (`409` if already present).
5. **Serialized Tamper-Evident Audit Chain (`audit.service.js`):**
   - `logAudit()` chains writes onto an in-process FIFO `Promise` queue (`auditQueue`), reading the latest `AuditLog` (`sort({ timestamp: -1, _id: -1 })`), linking `prevHash`, and hashing all fields via SHA-256. `verifyChain()` replays the full collection in ascending chronological order to verify integrity.
6. **Bbox Geospatial Filtering (`server/src/utils/bbox.js`):**
   - Converts `"west,south,east,north"` into a closed GeoJSON `Polygon` `$geoWithin: { $geometry: polygon }` filter queried against `Report`'s `2dsphere` index.
