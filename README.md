# ⚖️ VAIDH Legal Workspace — Collaborative Legal Document Platform

<p align="center">
  <img src="https://img.shields.io/badge/PYTHON-3.12+-3776AB?style=for-the-badge&logo=python&logoColor=white" alt="Python 3.12+" />
  <img src="https://img.shields.io/badge/FASTAPI-ASYNC-009688?style=for-the-badge&logo=fastapi&logoColor=white" alt="FastAPI" />
  <img src="https://img.shields.io/badge/REACT-19-20232A?style=for-the-badge&logo=react&logoColor=61DAFB" alt="React 19" />
  <img src="https://img.shields.io/badge/GEMINI-3.5%20FLASH%20LITE-4285F4?style=for-the-badge&logo=googlegemini&logoColor=white" alt="Google Gemini" />
</p>
<p align="center">
  <img src="https://img.shields.io/badge/DATABASE-POSTGRESQL%2016-336791?style=for-the-badge&logo=postgresql&logoColor=white" alt="PostgreSQL 16" />
  <img src="https://img.shields.io/badge/ENCRYPTION-AES--256--GCM-173A2F?style=for-the-badge" alt="AES-256-GCM" />
  <img src="https://img.shields.io/badge/REAL--TIME-WEBSOCKETS-0F172A?style=for-the-badge" alt="WebSockets" />
</p>

**VAIDH Legal Workspace** is a secure, multi-tenant **Legal Document Management & Collaborative Drafting Platform** built with **React 19**, **TypeScript**, **FastAPI**, **PostgreSQL 16**, **TipTap**, and **Google Gemini**. The platform combines **strict firm- and case-level isolation**, **AES-256-GCM encrypted source vaults**, **real-time WebSocket editing with conflict detection**, **immutable Git-style revisions and atomic three-way merges**, **tri-state evidence verification**, and **proposal-only AI drafting assistance** under partner-governed approvals.

🚀 [**Live Demo — Open VAIDH**](https://vaidh-legal-workspace.vercel.app) | [**GitHub Repository**](https://github.com/sanjana22032005-cmd/vaidh-legal-workspace) | [**API Health**](https://vaidh-legal-workspace.onrender.com/api/v1/health)

<p>
  <a href="https://vaidh-legal-workspace.vercel.app">
    <img src="https://img.shields.io/badge/LIVE%20DEMO-VERCEL-000000?style=for-the-badge&logo=vercel&logoColor=white" alt="Live Demo Vercel" />
  </a>
  <a href="https://vaidh-legal-workspace.onrender.com/api/v1/health">
    <img src="https://img.shields.io/badge/BACKEND%20API-RENDER-46E3B7?style=for-the-badge&logo=render&logoColor=102A22" alt="Backend API Render" />
  </a>
</p>

---

## Why VAIDH?

Legal teams routinely pass Word and PDF drafts over email—losing track of which clause came from which source version, who approved a revision, and whether edits silently overwrote a colleague's work.

**VAIDH replaces ad-hoc drafting with:**

- **Strict multi-tenant isolation:** Firm- and case-level access enforced by PostgreSQL composite foreign keys and server-side policy checks.
- **Immutable history & safe merges:** Stable block IDs, branches, Lowest Common Ancestor (LCA) three-way merge previews, explicit conflict resolution, and partner-only approvals.
- **Encrypted source vault:** Original PDF and DOCX files encrypted with AES-256-GCM envelope encryption in PostgreSQL alongside searchable parsed blocks.
- **Human-in-the-loop AI:** Proposal-only drafting assistance (live Google Gemini or deterministic offline `DemoProvider`) that never mutates a document automatically and is disabled on restricted cases.
- **Full accountability:** Append-only audit logging across uploads, edits, approvals, merges, AI requests, and access changes.

---

## Contents

- [Core Features](#core-features)
- [Architecture](#architecture)
- [Tech Stack](#tech-stack)
- [Authentication & Real-Time Collaboration](#authentication-and-real-time-collaboration)
- [Revision History, Merge & AI Workflows](#revision-history-merge-and-ai-workflows)
- [Security & Encryption](#security-and-encryption)
- [Local Setup](#local-setup)
- [Testing](#testing)
- [Database & Project Structure](#database-and-project-structure)
- [Deployment Checklist](#deployment-checklist)

---

## Core Features

| Area | Capabilities |
|---|---|
| **Cases & RBAC** | Firm-isolated cases (`open` / `closed`), restricted mode (auto-disables AI), `ETag` / `If-Match` settings concurrency, case roles (`partner`, `editor`, `reviewer`), firm roles (`partner`, `member`, `guest`), single-use expiring invites, and instant WebSocket revocation. |
| **Encrypted Source Vault** | PDF/DOCX upload with extension/MIME/magic-byte checks, XXE/zip-slip/zip-bomb defenses, AES-256-GCM envelope encryption in PostgreSQL, authorized `Range` downloads, immutable source versioning, and revision reference checks. |
| **Structured Editor** | TipTap canonical flat-block model (`paragraph`, `heading`, `list_item`) with stable UUID `block_id`, bold/italic runs, bilingual English/Hindi (`lang="hi"`) support, immutable revisions, branching, DOCX export, block/word diffs, and safe restore. |
| **Live Collaboration** | Native FastAPI WebSocket rooms with live presence, cursor tracking, edit acknowledgements, deduplication, offline `localStorage` queue recovery, and automatic REST polling fallback. |
| **Reviews & 3-Way Merge** | LCA calculation, deterministic three-way merge previews, clause-level conflict resolution, partner-only approvals bound to branch heads + SHA-256 `result_hash`, stale-approval invalidation, and atomic PostgreSQL merge transactions. |
| **Evidence Verification** | Tri-state evidence entries (`single`, `conflict`, or explicit `unknown` with reason—never zero), provenance links back to source versions, lawyer corrections kept distinct from partner approvals, and approval revocation. |
| **AI Assistant** | `AIProvider` abstraction with deterministic `DemoProvider` (default) and optional live `GeminiProvider` (`google-genai`). Supports 8 actions: `rewrite`, `summarize`, `explain`, `draft`, `suggest`, `fix_grammar`, `improve_clarity`, `change_tone`. |
| **Notifications & Activity** | PostgreSQL-backed notifications (read/unread, mark all read, delete, keyset pagination) and cross-case Recent Activity feed derived from `audit_log` with membership-aware filtering. |
| **Observability** | Optional Sentry monitoring for backend (`sentry-sdk`) and frontend (`@sentry/react`) with aggressive secret, PII, and legal-content scrubbing. |

---

## Architecture

```mermaid
flowchart LR
    U["Lawyer Browser (Edge / Chrome)"] --> FE["React 19 + TanStack Router (Vercel)"]
    FE -- "HTTPS + HttpOnly Cookie + CSRF" --> API["FastAPI Modular Monolith (Render)"]
    FE -- "WSS Live Collaboration" --> WS["WebSocket CollaborationHub"]
    API --> WS
    API --> PG[("PostgreSQL 16 (Neon / Docker)")]
    API --> AI["AIProvider (DemoProvider / Gemini)"]
    API -. "Optional scrubbed errors" .-> S["Sentry"]
```

---

## Tech Stack

| Layer | Technologies |
|---|---|
| **Frontend** | React 19, TanStack Start / Router, Vite 8, TypeScript (strict), Tailwind CSS v4, Radix UI primitives, Lucide icons, TipTap, PDF.js (dynamic load), Zod |
| **Sync & Data** | Typed `VaidhApi` contract (`real/` + `mock/` via `VITE_API_MODE`), `SyncTransport` (`wsTransport.ts` + `restTransport.ts` fallback + offline queue) |
| **Backend** | Python 3.12+, FastAPI, SQLAlchemy 2 async (`asyncpg`), Alembic, Pydantic v2, `pydantic-settings` |
| **Database** | PostgreSQL 16 (`citext`, `pgcrypto`, `btree_gin`) — 22 application tables across migrations `0001`–`0005` |
| **Security & Docs** | `argon2-cffi` (Argon2id), `cryptography` (AES-256-GCM), `pdfplumber`, `python-docx`, `lxml`, `defusedxml` |
| **AI & Telemetry** | `google-genai` (optional `GeminiProvider`), deterministic `DemoProvider`, optional `sentry-sdk` / `@sentry/react` |
| **Quality** | Vitest, Testing Library, ESLint, Prettier, `tsc`, `pytest`, `pytest-asyncio`, `httpx`, `ruff` |

---

## Authentication and Real-Time Collaboration

### Authentication & Authorization
- **Email/password auth:** `POST /api/v1/auth/register` creates an isolated standalone `guest` account with no firm or case access. Passwords are hashed with **Argon2id**.
- **Google OAuth 2.0 (optional):** Authorization Code + PKCE (`S256`) with HMAC-signed state cookie, nonce validation, strict `email_verified === true` enforcement, clock-skew tolerance, and protection against unsafe automatic linking to existing password accounts.
- **Sessions & CSRF:** Opaque server-side sessions stored SHA-256-hashed in PostgreSQL inside `HttpOnly` cookies (`SameSite=None; Secure` automatically across cross-site production hosts, `SameSite=Lax` locally). Mutating endpoints require an in-memory derived `X-CSRF-Token`.
- **Rate limiting:** Sliding-window limits separating flood ceilings from failed-login brute-force counters (`429 Too Many Requests` + `Retry-After`) and per-email lockouts (`423 Locked`).
- **CasePolicy:** Uniform `404` for missing, cross-firm, restricted, or unjoined cases; `403` naming the missing permission for members.

### Real-Time Collaboration
- **WebSocket endpoint:** `/api/v1/ws/cases/{case_id}/documents/{document_id}/branches/{branch_id}`
- **Protocol events:** `hello`, `ready`, `ping`/`pong`, `ops.submit`, `ack`/`nack`, `ops.applied`, `presence.cursor`, `presence.updated`, `branch.head_moved`, `working_copy.reset`, `role.changed`, `access.revoked` (close `4403`), and `session.revoked` (close `4401`).
- **Resilience:** Origin validation prevents Cross-Site WebSocket Hijacking (CSWSH). Exponential-backoff reconnect reconciles snapshots and replays queued offline ops. REST submission (`POST .../ops`) and polling act as full fallbacks.
- **Scaling note:** `CollaborationHub` keeps rooms in process memory—run FastAPI with `--workers 1` until a Redis or PostgreSQL `LISTEN/NOTIFY` pub/sub backplane is added.

---

## Revision History, Merge and AI Workflows

### Revision History & Atomic Three-Way Merge
- Every save creates an immutable row in `revisions`; branch heads advance transactionally.
- Reviews transition through: `draft` → `in_review` → `changes_requested` / `approved` → `merged`.
- Merge previews compute the **Lowest Common Ancestor (LCA)** dynamically and execute a deterministic three-way merge. Unresolved conflicts block approval.
- Partner approvals bind exact `left_revision_id`, `right_revision_id`, `resolution_version`, and SHA-256 `result_hash`. Any branch or combined-text change invalidates stale approvals immediately.
- Merge execution runs atomically inside a **single PostgreSQL ACID transaction** and carries open comments forward.

### AI-Assisted Drafting & Review
- **`DemoProvider` (default):** Deterministic scripted replies covering all test scenarios (`NORMAL`, `DELAYED_RESULT`, `DUPLICATE_RESULT`, `CANCELLED`, `RETRY_OLD_REPLY`, `ACCESS_REMOVED`, `CONTEXT_REMOVED`, `FAILED`)—no API key or internet required.
- **`GeminiProvider` (optional, `AI_PROVIDER=gemini`):** Official `google-genai` SDK using backend-only `GEMINI_API_KEY`, single bounded request with timeout, and safe error classification (`429`, auth, timeout).
- **Restricted cases (`restricted = true`)** enforce `ai_enabled = false` at the database level.
- AI outputs always land as **reviewable proposals** anchored to selection hashes and `attempt_no`—never written silently into drafts.
- **Privacy note:** Before sending confidential client material to any external AI API, verify your organization's active billing tier, data-retention policy, and zero-training terms.

---

## Security and Encryption

- **AES-256-GCM envelope encryption:** Every source file uses a unique DEK wrapped by the 32-byte `MASTER_KEY_B64` KEK with AAD bound to `(file_id, case_id)`. Encrypted blobs (`ciphertext`, `nonce`, `wrapped_dek`) live inside PostgreSQL `source_files`.
- **Upload hardening:** Strict extension/MIME/magic-byte checks, size limits, filename sanitization, zip-slip/zip-bomb checks, and XXE prevention (`defusedxml`).
- **HTTP security headers:** `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, `Permissions-Policy`, and production `Strict-Transport-Security`.
- **Idempotency & auditability:** Mutating routes require `Idempotency-Key` response caching (`idempotency_keys`) and append-only `audit_log` rows protected by PostgreSQL triggers.
- **Fail-fast production config:** When `APP_ENV` is outside `development`/`dev`/`local`/`test`, `backend/app/config.py` refuses startup if default secrets, placeholder keys, `DEMO_MODE=true`, `COOKIE_SECURE=false`, wildcard/HTTP/localhost `CORS_ORIGINS`, or insecure OAuth redirect URIs are present.
- **Telemetry scrubbing:** Optional Sentry disables default PII, cookies, bodies, query strings, and stack variables, and strips tokens, emails, and legal text fields before transmission.

---

## Local Setup

### Prerequisites
- Docker Desktop (PostgreSQL 16)
- Python 3.12+ (`venv`)
- Bun 1.x or Node.js 20+

### 1. Start PostgreSQL & create the isolated test database

```powershell
docker compose up -d --wait
docker exec vaidh-postgres psql -U vaidh -d postgres -c "CREATE DATABASE vaidh_test;"
```

### 2. Configure environment files

```powershell
Copy-Item .env.example .env

Set-Content .env.local @"
VITE_API_MODE=real
VITE_API_BASE_URL=/api/v1
"@
```

Generate local random secrets for `SESSION_SECRET` and `MASTER_KEY_B64`:

```powershell
python -c "import secrets, base64; print(base64.b64encode(secrets.token_bytes(32)).decode())"
```

### 3. Install backend dependencies, migrate, and seed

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

### 4. Install frontend dependencies & start both servers

```powershell
bun install --frozen-lockfile   # or: npm install
```

Use `127.0.0.1` consistently for local cookies and Google OAuth callbacks:

```powershell
# Terminal 1 — FastAPI backend (http://127.0.0.1:8000)
cd backend
.\.venv\Scripts\uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 1

# Terminal 2 — Vite frontend (http://127.0.0.1:3000)
npm run dev -- --host 127.0.0.1 --port 3000
```

Health check: `GET http://127.0.0.1:8000/api/v1/health`

---

## Testing

### Backend
`backend/tests/conftest.py` enforces strict isolation onto a dedicated `*_test` database (`vaidh_test`) and refuses destructive fixtures against non-test databases.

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

---

## Database and Project Structure

<details>
<summary><strong>Alembic migrations (22 application tables)</strong></summary>

1. `0001_initial_core_schema` — 18 core tables (`firms`, `users`, `sessions`, `cases`, `invitations`, `case_memberships`, `source_files`, `documents`, `revisions`, `branches`, `edit_ops`, `evidence_entries`, `comments`, `review_requests`, `merge_previews`, `approvals`, `idempotency_keys`, `audit_log`), extensions (`citext`, `pgcrypto`, `btree_gin`), composite firm-isolation foreign keys, and immutability triggers.
2. `0002_add_ai_slice` — `case_context_items`, `ai_requests`, `ai_replies`.
3. `0003_add_user_oauth_fields` — `auth_provider` and `google_sub` columns on `users`.
4. `0004_expand_ai_action_types` — expands `ai_requests.action_type` check constraint to all 8 editor AI actions.
5. `0005_add_notifications_table` — persistent `notifications` table with composite firm foreign keys and unread/keyset indexes.

</details>

<details>
<summary><strong>Environment variables reference</strong></summary>

- **Backend (`.env`, never exposed to browser):** `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_PORT`, `DATABASE_URL`, `APP_ENV`, `FRONTEND_URL`, `CORS_ORIGINS`, `SESSION_SECRET`, `MASTER_KEY_B64`, `KEK_ID`, `COOKIE_SECURE`, `COOKIE_SAMESITE`, `DEMO_MODE`, `SEED_DEFAULT_PASSWORD`, `AI_PROVIDER`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `AI_REQUEST_TIMEOUT_SECONDS`, `AI_MAX_INPUT_CHARS`, `AI_USER_RATE_LIMIT_PER_MIN`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_OAUTH_REDIRECT_URI`, `SENTRY_DSN`, `SENTRY_RELEASE`, `SENTRY_TRACES_SAMPLE_RATE`, `TEST_DATABASE_URL`.
- **Frontend (`.env.local`, public browser values only):** `VITE_API_MODE` (`mock` or `real`), `VITE_API_BASE_URL` (`/api/v1`), `VITE_SENTRY_DSN` (optional public DSN), `VITE_SENTRY_ENVIRONMENT`, `VITE_SENTRY_RELEASE`, `VITE_SENTRY_TRACES_SAMPLE_RATE`.

</details>

<details>
<summary><strong>Repository layout</strong></summary>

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
├── docs/
│   ├── assets/vaidh-banner.jpg  # README hero banner
│   └── specs/                   # Architecture, schema, API, and WebSocket references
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

</details>

---

## Deployment Checklist

1. **Rotate all secrets:** Provision unique production values for `POSTGRES_PASSWORD`, `SEED_DEFAULT_PASSWORD`, `SESSION_SECRET`, and `MASTER_KEY_B64`. Never commit `.env` files. Rotate `MASTER_KEY_B64` only via a new `kek_id` and DEK re-wrapping migration when encrypted files exist.
2. **Enforce HTTPS & strict origins:** Set `APP_ENV=production`, `DEMO_MODE=false`, `COOKIE_SECURE=true`, explicit HTTPS `CORS_ORIGINS`, `FRONTEND_URL`, and an HTTPS `GOOGLE_OAUTH_REDIRECT_URI` registered in Google Cloud Console.
3. **Database backups:** Enable automated encrypted PostgreSQL backups with tested restores and store `MASTER_KEY_B64` separately in a secrets manager.
4. **WebSocket scaling:** Keep `--workers 1` until a Redis or PostgreSQL `LISTEN/NOTIFY` backplane is introduced for `CollaborationHub`.
5. **AI compliance & NTP:** Verify billing/data-retention terms before enabling external AI on real client documents, and keep NTP enabled for OAuth ID-token validation.
6. **Migrations:** Run `alembic upgrade head` as a controlled release step before serving traffic.

---

## License

All third-party libraries and dependencies remain subject to their respective open-source licenses.
