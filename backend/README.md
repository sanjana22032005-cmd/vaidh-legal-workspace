# VAIDH Backend (FastAPI + PostgreSQL 16)

Modular monolith API powering VAIDH Legal Workspace.

## Stack
- Python 3.12+ / FastAPI / Uvicorn
- PostgreSQL 16 / SQLAlchemy 2 (async) / `asyncpg`
- Alembic migrations
- Argon2id password hashing, HttpOnly `SameSite=Lax` sessions, HMAC-derived CSRF tokens
- Envelope AES-256-GCM encryption for uploaded PDF/DOCX originals stored in PostgreSQL
- `pdfplumber`, `python-docx`, `lxml`, `defusedxml` extraction
- Native FastAPI WebSocket collaboration hub + deterministic 3-way merge & review workflow

## Local Setup

1. Start PostgreSQL (from the repository root):
   ```powershell
   docker compose up -d --wait
   ```
2. Copy environment template and fill in strong local values (**never commit `.env`**):
   ```powershell
   Copy-Item backend/.env.example .env
   ```
   Generate a 32-byte AES master key and session secret:
   ```powershell
   python -c "import secrets, base64; print(base64.b64encode(secrets.token_bytes(32)).decode())"
   python -c "import secrets; print(secrets.token_hex(32))"
   ```
3. Install dependencies, migrate, and seed:
   ```powershell
   cd backend
   python -m venv .venv
   .\.venv\Scripts\pip install -r requirements.txt
   .\.venv\Scripts\alembic upgrade head
   .\.venv\Scripts\python -m scripts.seed
   ```
4. Run FastAPI (binds to loopback `127.0.0.1:8000`, matching the Vite dev proxy):
   ```powershell
   .\.venv\Scripts\uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 1
   ```
   Note: use `127.0.0.1` (not `localhost`) in `DATABASE_URL` on Windows to avoid WSL IPv6 relay issues.

## Checks & Tests
```powershell
.\.venv\Scripts\ruff check app scripts tests
.\.venv\Scripts\pytest -v
```
`scripts/seed.py` expects `SAMPLE_DATA_DIR` to point to a directory containing `seed_data.json` (kept outside the public repository).

## Security Notes
- Never commit `.env`, API keys, encryption keys, or database passwords.
- Rotate `SESSION_SECRET`, `MASTER_KEY_B64`, `POSTGRES_PASSWORD`, and `SEED_DEFAULT_PASSWORD` before any non-local deployment and set `COOKIE_SECURE=true` behind HTTPS.
- See `../docs/specs/` for finalized architecture, database schema, API contracts, `openapi.json`, and WebSocket notes.
