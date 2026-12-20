# Vaidh Workspace — System Architecture (FINAL, 4-day scope)

**Replaces:** `VAIDH_SYSTEM_ARCHITECTURE.md`. **Companions:** `VAIDH_DATABASE_SCHEMA_FINAL.md` (21 tables), `VAIDH_API_CONTRACTS_FINAL.md`, `VAIDH_4_DAY_IMPLEMENTATION_PLAN.md`, `VAIDH_SCHEMA_REDUCTION_REPORT.md`.
**Style:** modular monolith. **Priorities:** security → data integrity → a working end-to-end application in 4 days.
**Status:** architecture only. No application code.

## Contents

1. [What changed and why](#1-what-changed-and-why)
2. [Final technology stack](#2-final-technology-stack)
3. [Architecture](#3-architecture)
4. [Authentication and RBAC](#4-authentication-and-rbac)
5. [Document storage and processing](#5-document-storage-and-processing)
6. [Collaborative editing and offline recovery](#6-collaborative-editing-and-offline-recovery)
7. [Revisions, branching, three-way merge, review and approval](#7-revisions-branching-three-way-merge-review-and-approval)
8. [Comments and evidence](#8-comments-and-evidence)
9. [AI suggestions (thin slice)](#9-ai-suggestions-thin-slice)
10. [Critical scenarios](#10-critical-scenarios)
11. [Folder structure and module rules](#11-folder-structure-and-module-rules)
12. [Decisions, trade-offs, postponed work](#12-decisions-trade-offs-postponed-work)

---

## 1. What changed and why

| Area | Before (5-day design) | Now (4-day design) | Why |
|---|---|---|---|
| Tables | 48 | **21** (18 core + 3 AI) | Each table needed models, migrations, constraints, tests |
| Collaboration | Yjs CRDT, pycrdt on the server, epochs, snapshots, overlap notices | **Block-level, server-authoritative sync** with per-block versions | pycrdt seeding/extraction and a custom Yjs protocol were the largest schedule risk |
| Offline | y-indexeddb and CRDT convergence | Browser-stored op queue, resent with original IDs; conflicts are explicit | Same user guarantee ("nothing silently lost") with no CRDT |
| Tenancy | firm memberships plus case memberships | `users.firm_id` + `case_memberships` | The seed gives each user one firm |
| Folders, clients | Separate tables and CRUD | A `folder_path` text column and `cases.client_name` | CRUD for these is not an assignment workflow |
| Merge storage | 5 tables | `merge_previews` (JSONB) + `approvals` | Same guarantees, far less plumbing |
| API | ~110 endpoints planned | ~70 (about 55 core) | Endpoints for removed features dropped |

**Unchanged:** the technology stack (minus Yjs/pycrdt), the two-level authorisation model, immutable revisions, branch heads, three-way merge on stable block IDs, approval bound to exact versions and a content hash, atomic merge, encrypted originals, audit log.

### Requirements that drive the design (from the supplied pack)

| Finding | Consequence |
|---|---|
| v2 agreement **reorders clauses** and adds a notice clause | Stable block IDs; the reference check maps old clauses to new ones |
| v1 has **no notice clause**; terms say none is agreed | Evidence values are tri-state: value, conflict, unknown. Unknown is never 0 |
| Terms **conflict** with v1 | Every supplier of a value is kept with its own source link |
| Client note mixes **Hindi + bold/italic + lists** | Canonical blocks carry inline marks and list semantics; export sets complex-script properties |
| PDFs have **embedded text** | No OCR; PDF.js preview plus server-side text extraction |
| AI scenarios are **scripted outputs only** | Permission, version and attempt gates are real code; only timing and outcome are scripted |
| Deliverables beyond code (README, video, written answers) | Keep the code small and explainable |

---

## 2. Final technology stack

| Layer | Choice | Notes |
|---|---|---|
| Frontend | Next.js (client-side SPA), React, TypeScript strict, Tailwind, **TipTap** | No SSR data fetching, no Next API routes. TipTap with a block-ID attribute on every block |
| PDF preview | PDF.js | Bytes fetched from the authorised endpoint, never a tokenised URL |
| Offline queue | Browser `localStorage` (or IndexedDB API directly) | Pending ops only; cleared on logout. No library |
| Backend | Python 3.12, FastAPI, uvicorn (**1 worker**), Pydantic v2 | |
| ORM and migrations | SQLAlchemy 2.0 async, Alembic | Async everywhere; explicit transactions |
| Database | PostgreSQL 16 (Docker Compose, Postgres only) | Row locks, unique constraints, recursive CTE, JSONB, `tsvector` |
| Realtime | Native FastAPI WebSockets | One room per branch; same operation model also exposed over REST |
| Documents | python-docx + lxml (import/export), pdfplumber (PDF text), defusedxml | |
| Security libs | `cryptography` (AES-GCM, envelope keys), `argon2-cffi` | |
| AI | `AIProvider` interface + `DemoProvider` reading `ai_cases.json`, in-process async worker | |
| Tests | pytest + httpx (+ Starlette WebSocket test client), Vitest for the merge/diff helpers | A single Playwright script for the demo is optional |
| Tooling | Makefile (`setup`, `seed`, `reset`, `test`), `.env.example`, ruff | |

**Removed from scope:** Yjs, `pycrdt`, `y-indexeddb`, `import-linter`, TanStack Query, `openapi-typescript`. **Nothing new was added.**

### Technically risky items and early feasibility tests

| Risk | Early test (time-boxed) | Pass condition | If it fails |
|---|---|---|---|
| **Real-time collaboration (was Yjs/pycrdt)** | Replaced by a design that needs no CRDT. Remaining risk: applying remote block changes in TipTap without disturbing the local cursor. **Day 2 afternoon, 90 min** | Two browsers: a remote change to another block appears live; typing in the same block is never overwritten | Fall back to REST ops with 2-second polling (the op model is identical) |
| TipTap ↔ canonical blocks with stable IDs | **Day 2 morning, 60 min** | Round trip: DOCX → blocks → TipTap → blocks keeps IDs, bold/italic, lists, Hindi | Restrict to paragraph, heading and list node types |
| DOCX import/export incl. Hindi | **Day 2 morning** (same spike) | Client note round trip keeps marks and Devanagari | Export plain runs; document the limitation |
| Three-way merge engine | Pure function, unit tests first (**Day 2 evening or Day 3 morning**) | Table-driven cases pass (moves, edit+move, conflicts, delete vs edit) | Reduce to "same block changed on both sides = conflict" |
| PDF text extraction (pdfplumber) | **Day 2** with upload | The four supplied PDFs yield block text with page numbers | Page-level blocks only |

**Collaboration decision.** A Yjs/pycrdt implementation needs server-side construction of TipTap-shaped Yjs documents, extraction back to canonical blocks, a custom ack/dedupe protocol, snapshots and epochs, and a browser binding, and it still garbles same-sentence edits. The block-level design below preserves document integrity, meets the assignment's "combine safely or let users resolve the conflict" rule, and is implementable in about a day. Yjs remains a documented upgrade path (section 12.3).

---

## 3. Architecture

### 3.1 Diagram

```mermaid
flowchart LR
  subgraph Browser["Browser - Next.js, TypeScript, Tailwind"]
    UI["App shell, cases, workspace, search"]
    ED["TipTap editor with block IDs"]
    SYNC["Sync client: op queue in localStorage, per-block rev"]
    PDFV["PDF.js viewer"]
    RV["Review, merge and approval UI"]
    AIP["AI panel"]
  end

  subgraph API["FastAPI modular monolith - single process"]
    REST["REST routers"]
    WSG["WebSocket gateway - room per branch"]
    POL["access: CasePolicy - single authz chokepoint"]
    ID["identity + cases + invitations"]
    FIL["files: upload, encryption, parsing, evidence"]
    DOC["documents: revisions, branches, edit sync, comments"]
    MRG["merge: engine, previews, reviews, approvals"]
    AIM["ai: request lifecycle + reply gate"]
    AUD["audit + idempotency"]
  end

  DB[("PostgreSQL - 21 tables")]
  DEMO["Demo AI provider - ai_cases.json"]

  UI --> REST
  RV --> REST
  AIP --> REST
  PDFV --> REST
  ED <--> SYNC
  SYNC <--> WSG
  SYNC -.->|"fallback"| REST
  REST --> POL
  WSG --> POL
  POL --> ID
  REST --> FIL
  REST --> DOC
  REST --> MRG
  REST --> AIM
  WSG --> DOC
  MRG --> DOC
  AIM --> DOC
  AIM --> DEMO
  ID --> DB
  FIL --> DB
  DOC --> DB
  MRG --> DB
  AIM --> DB
  AUD --> DB
```

### 3.2 Backend modules

Each module has `router.py`, `service.py`, `models.py`, `schemas.py`. Modules call each other only through `service`.

| Module | Owns (tables) | Responsibilities |
|---|---|---|
| `identity` | `firms`, `users`, `sessions`, `cases`, `invitations`, `case_memberships` | Login, sessions, case CRUD, members, invitations, `CasePolicy` |
| `files` | `source_files`, `evidence_entries` | Upload validation, encryption, parsing, download, search, extraction, corrections, evidence approval, reference check |
| `documents` | `documents`, `revisions`, `branches`, `edit_ops`, `comments` | Import/export, branches, save version, restore, working-copy sync, comments |
| `merge` | `review_requests`, `merge_previews`, `approvals` | Pure three-way engine, previews, resolutions, review state machine, approval, atomic merge |
| `ai` | `ai_requests`, `ai_replies`, `case_context_items` | Request lifecycle, context, gate, provider adapter (Day 4) |
| `platform` | `idempotency_keys`, `audit_log` | Idempotency replay, audit writes, config, crypto helpers |

Dependency direction: `identity` → `files` → `documents` → `merge`; `ai` uses `documents`. `merge`'s engine is a **pure function** (no database, no I/O).

### 3.3 Frontend features

`auth`, `cases` (list, members, invitations), `workspace` (tree from `folder_path`, upload, search), `source-viewer` (PDF.js, DOCX text, evidence highlights), `editor` (TipTap, block IDs, sync client, comments), `versions` (history, diff, restore), `evidence` (review table), `reviews` (preview, conflict resolver, approval, merge), `ai` (panel, Day 4).

---

## 4. Authentication and RBAC

- **Sessions:** opaque random token in an HttpOnly, `SameSite=Lax` cookie, stored hashed (`sessions`), idle and absolute expiry. Passwords use Argon2id. The CSRF token is **derived** (HMAC of the session ID with a server secret), so nothing extra is stored. State-changing requests must send it in `X-CSRF-Token`.
- **Two checks on every request:** `users.firm_id` (the user's firm; guests are `firm_role = guest`) and an active `case_memberships` row for the case. There is **no implicit firm-partner access**: seeing a case's content always needs a case membership.
- **One chokepoint:** `CasePolicy.require(user, case_id, permission)` as a FastAPI dependency, reused by the WebSocket gateway and service layer. It reads the database every time (no caching). Resources are resolved **through the case** (document and branch must belong to it), and every denial for a non-member returns the same 404. A member without the permission gets 403.
- **Permission matrix:**

| Action | Partner | Editor | Reviewer |
|---|---|---|---|
| Read, search, preview, download, export | ✓ | ✓ | ✓ |
| Upload, import, edit, branch, save version, restore | ✓ | ✓ | |
| Comment, resolve, reopen | ✓ | ✓ | ✓ |
| Request review, resolve conflicts, correct evidence | ✓ | ✓ | |
| Request changes | ✓ | ✓ (not own) | ✓ |
| **Approve, merge, approve evidence value** | ✓ | | |
| AI request, accept, case AI context | ✓ | ✓ | |
| Members, invitations, case settings, audit | ✓ | | |

- **Invitations:** 256-bit token stored as a hash, expiry, email-bound. Redemption is a single conditional `UPDATE` (unused, unexpired, unrevoked), which makes it single-use under concurrency; it creates the guest user (if new) and the membership in the same transaction.
- **Revocation:** removal sets `case_memberships.status = revoked` and bumps its version. The WebSocket hub immediately notifies and closes that user's sockets, and **every edit is also checked against the database inside its own transaction**, so a stale hub still cannot write. Active approvals by the user are superseded.
- **Stated limit:** revocation cannot erase what a user already downloaded or has in their browser.

---

## 5. Document storage and processing

- **Upload pipeline** (one transaction): extension allowlist, magic-byte check (DOCX is a zip containing `word/document.xml`; PDF starts with `%PDF`), size cap 20 MiB, zip-bomb limits, `defusedxml` → SHA-256 → AES-GCM encryption with a per-file key wrapped by `MASTER_KEY` (AAD = file ID + case ID) → parse into `blocks` + `search_text` → insert **one immutable `source_files` row**.
- **Versions:** a replacement is a new row in the same `source_group_id` that points at the one it replaces. The old row is untouched and shown as "Older version". Rename, move and archive of sources are postponed.
- **Canonical block model:** ordered blocks `{block_id, type, level, list, lang, runs[{text, bold, italic}]}`; numbering is computed on render and export; text is NFC-normalised. `content_hash` = SHA-256 of the canonical serialisation.
- **Export:** always from an immutable revision (`revisions.content`), so an approved merge revision exports exactly what was approved. Hindi runs get complex-script font properties.
- **Download:** decrypts on the fly, verifies the SHA-256, supports `Range` for PDF.js, sends `Cache-Control: no-store`. A missing or corrupt file returns a generic "source unavailable".
- **Honest limit:** original files are encrypted at rest; parsed text and revisions are plaintext in PostgreSQL because search needs them. State this in the README.

---

## 6. Collaborative editing and offline recovery

### 6.1 Model

- Each **branch** holds the live **working copy** (`working_content`): the ordered blocks, each with a `rev` (the `working_version` at which it last changed). `working_version` increments on every applied edit; `saved_version` is the `working_version` at the last save. **Dirty ⇔ `working_version > saved_version`.**
- The editor (TipTap) edits locally. The sync client groups changes by block and sends an **op**: `{op_id, client_id, base_version, changes:[{block_id, action: insert|update|delete|move, block, after_block_id, base_rev}]}`. `base_rev` is the block `rev` the client based its change on.
- The server **locks the branch row**, then for each change:

| Situation | Result |
|---|---|
| Block unchanged on the server since `base_rev` (or the new content is identical) | Applied; block `rev` = new `working_version` |
| `insert` | Always applied (new block ID) |
| Server block `rev` > `base_rev` and content differs | **Conflict** for that block: not applied; both versions retained |
| update vs delete, delete vs update | Conflict |
| delete vs delete | No-op |
| `move` of a block whose `rev` changed | Conflict |

- Applied changes are committed to `branches.working_content` and the op is inserted into `edit_ops` **before** the ack is sent. An op with some conflicts is applied partially (`status = conflicted`) and keeps `conflicts = [{block_id, theirs, yours}]`. **No text is ever discarded or interleaved.**
- Accepted changes are broadcast to the other connections in the room. Presence is ephemeral (never stored); identities are stamped by the server.

```mermaid
sequenceDiagram
  participant C as Client
  participant G as WS gateway
  participant P as CasePolicy
  participant DB as PostgreSQL
  participant O as Other clients

  C->>G: ops.submit(op_id, base_version, changes)
  G->>P: re-check current membership and role
  alt access removed or reviewer
    G-->>C: nack(access_revoked or read_only), nothing stored
  else allowed
    G->>DB: lock branch row, check op_id uniqueness
    alt duplicate op_id
      DB-->>G: existing result
      G-->>C: ack(duplicate, original applied_version)
    else new op
      G->>DB: apply per-block rev checks, update working copy, insert edit_ops, commit
      G-->>C: ack(applied or conflicted, applied_version, conflicts)
      G-->>O: ops.applied(author, version, changes)
    end
  end
```

### 6.2 Offline recovery and reconnection

1. While offline or disconnected the client keeps unacked ops in browser storage (cleared on logout).
2. On reconnect it sends `hello`; the server replies `ready` with the **full working copy** (blocks with `rev`), current versions and the caller's role. There is no log replay.
3. The client **rebases**: any pending op whose blocks changed on the server is resent as is; the server decides per block using `base_rev`.
4. Resent ops keep their `op_id`s, so duplicates are re-acked without being re-applied.
5. Conflicts return in the ack. The UI shows "yours" and "theirs" side by side; the user resolves each (keep theirs, keep yours, or edit), which is submitted as a server-recorded resolution op.
6. If access was removed while offline, ops are **rejected and not stored**; the user's local text stays visible read-only with "not saved".
7. If a merge or restore reset the branch, the server sends `working_copy.reset`; unsent ops against changed blocks come back as conflicts (nothing is lost).

**Close codes:** `4401` session invalid, `4403` access revoked, `4404` room not found or not permitted (uniform), `4429` rate limited; normal drops (`1006`/`1001`/`1012`) trigger reconnect with jittered backoff.

### 6.3 Fallback ladder (decided in advance)

| Level | Feature | Delivered when |
|---|---|---|
| **1 (must)** | Working copy persisted on the server; ops with ack, dedupe, conflicts; **REST op endpoint**; reload/poll shows others' changes | Day 3 morning |
| **2** | WebSocket push of applied ops, presence, `access.revoked` | Day 3 midday |
| **3** | Offline queue and reconnect rebase | Day 3 afternoon |

If Level 2 slips, Level 1 plus 2-second polling is a complete, correct collaboration feature.

---

## 7. Revisions, branching, three-way merge, review and approval

- **Revisions** are immutable: `parent_revision_id`, plus `merge_parent_revision_id` for merges. Branches are head pointers; creating a branch inserts no revision. **Save version** materialises the working copy into a revision (`kind = checkpoint`) and moves the head with a compare-and-swap on `head_version`; a clean branch returns `unchanged` and creates nothing. **Restore** appends a revision whose content equals an earlier one.
- **Merge base:** the unique lowest common ancestor of the two heads, found by a recursive walk over the two parent columns. Zero or several candidates means **stop and explain** (no preview is created).
- **Merge engine** (pure function `(base, left, right) → merged blocks + conflicts`, matched by `block_id`):

| Situation | Result |
|---|---|
| One side changed content | Take it |
| One side moved, the other edited | Both apply |
| Same block changed differently on both sides | **Conflict** |
| Delete vs edit | **Conflict** |
| Both moved the same block differently | **Conflict** |

  Edits inside one block never merge at sub-block level. The UI groups conflicts under the nearest heading (clause).
- **Preview and resolutions:** `merge_previews` holds the three revisions, the computed conflicts, the current resolutions (choice, wording, mandatory reason, retained open comments) and `resolution_version`. Editing a resolution bumps `resolution_version`, recomputes `result_hash`, and supersedes any active approval.

```mermaid
stateDiagram-v2
  [*] --> Draft
  Draft --> InReview: submit
  InReview --> ChangesRequested: request changes
  ChangesRequested --> InReview: submit again
  InReview --> Approved: partner approves exact preview
  Approved --> InReview: head or result changed, approval superseded
  Approved --> Merged: atomic merge
  Merged --> [*]
```

- **Approval** binds `(preview, resolution_version, left, right, base, result_hash)` and the approving partner. The server accepts it only if left and right equal both branches' **current** heads and the hash equals the preview's current hash.
- **Stale invalidation:** any head move on either branch (save, restore, merge, AI accept) or any resolution change supersedes the active approval **in the same transaction** and returns the review to `in_review`. Superseded approvals stay as history.
- **Atomic merge** (one transaction): lock review, then both branches in ID order → require `approved` with one `active` approval → re-verify heads and versions → **recompute** the merge from stored inputs and resolutions and compare its hash with the approval → re-check the approver is still a partner → require the target branch clean → insert the merge revision → move the target head → reset the working copy → consume the approval and mark the review `merged` → copy open comments → audit → commit. Failure at any step rolls everything back. A repeat returns the stored result.

---

## 8. Comments and evidence

- **Comments** live in the database, anchored to `(branch, block_id, anchor revision)` with an optional quote selector. Moving a block keeps its comments. Deleting a block flips them to `block_unresolved` with the last-known quote, and they are **never fuzzily re-attached**. Open comments are copied to the target branch on merge. Reviewers (guests) can comment, resolve and reopen.
- **Evidence** (`evidence_entries`): deterministic extractors (dates, INR amounts, notice periods) run on a **source file version** and store typed values, a qualifier (`stated`/`proposed`), the quote and offsets. Per field the table shows a value, a **conflict**, or **unknown**. Lawyer corrections are separate rows with a mandatory note; partner approval is separate columns on the row. A correction is never shown as approved. A trigger verifies that every quote really sits at its stated offsets.
- **After a replacement (v2):** the reference check is computed on demand from both files' blocks (exact text → valid even if moved; changed → needs review; new → unmatched). Old findings stay linked to the old file and are labelled "Older version".

---

## 9. AI suggestions (thin slice)

- **Request** captures branch, selected block and span, a hash of the selected text, the working version, and the context items (with versions). Status: queued → running → waiting_for_review → completed, or failed, cancelled.
- **Worker:** in-process async task. A startup reconciler fails interrupted requests so the UI can offer retry.
- **Demo provider** reads `ai_cases.json` to script delay, failure, duplicate and late delivery (`demo_scenario`). A small rule-based rewriter produces the text. All gates below are real code.

```mermaid
flowchart TD
  A["Reply delivered, or Accept clicked"] --> B{"Attempt number and token current?"}
  B -- no --> X1["Record hash only: stale attempt"]
  B -- yes --> C{"Request still queued or running?"}
  C -- no --> X2["Discard: cancelled, failed or completed"]
  C -- yes --> D{"provider_reply_id already seen?"}
  D -- yes --> X3["Increment delivery_count only"]
  D -- no --> E{"Requester still allowed and AI enabled?"}
  E -- no --> X4["Block: drop payload"]
  E -- yes --> F{"Context versions unchanged?"}
  F -- no --> X5["Keep text, mark stale: context changed"]
  F -- yes --> G{"Selected text hash unchanged?"}
  G -- no --> X6["Keep text, mark stale: selection changed; offer retry"]
  G -- yes --> H["Proposal pending review"]
```

- **Accept** re-runs the gate, applies the text as a normal edit through the working copy, and saves a version (`kind = ai_accept`) with a note. This follows the same permission, version and review rules as a human edit, so it supersedes any approval just like a human save. Note: the saved version includes whatever else is currently in the shared working copy.
- **Undo** is the ordinary Restore of the previous revision (no dedicated endpoint).
- **Egress control:** `cases.ai_enabled` (forced off for restricted cases) and a fixed provider allowlist (`demo`). Only the selection, instruction and chosen context items are sent.

---

## 10. Critical scenarios

| Scenario | Mechanism | Invariant / test |
|---|---|---|
| **Concurrent edits** | Per-block `rev` check under the branch row lock; conflicts retained | Two writers on one paragraph: one applied, the other returned as a conflict with both texts |
| **Backend restart** | Working copy and ops are in PostgreSQL; merge is one transaction; AI reconciler | Kill during merge: complete merge or intact pre-merge state |
| **Duplicate saves** | `UNIQUE (branch, client, op)`; `Idempotency-Key` replay; clean branch returns `unchanged` | Lost ack, resend: one op and one revision |
| **Permission revocation** | Socket close `4403`; every write re-checks membership; approvals superseded | Offline edit after removal: rejected, nothing stored, UI says "not saved" |
| **Immutable revisions** | No update path (grants + trigger); restore appends | Hashes unchanged after a restore |
| **Merge conflicts** | Conflicts stored with both texts; reason required | Cannot approve or merge with unresolved conflicts |
| **Stale approvals** | Approval bound to heads and `result_hash`; merge recomputes | Branch edit after approval: merge refused, approval kept as history |
| **Delayed AI** | Attempt, status, permission, context and selection-hash gate at delivery and accept | Edit and save, then late reply: marked stale, current text untouched |

---

## 11. Folder structure and module rules

```
backend/
  app/
    main.py  config.py
    core/        db, security (sessions, hashing, csrf), crypto, errors, logging
    modules/
      identity/  files/  documents/  merge/  ai/  platform/
        (each: router.py service.py models.py schemas.py)
      documents/blocks.py     canonical block model and hashing
      merge/engine.py         pure three-way function
      files/extractors.py     deterministic evidence extractors
  alembic/
  scripts/       seed.py  reset.py
  tests/         unit/  integration/
  sample_data/
frontend/
  src/
    app/         login, cases/[caseId]/{workspace, documents/[docId], reviews/[id], evidence, members}
    features/    auth cases workspace source-viewer editor versions evidence reviews ai
    lib/         api client, ws client, sync queue
docker-compose.yml  Makefile  .env.example  README.md
```

**Rules:** modules call each other only through `service`; `merge/engine.py` has no database or I/O imports; every router depends on `CasePolicy`; no query touches a case-scoped table without a `case_id` condition.

---

## 12. Decisions, trade-offs, postponed work

### 12.1 Decisions

| # | Decision | Alternative rejected | Reason |
|---|---|---|---|
| 1 | Modular monolith, one process, one worker | Separate collab service | One transaction boundary, simple local run |
| 2 | Block-level server-authoritative sync | Yjs/pycrdt CRDT | Removes the biggest schedule risk; conflicts are explicit instead of garbled |
| 3 | Working copy stored on the branch row | Append-only CRDT log plus snapshots | Restart-safe with one column; no log replay |
| 4 | Revisions immutable, two parent columns | Junction table | At most two parents; one fewer table |
| 5 | Block-level merge on stable IDs | Sub-block text merge | Matches "clause by clause"; conservative |
| 6 | Opaque server sessions, derived CSRF | JWT | Instant revocation; nothing stored for CSRF |
| 7 | No implicit firm-partner access | Firm-wide partner visibility | Strict confidentiality for the restricted case |
| 8 | Merge and approval partner-only | Editors may merge | Fewer paths to audit |
| 9 | Originals in PostgreSQL `bytea` (inside `source_files`) | Filesystem or S3 | Atomic with metadata, trivial reset |
| 10 | Evidence in one table | Three tables | Same guarantees via columns and triggers |
| 11 | Merge preview as one JSONB working row | Five normalised tables | Computed snapshots are never queried relationally |
| 12 | RLS built last | RLS first | Defence in depth, not a dependency |

### 12.2 Trade-offs accepted

- **Two people typing in the same paragraph at the same time:** the second submission becomes a visible conflict rather than a character-level merge. Safer for legal text, less fluid than a CRDT.
- **Same-paragraph merge conflicts:** two edits to different sentences of one paragraph still conflict.
- **Shared working copy:** "Save version" captures everyone's unsaved changes on that branch.
- **Single worker:** restart-safe but not horizontally scalable.
- **No rename/move/archive** of sources or documents, and no history of AI context edits.

### 12.3 Postponed (not built in 4 days)

Yjs/CRDT collaboration (upgrade path: add an update-log table and a room state column, keep `working_content` as the revision source); folder CRUD; client entities; multi-firm users; dedicated AI undo and feedback; source rename/archive; master-key rotation; password change and session list; case-wide activity feed beyond the audit endpoint; stored merge-resolution history; row-level security if time runs out.

### 12.4 README assumptions

Merge and approval need the partner role. Reviewers can comment and request changes but not edit. Seed passwords are local-only and documented. Dates in the documents belong to the June–July 2027 case story. Single-process only. Parsed text is plaintext in the database. Revocation cannot recall downloaded files. Unfinished items, reused libraries and AI assistance are listed explicitly, as the assignment requires.
