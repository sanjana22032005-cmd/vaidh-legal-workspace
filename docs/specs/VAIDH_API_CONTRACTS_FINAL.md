# Vaidh Workspace — Backend API Contracts (FINAL, 4-day scope)

**Replaces:** `VAIDH_API_CONTRACTS.md`. **Consistent with:** `VAIDH_SYSTEM_ARCHITECTURE_FINAL.md` and `VAIDH_DATABASE_SCHEMA_FINAL.md` (21 tables).
**Stack:** Python 3.12, FastAPI, Pydantic v2, SQLAlchemy 2 async, PostgreSQL 16, native WebSockets.
**Scope:** contracts only (URLs, permissions, JSON, status codes, WebSocket protocol). No application code.
**Size:** 72 REST endpoints (60 core + 12 AI) plus one WebSocket endpoint. The original design had 91 documented endpoints and was never finished; this version is complete.

## Contents

1. [Conventions](#1-conventions)
2. [Roles and permission codes](#2-roles-and-permission-codes)
3. [Shared schemas](#3-shared-schemas)
4. [REST endpoints](#4-rest-endpoints)
   - 4.1 Authentication · 4.2 Cases · 4.3 Members and invitations · 4.4 Workspace and search · 4.5 Sources (upload/download) · 4.6 Documents and versions · 4.7 Comments · 4.8 Evidence · 4.9 Branches and live editing · 4.10 Diff and merge preview · 4.11 Reviews and partner approvals · 4.12 Restore · 4.13 AI suggestions · 4.14 Audit and health
5. [WebSocket contract](#5-websocket-contract)
6. [How the critical behaviours are handled](#6-how-the-critical-behaviours-are-handled)
7. [Requirement-to-endpoint mapping](#7-requirement-to-endpoint-mapping)
8. [Recommended API implementation order](#8-recommended-api-implementation-order)

---

## 1. Conventions

### 1.1 Transport and format

| Topic | Rule |
|---|---|
| **Base URL** | `/api/v1` (REST), `/api/v1/ws/...` (WebSocket). OpenAPI at `/openapi.json`; interactive docs only in dev. |
| **Format** | JSON (UTF-8), except multipart uploads and binary downloads. Request models use `extra="forbid"`. |
| **IDs** | UUID strings. A malformed path ID returns `404 not_found`, not `422`. |
| **Timestamps** | ISO-8601 UTC (`2027-06-22T06:30:00Z`). |
| **Money** | `{"amount_minor": 300000000, "currency": "INR"}` (INR 3,000,000). |
| **Pagination** | `limit` (default 50, max 200) and `cursor`; response `{ "items": [...], "next_cursor": "..." \| null }`. Only list endpoints that can grow use it. |
| **Notation** | `<Name>` (no quotes) is the shared object from section 3. `"<uuid>"` is any UUID. |
| **Path shorthand** | `{DOC}` = `/cases/{case_id}/documents/{document_id}`; `{BR}` = `{DOC}/branches/{branch_id}`; `{RV}` = `{DOC}/reviews/{review_id}`. |
| **Standard headers** | `X-Request-Id` (echoed, also stored in `audit_log.request_id`), `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`. |
| **Standard errors** | Every endpoint can return `401`, `404`, `422`, `429`, `500`. Endpoints list only their specific errors. |

### 1.2 Authentication and CSRF

- Session: opaque token in cookie `vaidh_session` (`HttpOnly`, `SameSite=Lax`, `Secure` outside localhost), stored hashed in `sessions`, idle and absolute expiry.
- CSRF: every `POST/PUT/PATCH/DELETE` sends `X-CSRF-Token`. The token is **derived** (HMAC of the session ID with a server secret) and returned by login and `GET /auth/me`; nothing is stored. Wrong or missing ⇒ `403 csrf_invalid`.
- CORS: explicit origin allowlist with credentials; no wildcard.
- Every case-scoped request re-reads `users.firm_id` and `case_memberships` from the database. No decision is cached.

### 1.3 Tenant isolation behaviour (applies to every case-scoped endpoint)

1. Case-scoped resources live under `/cases/{case_id}/...`; nested IDs are resolved **through** the case (and document, branch), mirroring the composite foreign keys. A document in another case is indistinguishable from one that does not exist.
2. **Not a member ⇒ `404 not_found`** (missing, other firm, other case, no membership: identical status, body and headers).
3. **Member without the permission ⇒ `403 permission_denied`** (body names the required code). Only returned to active members of the case.
4. IDs inside request bodies (a `source_file_id`, `revision_id`, `branch_id`) are checked the same way: another case's ID returns `404 not_found`.
5. Lists never include inaccessible items; search filters by case before ranking.
6. Denied attempts are audited (`outcome = denied`) with IDs and a reason code only.

### 1.4 Idempotency

Header `Idempotency-Key: <string ≤ 128 chars>` (UUID recommended), backed by `idempotency_keys` and by each domain table's own unique constraint.

| Situation | Behaviour |
|---|---|
| First request | Executed; the key row is written **in the same transaction** as the effect |
| Same key, same body | **Replay**: original status and body, header `Idempotent-Replay: true`. Nothing runs twice |
| Same key, different body | `422 idempotency_key_reuse` |
| Concurrent duplicates | Serialised on the key; the second replays the first |
| Missing key on a required endpoint | `400 idempotency_key_required` |

**Required on:** S1, S2, D1, B2, B4, CM2, E3, I1, X4, V1, V6, V8, RS1, AI1, AI5, AI6. Live edits use `op_id` instead (section 5).

### 1.5 Optimistic concurrency tokens

| Token | Lives on | Sent as | Mismatch |
|---|---|---|---|
| `head_version` | Branch | Body `expected_head_version` | `409 head_version_mismatch` |
| `working_version`, per-block `rev` | Branch working copy | Op `base_version`, change `base_rev` | Conflict returned in the ack (never a silent overwrite) |
| `state_version` | Review request | Body `expected_state_version` | `409 state_version_mismatch` |
| `resolution_version` | Merge preview | Body `expected_resolution_version` | `409 resolution_version_stale` |
| `membership_version` | Case membership | `If-Match: "<version>"` | `412 precondition_failed` (`428 precondition_required` if missing) |
| `updated_at` (weak ETag) | Case | `If-Match: W/"<epoch-µs>"` | `412` / `428` |

### 1.6 Rate limits

Login 10/min per IP and per email; invitation redeem 10/min per IP; general API 300/min per user; WebSocket ops 50/s per connection. Exceeding ⇒ `429 rate_limited` + `Retry-After` (WebSocket: `nack rate_limited`, close `4429` if sustained).

### 1.7 Error envelope

```json
{ "error": { "code": "stale_approval", "message": "The branches changed after this approval.", "request_id": "<uuid>", "details": { } } }
```

`message` never contains document text, filenames the caller cannot see, or internal paths.

### 1.8 Error code registry

| HTTP | Code | Meaning |
|---|---|---|
| 400 | `bad_request`, `idempotency_key_required` | Malformed request or missing mandatory header |
| 401 | `unauthenticated` | No, expired or revoked session |
| 401 | `invalid_credentials` | Login failed (identical for unknown email and wrong password) |
| 403 | `permission_denied` | Member lacks the permission |
| 403 | `csrf_invalid`, `email_mismatch` | CSRF failure; invitation email differs from the session user |
| 404 | `not_found` | Uniform: missing, other tenant, or not a member |
| 409 | `head_version_mismatch` | Branch head moved since `expected_head_version` |
| 409 | `state_version_mismatch` | Review changed since `expected_state_version` |
| 409 | `resolution_version_stale` | Another resolution edit happened first |
| 409 | `working_copy_dirty` | Unsaved edits would be destroyed |
| 409 | `name_conflict`, `membership_exists`, `invitation_open`, `review_already_open` | Uniqueness clashes |
| 409 | `stale_replace_target` | Replacement does not replace the latest file version |
| 409 | `merge_base_ambiguous`, `merge_base_not_found` | No unique lowest common ancestor |
| 409 | `preview_outdated` | Branch heads moved; open a new preview |
| 409 | `conflicts_unresolved` | Approval or merge needs every conflict resolved |
| 409 | `stale_approval` | Approval no longer matches current branches or combined text |
| 409 | `approval_not_active` | Approval superseded, revoked or consumed |
| 409 | `state_transition_invalid`, `already_merged` | State machine refusals |
| 409 | `edit_conflict_changed` | The block changed again while resolving; details hold the new conflict |
| 409 | `last_partner` | Would remove the last active case partner |
| 409 | `already_current` | Restore target equals the current head content |
| 409 | `selection_mismatch`, `proposal_stale`, `context_changed`, `proposal_not_pending`, `request_not_cancellable`, `ai_disabled` | AI state refusals |
| 410 | `invitation_unavailable` | Unknown, used, expired or revoked (not distinguished) |
| 410 | `source_unavailable` | Stored file missing or failing integrity (generic) |
| 412 / 428 | `precondition_failed` / `precondition_required` | `If-Match` mismatch / missing |
| 413 / 415 | `payload_too_large` / `unsupported_media_type` | File too big / not DOCX or PDF |
| 422 | `validation_error`, `idempotency_key_reuse`, `corrupt_file`, `unsafe_archive`, `reason_required` | Semantic validation failures |
| 423 | `account_locked` | Temporary lockout |
| 429 | `rate_limited` | Too many requests |
| 500 / 503 | `internal_error`, `service_unavailable` | Fault, restart |

---

## 2. Roles and permission codes

Case roles come from `case_memberships.role` (P partner, E editor, R reviewer). `firm.partner` comes from `users.firm_role`. **There is no implicit firm-partner access to case content.**

| Permission | P | E | R | Covers |
|---|---|---|---|---|
| `case.read` | ✓ | ✓ | ✓ | Read, search, preview, download, export, read-only live room, list members |
| `case.upload` | ✓ | ✓ | | Upload sources and replacements |
| `doc.edit` | ✓ | ✓ | | Import, edit (ops), branch, save version, restore, resolve edit conflicts, create previews and resolutions |
| `doc.comment` | ✓ | ✓ | ✓ | Create, resolve, reopen comments |
| `review.request` | ✓ | ✓ | | Create reviews, submit |
| `review.request_changes` | ✓ | ✓* | ✓ | Request changes (*not on own request) |
| `review.approve` | ✓ | | | Approve, revoke approval, **merge** |
| `evidence.correct` | ✓ | ✓ | | Run extraction, add corrections |
| `evidence.approve` | ✓ | | | Approve a specific evidence value |
| `ai.use` | ✓ | ✓ | | AI requests, accept, case AI context |
| `members.manage` | ✓ | | | Members, invitations, case settings |
| `audit.read` | ✓ | | | Case audit log |
| `firm.partner` | firm-level | | | Create cases |

Schema rules also apply: a guest (`firm_role = guest`) may only be `reviewer`; a case `partner` must be a firm `partner`; the last active partner cannot be removed.

---

## 3. Shared schemas

**`UserRef`** `{ "id": "<uuid>", "display_name": "Maya Sen", "email": "..." }` (`email` only where the caller may see it).

**`Block`**: the canonical content unit; `block_id` is stable across revisions, branches and merges.
```json
{ "block_id": "<uuid>", "type": "paragraph", "level": null, "list": null, "lang": "en",
  "runs": [ { "text": "The Seller's aggregate liability ...", "bold": false, "italic": false } ] }
```
`type` ∈ `paragraph | heading | list_item`. In a **working copy** each block also has `"rev": 7` (the `working_version` at which it last changed).

**`RevisionSummary`**
```json
{ "id": "<uuid>", "document_id": "<uuid>", "revision_no": 2, "kind": "checkpoint", "branch_name": "arjun-liability-cap",
  "author": <UserRef>, "change_note": "Liability cap to INR 4,000,000", "content_hash": "<sha256>",
  "parent_revision_id": "<uuid>|null", "merge_parent_revision_id": "<uuid>|null",
  "restored_from_revision_id": null, "created_at": "..." }
```
`kind` ∈ `import | checkpoint | restore | merge | ai_accept`. **`Revision`** = summary + `"content": [ <Block> ]` (immutable).

**`Branch`**
```json
{ "id": "<uuid>", "document_id": "<uuid>", "name": "arjun-liability-cap", "is_default": false,
  "created_from_revision_id": "<uuid>", "head_revision_id": "<uuid>", "head_version": 3,
  "working_version": 5, "saved_version": 5, "dirty": false, "created_by": <UserRef>, "created_at": "..." }
```
`dirty = working_version > saved_version`.

**`SourceFile`** (one uploaded version)
```json
{ "id": "<uuid>", "case_id": "<uuid>", "source_group_id": "<uuid>", "source_key": "SRC-AGREEMENT", "revision_no": 1,
  "replaces_file_id": null, "is_latest": false, "label": "Older version", "display_name": "Acquisition agreement",
  "folder_path": "Agreements", "original_filename": "01_acquisition_agreement_v1.docx",
  "media_type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "size_bytes": 8421, "sha256": "<sha256>", "uploaded_by": <UserRef>, "created_at": "..." }
```
`label` is derived (`"Older version"` when a later version replaces it, else `null`).

**`Document`** `{ "id", "case_id", "folder_path", "title", "origin_source_file_id", "created_by": <UserRef>, "created_at" }`

**`Comment`**
```json
{ "id": "<uuid>", "document_id": "<uuid>", "branch_id": "<uuid>", "anchor_revision_id": "<uuid>", "block_id": "<uuid>",
  "quote": { "text": "INR 4,000,000", "start": 52, "end": 65, "prefix": "...", "suffix": "..." },
  "parent_comment_id": null, "body": "Please confirm the cap.", "status": "open",
  "anchor_status": "attached", "unresolved_since_revision_id": null, "carried_from_comment_id": null,
  "review_request_id": null, "author": <UserRef>, "resolved_by": null, "resolved_at": null, "created_at": "..." }
```
`anchor_status` ∈ `attached | passage_unresolved | block_unresolved` (last-known quote retained when unresolved).

**`EvidenceValue`** (typed, never a string guess)
```json
{ "state": "value", "date": "2027-06-15" }
{ "state": "value", "amount_minor": 300000000, "currency": "INR" }
{ "state": "value", "days": 30 }
{ "state": "unknown", "unknown_reason": "clause_absent" }
```

**`EvidenceEntry`**
```json
{ "id": "<uuid>", "field_key": "liability_cap", "kind": "extracted", "value": <EvidenceValue>, "display_text": "INR 3,000,000",
  "qualifier": "stated",
  "source": { "source_file_id": "<uuid>", "source_key": "SRC-AGREEMENT", "revision_no": 1, "is_latest": false, "label": "Older version",
              "block_ordinal": 6, "page": null, "quote": "...shall not exceed INR 3,000,000.", "quote_start": 41, "quote_end": 78 },
  "note": null, "created_by": <UserRef>, "supersedes_entry_id": null,
  "approval": { "approved_by": <UserRef>, "approved_at": "..." } , "created_at": "..." }
```
`kind` ∈ `extracted | correction`. For a correction `source` and `qualifier` are `null` and `note` is set. `approval` is `null` unless a partner approved this value.

**`Conflict`** (merge) `{ "conflict_id": "<uuid>", "block_id": "<uuid>", "type": "both_modified", "clause_heading": "2. Liability cap", "base": <Block>, "left": <Block>, "right": <Block|null>, "resolution": null }`. `resolution` = `{ "choice", "chosen_block", "reason", "retained_comment_ids", "resolved_by", "resolved_at" }` once resolved.

**`Preview`**
```json
{ "id": "<uuid>", "review_request_id": "<uuid>", "left_revision_id": "<uuid>", "right_revision_id": "<uuid>", "base_revision_id": "<uuid>",
  "engine_version": "1.0.0", "inputs_hash": "<sha256>", "is_current": true,
  "conflicts": [ <Conflict> ], "auto_merged": [ { "block_id": "<uuid>", "taken_from": "right", "change": "added" } ],
  "resolution_version": 1, "unresolved_conflict_ids": [], "is_complete": true, "result_hash": "<sha256>|null", "created_at": "..." }
```
`left` = target branch head, `right` = source branch head. `is_current` is true only if both branch heads still equal `left` and `right`.

**`Approval`**
```json
{ "id": "<uuid>", "review_request_id": "<uuid>", "preview_id": "<uuid>", "resolution_version": 1,
  "left_revision_id": "<uuid>", "right_revision_id": "<uuid>", "base_revision_id": "<uuid>", "result_hash": "<sha256>",
  "approved_by": <UserRef>, "status": "active", "status_reason": null, "status_changed_at": null,
  "merge_revision_id": null, "created_at": "..." }
```
`status` ∈ `active | superseded | consumed | revoked`.

**`ReviewRequest`**
```json
{ "id": "<uuid>", "document_id": "<uuid>", "title": "Liability cap and wording", "description": "",
  "target_branch_id": "<uuid>", "source_branch_id": "<uuid>", "state": "in_review", "state_version": 3,
  "active_approval": <Approval|null>,
  "stale": { "is_stale": false, "reasons": [] },
  "requested_by": <UserRef>, "merged_at": null, "merged_by": null, "merge_revision_id": null, "created_at": "...", "updated_at": "..." }
```
`state` ∈ `draft | in_review | changes_requested | approved | merged`. `stale.reasons` ⊆ `left_head_changed | right_head_changed | result_changed | approver_access_lost`.

**`AiRequest`**
```json
{ "id": "<uuid>", "branch_id": "<uuid>", "requested_by": <UserRef>, "status": "waiting_for_review", "progress": 100,
  "attempt_no": 2, "instruction": "Rewrite for clarity",
  "selection": { "block_id": "<uuid>", "start": 41, "end": 120, "text_hash": "<sha256>" },
  "provider_key": "demo", "failure_code": null, "proposal": <Proposal|null>, "created_at": "...", "updated_at": "...", "finished_at": null }
```
`status` ∈ `queued | running | waiting_for_review | completed | failed | cancelled`.

**`Proposal`**
```json
{ "reply_id": "<uuid>", "attempt_no": 2, "status": "pending_review", "stale_reason": null,
  "original_text": "The Seller's aggregate liability ...", "proposed_text": "The Seller's total liability ...",
  "sources": [ { "source_file_id": "<uuid>", "block_ordinal": 8, "quote": "..." } ],
  "context_items": [ { "item_id": "<uuid>", "version": 1, "title": "Plain-English wording" } ],
  "applied_revision_id": null, "created_at": "..." }
```
`status` ∈ `pending_review | accepted | rejected | stale`.

**`AuditEvent`** `{ "id", "occurred_at", "actor": { "kind": "user", "user": <UserRef> } | { "kind": "system" }, "case_id", "action": "merge.executed", "outcome": "success", "entity_type", "entity_id", "document_id", "branch_id", "revision_id", "details": { } }`

---

## 4. REST endpoints

*Permission* uses the codes from section 2. Every case-scoped endpoint also returns `404 not_found` for non-members and `403 permission_denied` for members lacking the code, and every state-changing endpoint needs `X-CSRF-Token`. *Errors* lists only endpoint-specific errors.

### 4.1 Authentication

#### A1 · `POST /auth/login`
**Purpose:** Verify credentials and start a session (rotates any earlier session). **Permission:** public, rate-limited.

Request: `{ "email": "maya@mehtarao.example", "password": "••••••••" }`
Response `200` (sets cookie `vaidh_session`): `{ "user": <UserRef>, "firm": { "id": "<uuid>", "name": "Mehta & Rao Legal", "firm_role": "partner" }, "csrf_token": "<token>" }`
Errors: `401 invalid_credentials`, `423 account_locked`, `429 rate_limited`. Audit: `auth.login`.

#### A2 · `POST /auth/logout`
**Purpose:** Revoke the current session. **Permission:** authenticated. Response `204`. The WebSocket hub closes this session's sockets with `4401`.

#### A3 · `GET /auth/me`
**Purpose:** Current user, firm, and active case memberships (UI bootstrap; also detects stale grants). **Permission:** authenticated.

Response `200`:
```json
{ "user": <UserRef>, "firm": { "id": "<uuid>", "name": "Mehta & Rao Legal", "firm_role": "member" }, "csrf_token": "<token>",
  "case_memberships": [ { "id": "<uuid>", "case_id": "<uuid>", "case_name": "Sahyadri acquisition", "external_ref": "A-ACQ-001", "role": "editor", "membership_version": 1 } ] }
```
Only active memberships appear: Nisha never sees the restricted case here.

---

### 4.2 Cases

"Matter" and "case" are the same resource. The firm and client come from `users.firm_id` and `cases.client_name`; there are no firm or client endpoints.

#### C1 · `GET /cases`
**Purpose:** Cases the caller can access. **Permission:** authenticated (filtered by active case memberships). Query: `status`, `limit`, `cursor`.

Response `200`: `{ "items": [ { "id": "<uuid>", "client_name": "Sahyadri Components Private Limited", "external_ref": "A-ACQ-001", "name": "Sahyadri acquisition", "restricted": false, "status": "open", "my_role": "editor" } ], "next_cursor": null }`

#### C2 · `POST /cases`
**Purpose:** Create a case in the caller's firm; the caller becomes its first case partner; `ai_enabled` is `false` when `restricted`. **Permission:** `firm.partner`.

Request: `{ "client_name": "Malabar Trading", "external_ref": "B-MATTER-001", "name": "Separate supplier matter", "restricted": false }`
Response `201`: case object plus `{ "my_role": "partner", "membership_id": "<uuid>" }`. Errors: `409 name_conflict` (`external_ref` already used in the firm), `403 permission_denied` (not a firm partner).

#### C3 · `GET /cases/{case_id}`
**Purpose:** Case detail with the caller's role and permissions. **Permission:** `case.read`.

Response `200`: `{ "id", "client_name", "external_ref", "name", "restricted", "ai_enabled", "status", "my_role": "reviewer", "membership_version": 1, "my_permissions": ["case.read","doc.comment","review.request_changes"], "updated_at" }` with `ETag: W/"<updated_at>"`. Errors: `404` (for example Nisha asking for the restricted case, Leena for any Firm A case).

#### C4 · `PATCH /cases/{case_id}`
**Purpose:** Rename, close, flip `restricted` or `ai_enabled`. **Permission:** `members.manage`. **Headers:** `If-Match`.

Request: `{ "name": "...", "status": "closed", "restricted": true, "ai_enabled": false }`. Response `200`. Setting `restricted = true` forces `ai_enabled = false`. Errors: `422` (`ai_enabled = true` on a restricted case), `412`, `428`. Audit: `case.updated`.

---

### 4.3 Members and invitations

#### M1 · `GET /cases/{case_id}/members`
**Purpose:** List case members. **Permission:** `case.read`. Response `200`: `{ "items": [ { "id": "<uuid>", "user": <UserRef>, "role": "editor", "status": "active", "membership_version": 1, "via_invitation": false } ] }` (email shown to partners only).

#### M2 · `POST /cases/{case_id}/members`
**Purpose:** Grant an existing user **of the same firm** a case role. **Permission:** `members.manage`.

Request: `{ "user_email": "nisha@mehtarao.example", "role": "editor" }`. Response `201`: member object.
Errors: `404 not_found` (no such user in this firm, so cross-firm grants are impossible), `409 membership_exists`, `422` (guest with a role other than `reviewer`; `partner` for a non-partner).

#### M3 · `PATCH /cases/{case_id}/members/{membership_id}`
**Purpose:** Change a role or reinstate. **Permission:** `members.manage`. **Headers:** `If-Match: "<membership_version>"`.

Request: `{ "role": "reviewer" }` (or `{ "status": "active" }`). Response `200`: member with incremented `membership_version`.
Effects: `role.changed`/`access.revoked` events to that user's sockets (rooms drop to read-only immediately); a demotion from partner supersedes that user's active approvals (`role_changed`).
Errors: `409 last_partner`, `412`, `428`, `422`.

#### M4 · `DELETE /cases/{case_id}/members/{membership_id}`
**Purpose:** Revoke access (soft: `status = revoked`). **Permission:** `members.manage`. **Headers:** `If-Match`.

Response `204`. One transaction: status revoked, `membership_version + 1`, the user's `active` approvals on this case superseded (`access_revoked`) with their reviews returned to `in_review`, audit `access.member_revoked`. After commit: WebSocket `access.revoked` and close `4403` on all that user's sockets for the case. Every later request from that user returns `404 not_found`.
Errors: `409 last_partner`, `412`, `428`.

#### I1 · `POST /cases/{case_id}/invitations`
**Purpose:** Invite someone to the case. **Permission:** `members.manage`. **Headers:** `Idempotency-Key`.

Request: `{ "email": "reviewer2@reviewer.example", "case_role": "reviewer", "expires_in_hours": 48 }` (`case_role` ∈ `editor | reviewer`; max 14 days).
Response `201`: `{ "id": "<uuid>", "invited_email": "...", "case_role": "reviewer", "expires_at": "...", "token": "<256-bit token, shown once>" }`. Only a hash is stored.
Errors: `409 membership_exists`, `409 invitation_open`, `422`.

#### I2 · `GET /cases/{case_id}/invitations`
**Purpose:** List invitations. **Permission:** `members.manage`. Response `200`: `{ "items": [ { "id", "invited_email", "case_role", "status": "pending|accepted|expired|revoked", "expires_at", "accepted_at", "revoked_at" } ] }`. Tokens are never returned.

#### I3 · `DELETE /cases/{case_id}/invitations/{invitation_id}`
**Purpose:** Revoke a pending invitation. **Permission:** `members.manage`. Response `204`. Errors: `409 state_transition_invalid` (already accepted).

#### I4 · `POST /invitations/redeem`
**Purpose:** Redeem a token: creates the guest user (if new) and the `case_memberships` row in one transaction. **Permission:** public (the token is the credential); an existing session is used if present.

Request (logged in): `{ "token": "<token>" }`
Request (new account): `{ "token": "<token>", "new_user": { "display_name": "Kabir Das", "password": "••••••••••••" } }`
Response `200`: `{ "case": { "id": "<uuid>", "name": "Sahyadri acquisition" }, "role": "reviewer", "membership_id": "<uuid>", "csrf_token": "<token if a session was created>" }`
Mechanism: one conditional `UPDATE` (`accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()`); zero rows ⇒ refused. This is single-use under concurrency.
Errors: `410 invitation_unavailable` (unknown, used, expired or revoked, not distinguished), `403 email_mismatch`, `409` `login_required` (the invited email already has an account and no session was supplied), `422` (weak password), `429`.

---

### 4.4 Workspace and search

#### W1 · `GET /cases/{case_id}/workspace`
**Purpose:** Files and documents for the file browser. The tree is built from `folder_path`. **Permission:** `case.read`. Query: `folder_path` (prefix; omit for all).

Response `200`: `{ "sources": [ <SourceFile> ], "documents": [ <Document> ] }`. `sources` lists the **latest** version of each file with `revision_count`; fetch S3 for the history.

#### W2 · `GET /cases/{case_id}/search`
**Purpose:** Case-scoped full-text search over source text and each branch's head revision. **Permission:** `case.read`. Query: `q` (≥ 2 chars), `scope` ∈ `all | sources | documents`, `limit`.

Response `200`:
```json
{ "items": [ { "kind": "source", "source_file_id": "<uuid>", "title": "Acquisition agreement", "block_ordinal": 6, "page": null,
  "snippet": "…aggregate liability … INR 4,000,000…", "highlights": [ [32, 36] ], "label": null } ], "next_cursor": null }
```
The `case_id` filter and membership check run **before** ranking; there is no cross-case search endpoint. `snippet` is plain text with offsets (never HTML). Errors: `422` (query too short).

---

### 4.5 Sources (document upload and download)

Sources are **immutable**. A replacement is a new `source_files` row in the same group; the earlier row is never touched. Allowed: DOCX and PDF, max 20 MiB.

#### S1 · `POST /cases/{case_id}/sources`
**Purpose:** Upload a new file (revision 1). One transaction validates, hashes, encrypts, parses and inserts one row. **Permission:** `case.upload`. **Headers:** `Idempotency-Key`. **Content-Type:** `multipart/form-data`.

Parts: `file` (binary) and `metadata` (JSON): `{ "folder_path": "Agreements", "display_name": "Acquisition agreement", "source_key": "SRC-AGREEMENT" }`.
Response `201`: `{ "source_file": <SourceFile>, "parse": { "blocks": 9, "pages": null } }`.
Errors: `413`, `415` (extension and magic bytes must both match), `422 corrupt_file`, `422 unsafe_archive`, `409 name_conflict` (name in folder, or `source_key`, already used in the case). Audit: `source.uploaded`.

#### S2 · `POST /cases/{case_id}/sources/{source_group_id}/revisions`
**Purpose:** Upload a replacement version (for example agreement v2 replacing v1). The earlier version becomes "Older version" by derivation. **Permission:** `case.upload`. **Headers:** `Idempotency-Key`. **Content-Type:** multipart.

Parts: `file` and `metadata`: `{ "replaces_file_id": "<uuid>" }`.
Response `201`: `{ "source_file": <SourceFile>, "previous": <SourceFile>, "reference_check_href": "/cases/<case>/source-files/<new>/reference-check?against=<old>" }`.
Errors: `409 stale_replace_target` (details `{ "latest_file_id": "<uuid>" }`), plus S1's file errors.

#### S3 · `GET /cases/{case_id}/sources/{source_group_id}`
**Purpose:** All versions of one logical file. **Permission:** `case.read`. Response `200`: `{ "source_group_id": "<uuid>", "versions": [ <SourceFile>, <SourceFile> ] }` (newest first; superseded ones have `label: "Older version"`).

#### S4 · `GET /cases/{case_id}/source-files/{file_id}/content`
**Purpose:** Download or preview the original (decrypted on the fly). **Permission:** `case.read`. Query: `disposition` ∈ `attachment | inline` (`inline` only for PDF). Supports `Range` for PDF.js.

Response `200`/`206`: binary with `Content-Type`, `Content-Disposition`, `Accept-Ranges: bytes`, `X-Content-SHA256`, `Cache-Control: no-store, private`, `X-Content-Type-Options: nosniff`. The server verifies the plaintext SHA-256 after decryption.
Errors: `404` (a non-member asking for the Aravali brief gets exactly the same response as for a missing file), `410 source_unavailable` (missing, undecryptable or hash mismatch; generic body), `416`. The viewer fetches this with the session cookie and hands the bytes to PDF.js; **no tokenised URL is ever issued**. Audit: `source.downloaded` (success or denied).

#### S5 · `GET /cases/{case_id}/source-files/{file_id}/blocks`
**Purpose:** Parsed text blocks, used to render and highlight evidence locators. **Permission:** `case.read`. Query: `page`, `from_ordinal`, `limit`.

Response `200`: `{ "items": [ { "ordinal": 4, "page": null, "heading_path": "1. Effective date", "text": "This agreement takes effect on 15 June 2027." } ] }`

#### S6 · `GET /cases/{case_id}/source-files/{file_id}/reference-check`
**Purpose:** After a replacement, which references remain valid and which need another review. **Computed on demand** from the two files' blocks (nothing stored). **Permission:** `case.read`. Query: `against` (the older file ID, required; must be in the same group).

Response `200`:
```json
{ "from_file": <SourceFile>, "to_file": <SourceFile>,
  "mappings": [
    { "from_ordinal": 8, "from_heading": "3. Confidentiality", "to_ordinal": 6, "to_heading": "2. Confidentiality", "match": "exact", "similarity": 1.0, "verdict": "valid" },
    { "from_ordinal": 6, "from_heading": "2. Liability cap", "to_ordinal": 8, "to_heading": "3. Liability cap", "match": "similar", "similarity": 0.84, "verdict": "needs_review" } ],
  "unmatched_new": [ { "ordinal": 10, "heading": "4. Notice period" } ],
  "impact": { "entries_to_review": ["<evidence entry uuid>"] } }
```
`exact` compares normalised text (clause numbers stripped), so a moved but unchanged clause is `valid`.

---

### 4.6 Documents and versions

A **document** is an editable draft; its saved versions are immutable **revisions** in a graph across branches.

#### D1 · `POST /cases/{case_id}/documents`
**Purpose:** Create an editable document from a source file version, or a blank one. One transaction inserts the document, revision 1 (`kind = import`) and the `main` branch seeded from it. **Permission:** `doc.edit`. **Headers:** `Idempotency-Key`.

Request (import): `{ "mode": "import", "source_file_id": "<uuid>", "title": "Acquisition agreement (working draft)", "folder_path": "Drafts" }`
Request (blank): `{ "mode": "blank", "title": "Draft", "folder_path": "" }`
Response `201`: `{ "document": <Document>, "main_branch": <Branch>, "initial_revision": <RevisionSummary> }`
Errors: `404` (file in another case), `409 name_conflict`, `422 corrupt_file` (DOCX not mappable to blocks).

#### D2 · `GET {DOC}`
**Purpose:** Document with its branches. **Permission:** `case.read`. Response `200`: `{ "document": <Document>, "branches": [ <Branch> ], "origin": <SourceFile>|null }`.

#### D3 · `GET {DOC}/versions`
**Purpose:** Saved-version timeline across branches (live working copies are not versions). **Permission:** `case.read`. Query: `branch_id` (history of that branch: first-parent chain from its head), `kind`, `limit`, `cursor`.

Response `200`: `{ "items": [ { "revision": <RevisionSummary>, "is_head_of": ["<branch uuid>"] } ], "next_cursor": null }`. A merge revision shows both parents.

#### D4 · `GET {DOC}/revisions/{revision_id}`
**Purpose:** One immutable version with full content. **Permission:** `case.read`. Response `200`: `<Revision>` with `ETag: "<content_hash>"` (content never changes, so `If-None-Match` returns `304`). Errors: `404` (revision belongs to another document).

#### D5 · `GET {DOC}/revisions/{revision_id}/export`
**Purpose:** Export a specific revision as DOCX (headings, bold, italic, bullet and numbered lists, Hindi with complex-script properties). **Permission:** `case.read`. Query: `format=docx`.

Response `200`: binary DOCX, `Content-Disposition: attachment`, `X-Revision-Hash: <content_hash>`, `Cache-Control: no-store`. Always built from an immutable revision, so an approved merge revision exports exactly what was approved. Errors: `422` (unsupported format). Audit: `document.exported`.

---

### 4.7 Comments

Comments belong to a branch and are anchored to a stable block ID.

#### CM1 · `GET {BR}/comments`
**Purpose:** Comments on a branch. **Permission:** `case.read`. Query: `status` (`open|resolved`), `block_id`, `anchor_status`, `review_request_id`.

Response `200`: `{ "items": [ <Comment> ] }`. Replies carry `parent_comment_id`. Unresolved comments (deleted block) appear with `anchor_status: "block_unresolved"` and their last-known `quote`.

#### CM2 · `POST {BR}/comments`
**Purpose:** Comment on a paragraph or passage, or reply. **Permission:** `doc.comment` (reviewers included). **Headers:** `Idempotency-Key`.

Request:
```json
{ "anchor_revision_id": "<uuid>", "block_id": "<uuid>",
  "quote": { "text": "INR 4,000,000", "start": 52, "end": 65, "prefix": "...not exceed ", "suffix": "." },
  "parent_comment_id": null, "review_request_id": null,
  "body": "Please confirm this against the client's 19 June request." }
```
Response `201`: `<Comment>` (`anchor_status: "attached"`).
Errors: `404` (revision or parent not in this document and branch), `422` (`block_id` not in the revision, quote offsets outside the block, empty or oversized body).

#### CM3 · `PATCH {BR}/comments/{comment_id}`
**Purpose:** Resolve or reopen. **Permission:** `doc.comment`. Request: `{ "status": "resolved" }` (or `"open"`). Response `200`: `<Comment>`. Idempotent: setting the current status returns `200` unchanged. Audit: `comment.resolved` / `comment.reopened`.

---

### 4.8 Evidence

`evidence_entries` hold extracted values, lawyer corrections, and a partner approval flag. They stay separate columns, so the UI can never show a correction as approved.

#### E1 · `GET /cases/{case_id}/evidence`
**Purpose:** The review table: per field, every supplier with its source link. **Permission:** `case.read`.

Response `200`:
```json
{ "fields": [
  { "field_key": "liability_cap", "status": "conflict",
    "entries": [ <EvidenceEntry>, <EvidenceEntry>, <EvidenceEntry> ] },
  { "field_key": "notice_period", "status": "unknown", "entries": [ <EvidenceEntry> ] } ] }
```
`status` ∈ `single | conflict | unknown`: `conflict` when the current (non-superseded) entries carry different values. Unknown is shown as unknown, **never as 0**. Entries whose source file has a newer version carry `source.label: "Older version"` and still link. Two suppliers of the same value (the v2 finding and a correction, both INR 4,000,000) appear as two entries, each with its own supplier and approval state.

#### E2 · `POST /cases/{case_id}/evidence/extract`
**Purpose:** Run the deterministic extractors on one source file version. Re-running is idempotent. **Permission:** `evidence.correct`.

Request: `{ "source_file_id": "<uuid>" }`. Response `200`: `{ "created": [ <EvidenceEntry> ], "already_present": 3 }`. Errors: `404` (file in another case).

#### E3 · `POST /cases/{case_id}/evidence/corrections`
**Purpose:** A lawyer's correction. It does not alter any extracted entry and is **not** an approval. **Permission:** `evidence.correct`. **Headers:** `Idempotency-Key`.

Request: `{ "field_key": "liability_cap", "value": { "state": "value", "amount_minor": 400000000, "currency": "INR" }, "display_text": "INR 4,000,000", "note": "Client change request of 19 June", "supersedes_entry_id": null }`
Response `201`: `<EvidenceEntry>` (`kind: "correction"`). Errors: `422` (value shape does not match `field_key`; unknown without a reason; empty note), `409 name_conflict` (the superseded entry was already superseded; details give the current one).

#### E4 · `POST /cases/{case_id}/evidence/entries/{entry_id}/approve`
**Purpose:** Partner approval of **one specific value** (unrelated to merge approval). **Permission:** `evidence.approve`. Request: none. Response `200`: `<EvidenceEntry>` with `approval` set. Errors: `409 state_transition_invalid` (already approved and not revoked). Audit: `evidence.approved`.

#### E5 · `POST /cases/{case_id}/evidence/entries/{entry_id}/revoke-approval`
**Purpose:** Withdraw a value approval. **Permission:** `evidence.approve`. Response `200`: `<EvidenceEntry>` with `approval: null` and the revocation recorded. Errors: `409 state_transition_invalid` (not approved).

---

### 4.9 Branches and live editing

Live typing goes over the WebSocket (section 5). The **same operation model is also available over REST (B6)**, which is the fallback if the socket is unavailable. "Autosave" means the working copy is durable on the server; a **revision** is an explicit, idempotent "Save version".

#### B1 · `GET {DOC}/branches`
**Purpose:** Branches with head, version counters and dirty flag. **Permission:** `case.read`. Response `200`: `{ "items": [ <Branch> ] }`.

#### B2 · `POST {DOC}/branches`
**Purpose:** Create a separate branch **from a saved revision** (no revision is created; head and working copy are seeded from it). **Permission:** `doc.edit`. **Headers:** `Idempotency-Key`.

Request: `{ "name": "arjun-liability-cap", "from_revision_id": "<uuid>" }`
Response `201`: `<Branch>` with `ETag: "1"`. Errors: `409 name_conflict` (unique per document), `404` (revision in another document), `422` (name format). The source branch is untouched.

#### B3 · `GET {BR}`
**Purpose:** One branch. **Permission:** `case.read`. Response `200`: `<Branch>` plus `"open_edit_conflicts": 0` and `"open_reviews": ["<uuid>"]`.

#### B4 · `POST {BR}/revisions`
**Purpose:** **Save version**: materialise the working copy into an immutable revision. **Permission:** `doc.edit`. **Headers:** `Idempotency-Key`.

Request: `{ "change_note": "Liability cap to INR 4,000,000", "expected_head_version": 1 }`
Response `201`: `{ "unchanged": false, "revision": <RevisionSummary>, "branch": <Branch>, "superseded_approval_ids": ["<uuid>"] }`
Behaviour: lock the branch row → if the working copy is **clean** (`working_version = saved_version`) create nothing and return `200` with `"unchanged": true` and the current head → otherwise insert the revision (`parent` = old head, `working_version` recorded), move the head with a compare-and-swap on `head_version`, set `saved_version = working_version`, supersede any active approval that depended on this branch (reason `left_head_changed` or `right_head_changed`) and return those reviews to `in_review`, write audit and the key, all in one transaction. After commit the room receives `branch.head_moved`.
Errors: `409 head_version_mismatch` (details `{ "current_head_version": 3, "current_head_revision_id": "<uuid>" }`), `422`. A second save with a **different** key while nothing changed returns `200 unchanged`, so double-clicks create no empty versions.

#### B5 · `GET {BR}/working-copy`
**Purpose:** The current live working copy, used on open and on every reconnect (**there is no log to replay**). **Permission:** `case.read`.

Response `200`:
```json
{ "branch": <Branch>, "blocks": [ { "block_id": "<uuid>", "type": "heading", "level": 2, "runs": [ ... ], "rev": 4 } ],
  "working_version": 5, "saved_version": 3, "head_revision_id": "<uuid>",
  "mode": "edit", "role": "editor", "membership_version": 1 }
```
`mode` is `read` for reviewers. Errors: standard.

#### B6 · `POST {BR}/ops`
**Purpose:** Submit an edit operation (REST equivalent of the WebSocket `ops.submit`). **Permission:** `doc.edit`. No idempotency header: the operation's own `client_id` + `op_id` is the key.

Request:
```json
{ "client_id": "<uuid>", "op_id": "<uuid>", "base_version": 4,
  "changes": [
    { "block_id": "<uuid>", "action": "update", "base_rev": 3,
      "block": { "block_id": "<uuid>", "type": "paragraph", "runs": [ { "text": "…INR 4,000,000.", "bold": false, "italic": false } ] } },
    { "block_id": "<uuid>", "action": "insert", "after_block_id": "<uuid>", "base_rev": 0, "block": { "...": "..." } },
    { "block_id": "<uuid>", "action": "delete", "base_rev": 2 },
    { "block_id": "<uuid>", "action": "move", "after_block_id": "<uuid>", "base_rev": 2 } ] }
```
Response `200`:
```json
{ "status": "conflicted", "duplicate": false, "applied_version": 6, "working_version": 6,
  "applied_block_ids": ["<uuid>"],
  "conflicts": [ { "block_id": "<uuid>", "reason": "block_changed", "theirs": <Block with rev>, "yours": <Block> } ] }
```
`status` ∈ `applied | conflicted`. `duplicate: true` means this `op_id` was already processed and the **original result is returned unchanged**. A conflicted block is **not applied** but both versions are retained (in `edit_ops`).
Rules per block: applied if the server block `rev ≤ base_rev` (or the content is identical); `insert` always applies; conflict when `rev > base_rev` and content differs; update-vs-delete conflicts; delete-vs-delete is a no-op.
Errors: `403 permission_denied` (reviewer), `404` (not a member: **nothing is stored; only an audit row `edit.rejected`**), `413` (op > 256 KB or > 200 changes), `422` (invalid block structure).

#### B7 · `GET {BR}/edit-conflicts`
**Purpose:** Unresolved conflicts retained from ops (typically after an offline reconnect). **Permission:** `case.read`. Query: `status` (`conflicted|resolved`, default `conflicted`).

Response `200`: `{ "items": [ { "op_id": "<uuid>", "author": <UserRef>, "created_at": "...", "status": "conflicted", "conflicts": [ { "block_id": "<uuid>", "theirs": <Block>, "yours": <Block> } ] } ] }`. Both versions are kept permanently.

#### B8 · `POST {BR}/edit-conflicts/{op_id}/resolve`
**Purpose:** Choose the outcome per block. It is applied as a server-recorded op (`origin = conflict_resolution`); nothing is overwritten silently. **Permission:** `doc.edit`.

Request: `{ "resolutions": [ { "block_id": "<uuid>", "choice": "yours" } , { "block_id": "<uuid>", "choice": "custom", "block": <Block> } ] }` (`choice` ∈ `theirs | yours | custom`).
Response `200`: `{ "op_id": "<uuid>", "status": "resolved", "resolution": "kept_yours", "applied_version": 8, "working_version": 8 }`
Errors: `409 edit_conflict_changed` (the block changed again; details contain the new `theirs`), `409 state_transition_invalid` (already resolved), `422`.

---

### 4.10 Diff and merge preview

#### X1 · `GET {DOC}/diff`
**Purpose:** Two-way block-level and word-level diff of two saved revisions of this document. **Permission:** `case.read`. Query: `from`, `to` (revision IDs, required).

Response `200`:
```json
{ "from": <RevisionSummary>, "to": <RevisionSummary>,
  "summary": { "added": 1, "deleted": 0, "modified": 1, "moved": 1, "unchanged": 5 },
  "changes": [
    { "block_id": "<uuid>", "change": "modified", "clause_heading": "2. Liability cap", "before": <Block>, "after": <Block>,
      "word_diff": [ { "op": "equal", "text": "shall not exceed " }, { "op": "delete", "text": "INR 3,000,000" }, { "op": "insert", "text": "INR 4,000,000" } ] },
    { "block_id": "<uuid>", "change": "moved", "moved": { "from_index": 7, "to_index": 5 } } ] }
```
`moved` is detected by `block_id`, so a moved but unedited clause is "moved", not "deleted plus added". Errors: `404` (revision in another document), `422` (`from = to`).

#### X2 · `POST {RV}/previews`
**Purpose:** Compute and **store** the merge preview for the review's **current** branch heads (shared starting copy, both drafts, combined text). Returns the existing row when inputs are unchanged (`UNIQUE (review_request_id, inputs_hash)`). **Permission:** `doc.edit`.

Request: `{ "expected_target_head_version": 2, "expected_source_head_version": 3 }` (both optional guards).
Response `201` (new) or `200` (same inputs): `{ "preview": <Preview>, "warnings": [ { "code": "target_working_copy_dirty", "message": "Unsaved edits on the target branch are not included; save a version before merging." } ] }`
Errors: `409 merge_base_ambiguous` (details list the candidate revision IDs; **nothing is guessed**), `409 merge_base_not_found` (no row is created; an audit entry records the attempt), `409 head_version_mismatch`, `409 state_transition_invalid` (review already merged).
A preview exists only for a unique merge base. Any branch change yields different inputs and therefore a **new** preview.

#### X3 · `GET {RV}/previews/{preview_id}`
**Purpose:** One preview: conflicts, current resolutions and the combined text. **Permission:** `case.read`.

Response `200`: `{ "preview": <Preview>, "result": { "is_complete": true, "result_hash": "<sha256>", "content": [ <Block> ] } }` (`content` and `result_hash` are populated only when every conflict is resolved).

#### X4 · `PUT {RV}/previews/{preview_id}/resolutions`
**Purpose:** Record chosen wording and a reason for each conflict. Resolutions omitted from the request keep their previous value. **Permission:** `doc.edit`. **Headers:** `Idempotency-Key`.

Request:
```json
{ "expected_resolution_version": 0,
  "resolutions": [ { "conflict_id": "<uuid>", "choice": "custom", "chosen_block": <Block>,
    "reason": "Client change request of 19 June sets INR 4,000,000; fraud carve-out kept as drafted." } ] }
```
`choice` ∈ `take_left | take_right | custom | delete` (`chosen_block` required for `custom`; for `take_left`/`take_right` it is copied from the conflict).
Response `200`:
```json
{ "preview": <Preview>, "retained_comment_ids": ["<uuid>", "<uuid>"], "invalidated_approval_id": "<uuid>|null",
  "review": { "state": "in_review", "state_version": 4 } }
```
Effects, one transaction: update `resolutions`, bump `resolution_version`, recompute `result_content`/`result_hash`, **supersede any active approval (`result_changed`) and move the review from `approved` to `in_review`**. The open comments on each resolved clause are recorded with the resolution.
Errors: `409 resolution_version_stale` (details `{ "current_resolution_version": 2 }`), `409 preview_outdated` (heads moved; use X2), `422 reason_required`, `404` (conflict not in this preview), `409 state_transition_invalid` (review merged).

---

### 4.11 Reviews and partner approvals

A review merges the **source** branch ("right") into the **target** branch ("left"). State machine: `draft → in_review → changes_requested ↔ in_review → approved → merged`; the system moves `approved → in_review` automatically when anything approved changes.

#### V1 · `POST {DOC}/reviews`
**Purpose:** Create a review request for two branches. **Permission:** `review.request`. **Headers:** `Idempotency-Key`.

Request: `{ "title": "Liability cap and wording", "description": "", "target_branch_id": "<uuid>", "source_branch_id": "<uuid>" }`
Response `201`: `<ReviewRequest>` (`state: "draft"`). Errors: `409 review_already_open` (details contain the existing `review_id`), `422` (same branch twice), `404` (branch in another document).

#### V2 · `GET {DOC}/reviews`
**Purpose:** List reviews. **Permission:** `case.read`. Query: `state`, `branch_id`. Response `200`: `{ "items": [ <ReviewRequest> ] }`.

#### V3 · `GET {RV}`
**Purpose:** One review with its approval history and a live staleness evaluation. **Permission:** `case.read`. Response `200`: `{ "review": <ReviewRequest>, "approvals": [ <Approval> ], "current_preview_id": "<uuid>|null" }` with `ETag: "<state_version>"`. `stale` is computed from the **current** heads. Superseded approvals show `status_reason` and stay as history.

#### V4 · `POST {RV}/submit`
**Purpose:** Request review (`draft → in_review`) or re-request (`changes_requested → in_review`). **Permission:** `review.request`. Request: `{ "expected_state_version": 1, "note": "Ready for Maya" }`. Response `200`: `<ReviewRequest>`. Errors: `409 state_version_mismatch`, `409 state_transition_invalid`.

#### V5 · `POST {RV}/request-changes`
**Purpose:** Send the review back (`in_review → changes_requested`). **Permission:** `review.request_changes` (editors cannot act on their own request). Request: `{ "expected_state_version": 2, "reason": "Fraud carve-out needs a cap." }`. Response `200`: `<ReviewRequest>`. Errors: `409 state_version_mismatch`, `409 state_transition_invalid`, `422 reason_required`, `403 permission_denied` (own request).

#### V6 · `POST {RV}/approvals`
**Purpose:** Approve **exactly** these two saved revisions and this combined text. **Permission:** `review.approve` (case partner). **Headers:** `Idempotency-Key`.

Request (the client echoes precisely what it reviewed):
```json
{ "expected_state_version": 2, "preview_id": "<uuid>", "resolution_version": 1,
  "left_revision_id": "<uuid>", "right_revision_id": "<uuid>", "base_revision_id": "<uuid>",
  "result_hash": "<sha256>", "comment": "Approved subject to the notice clause being added later." }
```
Response `201`: `{ "approval": <Approval>, "review": { "state": "approved", "state_version": 3 } }`
Checks in one transaction, in this order: (1) review is `in_review` and `state_version` matches; (2) `left_revision_id` equals the target branch's **current** head and `right_revision_id` the source branch's **current** head (and `preview_id` is the current preview); (3) the preview is complete, `resolution_version` equals its current value and `result_hash` equals its current hash; (4) the caller is an active case partner, **re-read now**; (5) no other `active` approval exists (the partial unique would refuse it).
Errors: `409 stale_approval` with details naming what moved:
```json
{ "error": { "code": "stale_approval", "message": "The reviewed content no longer matches the branches.",
  "details": { "mismatches": ["right_head_changed"],
    "current": { "left_revision_id": "<uuid>", "right_revision_id": "<uuid>", "preview_id": "<uuid>", "resolution_version": 2, "result_hash": "<sha256>" } } } }
```
Also `409 conflicts_unresolved`, `409 state_version_mismatch`, `409 state_transition_invalid`, `403 permission_denied` (editors, reviewers). A replay with the same key returns the first `201`. Audit: `review.approved`.

#### V7 · `POST {RV}/approvals/{approval_id}/revoke`
**Purpose:** The partner withdraws an approval (`manual_revoke`); the review returns to `in_review`. **Permission:** `review.approve`. Request: `{ "expected_state_version": 3, "reason": "Need client confirmation." }`. Response `200`: `{ "approval": <Approval>, "review": <ReviewRequest> }`. Errors: `409 approval_not_active`, `409 state_version_mismatch`.

#### V8 · `POST {RV}/merge`
**Purpose:** Execute the approved merge **atomically**. **Permission:** `review.approve` (case partner). **Headers:** `Idempotency-Key`.

Request: `{ "approval_id": "<uuid>", "expected_state_version": 3, "expected_target_head_version": 2, "expected_source_head_version": 3 }`
Response `201` (first execution) or `200` with `Idempotent-Replay: true`:
```json
{ "review": { "state": "merged", "state_version": 5, "merged_at": "...", "merged_by": <UserRef> },
  "approval": <Approval>,
  "merge_revision": <RevisionSummary>,
  "target_branch": <Branch>,
  "carried_comment_ids": ["<uuid>"] }
```
**One transaction (all or nothing):** lock the review, then both branches in ascending ID order → require `approved` with exactly one `active` approval → re-verify both heads and `head_version`s equal the approval → **recompute** the merge from the stored conflicts and resolutions and compare its hash with `approval.result_hash` → re-check the approver is still an active partner → require the target branch clean → insert the merge revision (`parent` = left, `merge_parent` = right) → move the target head (compare-and-swap) and reset its working copy to the merged blocks → consume the approval (`merge_revision_id`) and mark the review `merged` → copy open comments to the target branch → audit and idempotency key → commit. After commit: `working_copy.reset` and `branch.head_moved` to the room.
Errors:
- `409 stale_approval`: heads or combined text changed. The approval is marked `superseded` in the same call, the review returns to `in_review`, and the response includes the new `review`. **No merge occurs.**
- `409 approval_not_active`, `409 state_version_mismatch`, `409 state_transition_invalid`, `409 conflicts_unresolved`, `409 head_version_mismatch` (a guard failed).
- `409 working_copy_dirty`: the target has unsaved edits; details `{ "branch_id": "<uuid>", "working_version": 7, "saved_version": 5 }` (save a version first).
- `409 already_merged` with `{ "merge_revision_id": "<uuid>" }` when the review was merged by a request with a different key.
- `403 permission_denied` (non-partner, or approver lost partner status).

A crash or error at any step rolls the whole transaction back, so branch, review and approval are exactly as before. Audit: `merge.executed`.

#### V9 · `GET {RV}/history`
**Purpose:** State history, read from `audit_log`. **Permission:** `case.read`. Response `200`: `{ "items": [ { "at": "...", "from": "in_review", "to": "approved", "actor": { "kind": "user", "user": <UserRef> }, "reason": null, "cause": null } ] }`. System-made moves show `actor.kind: "system"` and `cause` ∈ `left_head_changed | right_head_changed | result_changed | access_revoked | role_changed`.

---

### 4.12 Restore previous versions

Restore **never edits history**: it appends a new revision whose content equals an earlier one.

#### RS1 · `POST {BR}/restore`
**Purpose:** Create a new head revision (`kind = restore`) with the content of an earlier saved revision of this document. **Permission:** `doc.edit`. **Headers:** `Idempotency-Key`.

Request: `{ "source_revision_id": "<uuid>", "expected_head_version": 3, "change_note": "Restore the version before the fraud carve-out" }`
Response `201`: `{ "revision": <RevisionSummary>, "branch": <Branch>, "restored_from_revision_id": "<uuid>", "superseded_approval_ids": [] }`
Effects, one transaction: require the branch clean, insert the revision (`parent` = current head, `restored_from_revision_id` set), move the head with a compare-and-swap, reset the working copy to the restored content (`working_copy.reset` after commit), supersede an active approval depending on this branch, audit. Earlier revisions, including the one restored from, keep their rows and hashes unchanged.
Errors: `409 head_version_mismatch`, `409 working_copy_dirty`, `409 already_current`, `404` (revision in another document). A merge revision can be restored like any other; **an AI change is undone with this endpoint.**

---

### 4.13 AI suggestions

AI endpoints exist only when the AI slice is built (Day 4). `cases.ai_enabled` must be `true` (always `false` for restricted cases), else `409 ai_disabled`. Reply handling, gate and the eight demo scenarios are described in section 6.8.

#### AI1 · `POST {BR}/ai/requests`
**Purpose:** Ask the assistant to rewrite a selection. **Permission:** `ai.use`. **Headers:** `Idempotency-Key`.

Request:
```json
{ "selection": { "block_id": "<uuid>", "start": 41, "end": 120, "text_hash": "<sha256 of the selected text as the client sees it>" },
  "instruction": "Rewrite for clarity", "context_item_ids": ["<uuid>"], "demo_scenario": "DELAYED_RESULT" }
```
`demo_scenario` is honoured only in demo mode. Response `202`: `<AiRequest>` (`status: "queued"`).
Errors: `409 ai_disabled`, `409 selection_mismatch` (the hash does not match the server's current text for that block; details give the current hash), `404` (context item in another case), `422`.

#### AI2 · `GET /cases/{case_id}/ai/requests/{request_id}`
**Purpose:** Status, progress and proposal (also pushed as `ai.request.updated`). **Permission:** `ai.use` (own request) or partner. Response `200`: `<AiRequest>` with the current `Proposal` if any.

#### AI3 · `GET /cases/{case_id}/ai/requests`
**Purpose:** List requests. **Permission:** `ai.use`. Query: `branch_id`, `status`. Response `200`: `{ "items": [ <AiRequest> ] }` (own requests; partners see all).

#### AI4 · `POST /cases/{case_id}/ai/requests/{request_id}/cancel`
**Purpose:** Cancel a queued, running or waiting request. Later replies are discarded. **Permission:** `ai.use` (own request) or partner. Response `200`: `<AiRequest>` (`cancelled`). Idempotent. Errors: `409 request_not_cancellable` (already completed or failed).

#### AI5 · `POST /cases/{case_id}/ai/requests/{request_id}/retry`
**Purpose:** Retry a failed request on the **current** text: `attempt_no + 1`, new attempt token, selection hash and input version refreshed. **Permission:** `ai.use`. **Headers:** `Idempotency-Key`. Response `202`: `<AiRequest>` (`queued`). Errors: `409 state_transition_invalid` (not failed), `409 selection_mismatch` (the block was deleted).

#### AI6 · `POST /cases/{case_id}/ai/requests/{request_id}/accept`
**Purpose:** Apply the pending proposal. The gate is re-run, the text is applied as a normal edit, and a version is saved (`kind = ai_accept`). **Permission:** `ai.use`. **Headers:** `Idempotency-Key`.

Request: `{ "change_note": "Accepted AI rewrite of the liability sentence" }`
Response `201`: `{ "request": <AiRequest>, "proposal": <Proposal>, "revision": <RevisionSummary>, "branch": <Branch> }`
Errors: `409 proposal_stale` (details `{ "reason": "selection_changed" }`; offers retry), `409 context_changed`, `409 proposal_not_pending` (already accepted, rejected or cancelled), `409 ai_disabled`, `404`/`403` if the caller lost access. Accepting changes the branch head, so it supersedes an active approval exactly like a human save. A replay returns the first `201`.

#### AI7 · `POST /cases/{case_id}/ai/requests/{request_id}/reject`
**Purpose:** Reject the pending proposal. **Permission:** `ai.use`. Request: `{ "reason": "Too informal" }` (optional). Response `200`: `<AiRequest>` (`completed`, proposal `rejected`). Errors: `409 proposal_not_pending`.

#### AI8 · `GET /cases/{case_id}/ai/context-items`
**Purpose:** Case instructions and facts with their source. **Permission:** `ai.use`. Response `200`: `{ "items": [ { "id": "<uuid>", "kind": "instruction", "title": "...", "body": "...", "version": 1, "source": { "source_file_id": "<uuid>", "block_ordinal": 4, "quote": "..." } | null, "updated_at": "..." } ] }` (tombstoned items excluded).

#### AI9 · `POST /cases/{case_id}/ai/context-items`
**Purpose:** Add a context item (typed, or sourced from a file block). **Permission:** `ai.use`. Request: `{ "kind": "instruction", "title": "Plain-English wording", "body": "...", "source": null }`. Response `201`: the item (`version: 1`). Errors: `404` (source file in another case), `422`.

#### AI10 · `PATCH /cases/{case_id}/ai/context-items/{item_id}`
**Purpose:** Edit an item; `version` increments (so in-flight requests that used the older version become "context changed"). **Permission:** `ai.use`. Request: `{ "title": "...", "body": "..." }`. Response `200`: item with the new `version`.

#### AI11 · `DELETE /cases/{case_id}/ai/context-items/{item_id}`
**Purpose:** Tombstone an item (`deleted_at`). In-flight requests that used it are marked stale on delivery. **Permission:** `ai.use`. Response `204`.

#### AI12 · `POST /cases/{case_id}/ai/requests/{request_id}/demo`
**Purpose:** Demo controls to trigger the scripted behaviours deterministically. **Permission:** `ai.use`. **Available only when `DEMO_MODE=true`**; otherwise `404`.

Request: `{ "action": "release" }` (`release | redeliver_duplicate | redeliver_old_attempt`). Response `200`: `{ "delivered": true }`. These only change **when and how often the provider delivers**; every acceptance check is real application code.

---

### 4.14 Audit and health

#### AU1 · `GET /cases/{case_id}/audit`
**Purpose:** Case audit log (append-only, attributable to person, case and version). **Permission:** `audit.read`. Query: `action` (prefix), `outcome`, `actor_id`, `entity_type`, `entity_id`, `from`, `to`, `limit`, `cursor`.

Response `200`: `{ "items": [ <AuditEvent> ], "next_cursor": null }`. `details` holds IDs, versions, counts and reason codes only: never document text, restricted filenames or secrets. No write endpoint exists.

#### H1 · `GET /health`
**Purpose:** Liveness and database readiness. **Permission:** public, no data. Response `200`: `{ "status": "ok" }`; `503 service_unavailable` when the database is unreachable.

---
