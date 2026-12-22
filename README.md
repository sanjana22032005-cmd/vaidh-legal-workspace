# VAIDH Legal Workspace

VAIDH Legal Workspace is a secure, multi-tenant legal document management, collaborative drafting, evidence verification, and partner approval platform built with React, TypeScript, FastAPI, and PostgreSQL.

## Problem Statement and Motivation

Legal teams routinely pass Word and PDF drafts over email, losing track of which clause came from which source version, who approved a revision, and whether edits silently overwrote a colleague's work. VAIDH addresses this by providing:

- Strict firm-level and case-level access isolation backed by PostgreSQL constraints and server-side policy checks.
- Immutable document revisions with stable block identifiers, branching, three-way merge previews, and explicit conflict resolution.
- Encrypted storage of original PDF and DOCX source files alongside parsed, searchable clause blocks.
- Proposal-only AI drafting assistance that is disabled on restricted cases and never modifies a legal document without explicit human acceptance.
- Append-only audit logging for accountability across sensitive case actions.

## Core Features

- **Multi-tenant case management:** Firm-isolated cases (`open` / `closed`), restricted-case mode (automatically disables AI), case settings with `ETag` / `If-Match` optimistic concurrency.
- **Role-based access control & invitations:** Case roles (`partner`, `editor`, `reviewer`), firm roles (`partner`, `member`, `guest`), single-use expiring invitation tokens, and immediate WebSocket revocation when membership changes.
- **Encrypted source file management:** PDF and DOCX upload, content/magic-byte validation, XXE/zip-slip/zip-bomb defenses, AES-256-GCM envelope encryption in PostgreSQL, authorized downloads with `Range` support, version replacement, and reference checks across revisions.
- **Structured drafting & revision history:** TipTap-based block editor supporting paragraphs, headings, ordered/unordered list items, bold/italic runs, and bilingual English/Hindi (`lang="hi"`) text, immutable revisions, branching, DOCX export, two-way block/word diffs, and restore flows.
- **Real-time collaboration:** Native FastAPI WebSocket room hub with presence, cursor block tracking, edit acknowledgements, deduplication, offline operation recovery, and automatic REST polling fallback.
- **Review & atomic three-way merge:** Lowest common ancestor (LCA) calculation, deterministic three-way merge, merge previews, clause-level conflict resolution, partner-only approvals bound to exact branch heads and `result_hash`, stale-approval invalidation, and transactional merge execution.
- **Evidence extraction & review:** Tri-state evidence fields (extracted values, conflicts across sources, or explicit unknown with reason — never zero), lawyer corrections, and partner approvals.
- **AI-assisted drafting & review:** Optional Google Gemini integration (`google-genai`) and deterministic local `DemoProvider` covering 8 editor actions (`rewrite`, `summarize`, `explain`, `draft`, `suggest`, `fix_grammar`, `improve_clarity`, `change_tone`), case context items, staleness checks, and explicit accept/reject workflows.
- **Persistent notifications & cross-case Recent Activity:** PostgreSQL-backed user/firm-scoped notifications with mark read/unread, mark all read, delete, and keyset pagination; authorized cross-case Recent Activity feed derived from `audit_log`.
- **Error monitoring:** Optional Sentry integration for both backend (`sentry-sdk`) and frontend (`@sentry/react`) with aggressive secret, PII, and legal-content scrubbing.

## Frontend Architecture and Technology Stack

- **Framework & routing:** React 19, TanStack Start / TanStack Router, Vite 8
- **Language & styling:** TypeScript (strict), Tailwind CSS v4, Radix UI / shadcn-style primitives, Lucide icons
- **Document & PDF tooling:** TipTap (flat canonical block model with stable `block_id`), PDF.js (loaded dynamically with authorized byte fetches)
- **Data access layer:** Typed `VaidhApi` contract (`src/lib/api/contract.ts`) with interchangeable `real/` (FastAPI) and `mock/` implementations selected via `VITE_API_MODE`
- **Sync layer:** Framework-agnostic `src/lib/sync/` managing `SyncTransport`, WebSocket transport (`wsTransport.ts`), REST polling fallback (`restTransport.ts`), and localStorage offline queue
- **State & validation:** Custom hooks (`useAsync`, `useMutation`, `useNotifications`), Zod
- **Testing:** Vitest, Testing Library, ESLint, Prettier, TypeScript compiler

## Backend Architecture and Technology Stack

- **Framework:** Python 3.12+ / FastAPI (modular monolith under `backend/app/modules/`)
- **Database & ORM:** PostgreSQL 16 (with `citext`, `pgcrypto`, `btree_gin`), SQLAlchemy 2 async (`asyncpg`), Alembic migrations
- **Validation & settings:** Pydantic v2 and `pydantic-settings` with fail-fast production startup validation
- **Security & crypto:** `argon2-cffi` (Argon2id), `cryptography` (AES-256-GCM envelope encryption), HMAC-derived CSRF tokens
- **Document processing:** `pdfplumber`, `python-docx`, `lxml`, `defusedxml`
- **AI provider:** `google-genai` (`GeminiProvider`, optional) and deterministic local `DemoProvider`
- **Monitoring:** `sentry-sdk` (optional, disabled when `SENTRY_DSN` is unset)
- **Testing & linting:** `pytest`, `pytest-asyncio`, `httpx`, `ruff`

## Authentication and Authorization

- **Email/password authentication:** Registration (`POST /api/v1/auth/register`) creates an isolated standalone `guest` account with no firm or case access. Passwords are hashed with Argon2id.
- **Google OAuth 2.0 (optional):** Authorization Code + PKCE (`S256`) with HMAC-signed state cookie, nonce validation, strict `email_verified === true` check, clock-skew tolerance, and explicit protection against unsafe automatic linking to existing password accounts.
- **Sessions & CSRF:** Opaque server-side sessions stored SHA-256-hashed in PostgreSQL, delivered in `HttpOnly`, `SameSite=Lax` cookies (`Secure=true` enforced in production). State-changing authenticated endpoints require a derived `X-CSRF-Token` header held in memory on the client.
- **Rate limiting:** Sliding-window limits separating flood ceilings from failed-login brute-force counters (`429 Too Many Requests` with `Retry-After`) and per-email lockouts (`423 Locked`).
- **CasePolicy authorization:** Uniform `404` responses for missing, cross-firm, restricted, or unjoined cases; `403` naming the missing permission for case members.

## Document Editor and Evidence Management

- Canonical document content is represented as a flat list of typed blocks (`paragraph`, `heading`, `list_item`) with stable UUIDs, inline bold/italic runs, content hashes, and language tags (including Hindi Devanagari support).
- Uploaded PDF and DOCX files are validated, encrypted with per-file DEKs wrapped by `MASTER_KEY_B64`, and parsed into searchable `source_files` blocks.
- Evidence entries maintain provenance back to source file blocks, support tri-state representation (`single`, `conflict`, `unknown`), track lawyer corrections separately from partner approvals, and allow approval revocation.

## Real-Time Collaboration

- Native FastAPI WebSocket endpoint: `/api/v1/ws/cases/{case_id}/documents/{document_id}/branches/{branch_id}`.
- Supports `hello`, `ready` snapshot, `ping`/`pong`, `ops.submit`, `ack`/`nack`, `ops.applied`, `presence.cursor`, `presence.updated`, `branch.head_moved`, `working_copy.reset`, `role.changed`, `access.revoked` (close code `4403`), and `session.revoked` (close code `4401`).
- Origin validation mitigates Cross-Site WebSocket Hijacking (CSWSH).
- Reconnect uses exponential backoff with full snapshot reconciliation and offline queue replay. REST submission (`POST .../ops`) and polling remain complete fallbacks.
- **Scaling note:** The current `CollaborationHub` tracks rooms in process memory. Run FastAPI with `--workers 1` until a Redis or PostgreSQL `LISTEN/NOTIFY` pub/sub backplane is added.

## Revision History and Merge Workflow

- Every saved version creates an immutable row in `revisions`; branch heads advance transactionally.
- Users can create working branches, compare any two revisions (block and word diffs, including moved blocks), export DOCX, and restore prior revisions safely.
- Reviews transition through `draft` → `in_review` → `changes_requested` / `approved` → `merged`.
- Merge previews compute the LCA and deterministic three-way merge; unresolved conflicts block approval.
- Partner approvals bind exact `left_revision_id`, `right_revision_id`, `resolution_version`, and `result_hash`. Any branch movement invalidates/supersedes stale approvals. Merge execution runs atomically inside one database transaction and carries open comments forward.

## AI-Assisted Legal Drafting and Review

- Implemented via `AIProvider` with two providers:
  - `DemoProvider` (default): deterministic local responses with scripted scenarios; requires no API key or internet access.
  - `GeminiProvider` (optional, `AI_PROVIDER=gemini`): official `google-genai` SDK, backend-only `GEMINI_API_KEY`, single bounded attempt with timeout, and safe error classification (`429`, auth, model availability).
- Restricted cases (`restricted = true`) enforce `ai_enabled = false` at the database level.
- AI outputs are always stored as reviewable proposals tied to selection hashes and context versions — never written silently into legal documents.
- **Privacy note:** Before sending confidential client material to any external AI API, verify your organization's active Google Cloud / Gemini billing tier, data-retention policy, and zero-training terms.

## Notifications and Recent Activity

- **Notifications (`notifications` table, Alembic `0005`):** Firm-, user-, and optional case-scoped records generated on domain events (member grants, comments, evidence corrections/approvals, review submissions, change requests, approvals/revocations, and merges).
  - Endpoints: `GET /api/v1/notifications`, `POST /api/v1/notifications/{id}/read`, `POST /api/v1/notifications/{id}/unread`, `POST /api/v1/notifications/read-all`, `DELETE /api/v1/notifications/{id}`.
  - Case-scoped notifications are hidden automatically if a user's case membership is revoked.
- **Cross-case Recent Activity (`GET /api/v1/activity`):** Reuses the append-only `audit_log` with server-side firm and active-membership filtering, partner-only visibility for access/member/case events, noisy read/auth event exclusion, keyset cursor pagination, and detail redaction.

## Security and Encryption Architecture

- **Envelope encryption:** Source files are encrypted with AES-256-GCM using a unique per-file DEK wrapped by the 32-byte `MASTER_KEY_B64` KEK with AAD binding to `(file_id, case_id)`. Encrypted bytes (`ciphertext`, `nonce`, `wrapped_dek`) are stored in PostgreSQL `source_files`.
- **Upload hardening:** Strict extension/MIME/magic-byte checks, size limits, filename sanitization, zip-slip/duplicate-entry/zip-bomb checks, and XXE prevention (`defusedxml`).
- **HTTP headers:** `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, `Permissions-Policy`, and production `Strict-Transport-Security`.
- **Idempotency & auditability:** Mutating commands enforce `Idempotency-Key` response caching (`idempotency_keys`) and append-only `audit_log` entries (protected by PostgreSQL triggers) with sensitive-key sanitization.
- **Production fail-fast validation:** When `APP_ENV` is outside `development`/`dev`/`local`/`test`, `backend/app/config.py` refuses startup if default secrets, placeholder keys, `DEMO_MODE=true`, `COOKIE_SECURE=false`, wildcard/HTTP/localhost `CORS_ORIGINS`, or insecure Google OAuth redirect URIs are present.
- **Telemetry privacy:** Optional Sentry integration disables default PII, cookies, bodies, query strings, and stack variables, and scrubs secret-shaped tokens, emails, and legal text fields before transmission.

## Database Structure and Migrations

PostgreSQL 16 schema managed via Alembic (`backend/alembic/versions/`):

1. `0001_initial_core_schema` — 18 core tables (`firms`, `users`, `sessions`, `cases`, `invitations`, `case_memberships`, `source_files`, `documents`, `revisions`, `branches`, `edit_ops`, `evidence_entries`, `comments`, `review_requests`, `merge_previews`, `approvals`, `idempotency_keys`, `audit_log`), extensions (`citext`, `pgcrypto`, `btree_gin`), composite firm-isolation foreign keys, and immutability triggers.
2. `0002_add_ai_slice` — `case_context_items`, `ai_requests`, `ai_replies`.
3. `0003_add_user_oauth_fields` — `auth_provider` and `google_sub` columns on `users`.
4. `0004_expand_ai_action_types` — expands `ai_requests.action_type` check constraint to all 8 editor AI actions.
5. `0005_add_notifications_table` — adds persistent `notifications` table with composite firm foreign keys and unread/keyset indexes.

Total: **22 application tables** (plus `alembic_version`).

## Local Installation and Setup

### Prerequisites

- Docker Desktop (for PostgreSQL 16)
- Python 3.12+ (with `venv`)
- Node.js 20+ or Bun 1.x

### 1. Start PostgreSQL

```powershell
docker compose up -d --wait
```

Create the isolated test database once (never run pytest against the `vaidh` dev database):

```powershell
docker exec vaidh-postgres psql -U vaidh -d postgres -c "CREATE DATABASE vaidh_test;"
```

### 2. Configure Environment Files

Copy the placeholder templates and populate local values (never commit real `.env` files):

```powershell
# Backend (.env loaded by backend/app/config.py)
Copy-Item .env.example .env

# Frontend (.env.local ignored by Git)
Set-Content .env.local @"
VITE_API_MODE=real
VITE_API_BASE_URL=/api/v1
"@
```

Generate local `SESSION_SECRET` and `MASTER_KEY_B64`:

```powershell
python -c "import secrets, base64; print(base64.b64encode(secrets.token_bytes(32)).decode())"
```

### 3. Install Backend Dependencies, Migrate, and Seed

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\pip install -r requirements.txt
.\.venv\Scripts\alembic upgrade head
.\.venv\Scripts\python -m scripts.seed
```

Migrate the isolated test database:

```powershell
$env:APP_ENV="test"
$env:DATABASE_URL="postgresql+asyncpg://vaidh:<your-local-password>@127.0.0.1:5432/vaidh_test"
.\.venv\Scripts\alembic upgrade head
```

### 4. Install Frontend Dependencies

```powershell
bun install --frozen-lockfile
# or: npm install
```

## Environment Variables

All variable names and safe placeholder defaults are documented in `.env.example` (frontend and backend).

- **Backend (`.env`, never exposed to browser):** `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_PORT`, `DATABASE_URL`, `APP_ENV`, `CORS_ORIGINS`, `SESSION_SECRET`, `MASTER_KEY_B64`, `KEK_ID`, `COOKIE_SECURE`, `DEMO_MODE`, `SEED_DEFAULT_PASSWORD`, `AI_PROVIDER`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `AI_REQUEST_TIMEOUT_SECONDS`, `AI_MAX_INPUT_CHARS`, `AI_USER_RATE_LIMIT_PER_MIN`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_OAUTH_REDIRECT_URI`, `SENTRY_DSN`, `SENTRY_RELEASE`, `SENTRY_TRACES_SAMPLE_RATE`, `TEST_DATABASE_URL`.
- **Frontend (`.env.local`, public browser values only):** `VITE_API_MODE` (`mock` or `real`), `VITE_API_BASE_URL` (`/api/v1`), `VITE_SENTRY_DSN` (optional public DSN), `VITE_SENTRY_ENVIRONMENT`, `VITE_SENTRY_RELEASE`, `VITE_SENTRY_TRACES_SAMPLE_RATE`.

## Running Locally

Use `127.0.0.1` consistently (required for local `SameSite=Lax` and Google OAuth callback cookies):

```powershell
# Terminal 1 — FastAPI backend (http://127.0.0.1:8000)
cd backend
.\.venv\Scripts\uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 1

# Terminal 2 — Vite frontend (http://127.0.0.1:3000, proxies /api/v1 HTTP + WS to :8000)
npm run dev -- --host 127.0.0.1 --port 3000
```

Health check: `GET http://127.0.0.1:8000/api/v1/health`.

## Test Commands

### Backend

`backend/tests/conftest.py` enforces strict isolation onto a dedicated `*_test` database (`vaidh_test`) and refuses to run destructive fixtures against `vaidh` or non-test environments.

```powershell
cd backend
.\.venv\Scripts\ruff check app scripts tests
.\.venv\Scripts\pytest --noconftest tests/unit/ -v   # unit tests only (no DB)
.\.venv\Scripts\pytest -v                             # full suite on isolated vaidh_test
```

### Frontend

```powershell
npx tsc --noEmit
npm test
npm run build
```

## Project Structure

```text
.
├── backend/
│   ├── alembic/versions/        # Migrations 0001–0005
│   ├── app/
│   │   ├── config.py            # Typed settings + production fail-fast validation
│   │   ├── main.py              # FastAPI app, CORS, security headers, routers
│   │   ├── core/                # DB engine, crypto, security, rate limit, monitoring, errors
│   │   └── modules/
│   │       ├── identity/        # Auth, Google OAuth, cases, RBAC, members, invitations
│   │       ├── files/           # Encrypted PDF/DOCX storage, parsing, evidence
│   │       ├── documents/       # Canonical blocks, revisions, branches, comments
│   │       ├── collaboration/   # Native WebSocket hub & protocol
│   │       ├── merge/           # Diff, LCA, three-way merge, reviews, approvals
│   │       ├── ai/              # AIProvider, DemoProvider, GeminiProvider
│   │       └── platform/        # Health, idempotency, audit log, notifications, activity
│   ├── scripts/                 # Idempotent seed.py and guarded reset.py
│   └── tests/                   # Unit & isolated integration tests (conftest.py guard)
├── docs/specs/                  # Architecture, schema, API, and WebSocket references
├── public/                      # Favicon SVG and robots.txt
├── src/
│   ├── components/              # Shared layout, feedback, data, form, and UI primitives
│   ├── features/                # Auth, cases, workspace, editor, evidence, reviews, AI, notifications, audit
│   ├── lib/
│   │   ├── api/                 # VaidhApi contract, HTTP/CSRF client, real/ adapter, types
│   │   ├── mock/                # In-memory VaidhApi and sample fixtures (mock mode)
│   │   ├── notifications/       # Persistent real client + mock sample source
│   │   ├── sync/                # Block sync client, WebSocket & REST transports
│   │   ├── monitoring.ts        # Optional Sentry SDK setup & scrubbing
│   │   └── pdf/                 # Dynamic PDF.js loader
│   ├── routes/                  # Thin TanStack Router route files
│   └── test/                    # Vitest suites
├── docker-compose.yml           # Local PostgreSQL 16 service
└── .env.example                 # Placeholder-only environment template
```

## Deployment Prerequisites and Security Considerations

Before deploying beyond local development:

1. **Rotate all secrets:** Provision unique production values for `POSTGRES_PASSWORD`, `SEED_DEFAULT_PASSWORD`, `SESSION_SECRET`, and `MASTER_KEY_B64`. Never commit `.env` files. Do not overwrite `MASTER_KEY_B64` in place if encrypted `source_files` exist — rotate via a new `kek_id` and a DEK re-wrapping migration job.
2. **Enforce HTTPS & strict origins:** Set `APP_ENV=production`, `DEMO_MODE=false`, `COOKIE_SECURE=true`, explicit HTTPS `CORS_ORIGINS`, and an HTTPS non-local `GOOGLE_OAUTH_REDIRECT_URI` (registered in Google Cloud Console).
3. **Database backups & persistent storage:** Encrypted source files reside in PostgreSQL (`source_files`). Configure automated encrypted PostgreSQL backups with tested restores, and store `MASTER_KEY_B64` separately in a secrets manager.
4. **WebSocket scaling:** Keep `--workers 1` until a Redis or PostgreSQL `LISTEN/NOTIFY` backplane is introduced for `CollaborationHub`.
5. **External AI & compliance:** Verify billing, data-retention, and training policies for your Google Cloud / Gemini account before processing confidential client documents.
6. **Observability & NTP:** Configure production Sentry environments/secrets if enabling release source-map uploads, and ensure host clock synchronization (NTP) for OAuth ID-token validation.
7. **Database migrations:** Run `alembic upgrade head` as a controlled release step before serving traffic.

## License

All third-party libraries and dependencies remain subject to their respective open-source licenses.
