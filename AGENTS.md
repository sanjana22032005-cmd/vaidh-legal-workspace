<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.

## What Lovable manages

Rules outside this block are the project's own. Change the pieces below in
Lovable, not by hand. With the [Lovable MCP](https://mcp.lovable.dev)
connected, `send_message` asks Lovable to do it; otherwise ask the user to
use the editor.

- **Database.** Do not add or edit `supabase/migrations/` or `drizzle/`.
  Ask Lovable to change the schema.
- **Generated files.** Do not edit a file whose header says it is automatically
  generated.
- **AI gateway.** Keep model calls on Lovable's gateway, and keep
  `LOVABLE_API_KEY` out of browser code.
- **Connectors.** Lovable provides native connectors. `list_connectors` shows
  which are enabled; `get_connector_setup_url` only returns the dashboard link. When a
  connector is enabled, calls go through the connector gateway and need
  `LOVABLE_API_KEY`. When Lovable does not provide one, users can bring their
  own key and store it in Secrets.
- **Secrets.** Lovable manages them. Do not put secret values in the repo.
<!-- LOVABLE:END -->

## Vaidh frontend rules

- Source of truth: `docs/specs/` (architecture, schema, API contracts, frontend plan, and `openapi.json` for paths and request/response shapes). Never add an endpoint, field, error code or business rule that is not in them. Why: the FastAPI backend is built separately against the same documents.
- Client-side SPA only: no `createServerFn`, no `src/routes/api/`, no loaders that fetch data, no Lovable Cloud/Supabase/Firebase, no secrets in the frontend. Why: the backend, database and auth already exist elsewhere.
- No TanStack Query for app data; load with `lib/hooks/useAsync` and `useMutation`. Why: the architecture removes it from scope.
- Layers: `src/routes/` files are thin and are the only router-specific code, plus `components/nav/AppLink.tsx`. `features/`, `lib/` and other components link through `<AppLink dest>` and take navigation callbacks as props. Why: a later move to Next.js rewrites only those files.
- Components never call `fetch`. All calls go through `api` from `@/lib/api` (`VaidhApi` in `lib/api/contract.ts`), implemented twice: `lib/api/real/` and `lib/mock/backend/`. Only `lib/api/index.ts` imports either; `VITE_API_MODE` picks one. Add a method to the contract, real and mock together, one per documented endpoint.
- The mock returns the contract's status and error codes (uniform 404 for non-members, 403 naming the permission, 409 clashes). Fixtures come from schema §6.
- Permissions are read from the server (`my_permissions` on C3, `firm_role` on A3); the UI never derives them from a role.
- The CSRF token lives in memory only (`lib/api/csrf.ts`). No session token is ever stored by the app.
- WebSocket: endpoint, events, close codes and payloads are in `docs/specs/WEBSOCKET_NOTES.md` (from the backend source). Take message fields only from there; the REST transport stays complete.
- Where the contracts document and the backend source in `docs/specs/BACKEND_REFERENCE_*.md` differ, follow the source and list the difference in `roadmap.md`. Why: the source is what the FastAPI server does.
- The app never extracts evidence, merges text or decides staleness itself; it shows what the API returns. `lib/mock/merge-engine.ts` and `lib/mock/backend/extractor.ts` are ports of the backend logic for the sample services only.
- AI1–AI12 are not implemented in the backend: AI UI is a labelled placeholder, never a mock presented as working.
- Anything without an endpoint in the contracts (notifications, profile and password changes, notification preferences) stays out of `VaidhApi`. Notifications go through `NotificationsSource` in `lib/notifications/`, whose `index.ts` is the only other file allowed to import from `lib/mock`; in real mode the source is `available: false` and the screens say so. Why: a sample-only feature must never look like a backend integration.
- The audit log is read-only: `AuditApi` has `list` and nothing else. The sample services append to it through `lib/mock/backend/auditLog.ts`; earlier stages' services are wrapped in `lib/mock/backend/audited.ts` rather than edited.
- Invitation tokens are never stored, logged or put in a second URL; the acceptance page reads the token from `/invite?token=…`, sends it once to I4 and leaves with a replaced address.
- Build one stage of `docs/specs/VAIDH_FRONTEND_PLAN.md` at a time; `roadmap.md` tracks which are done.
- PDF.js is loaded only through `lib/pdf/pdfjs.ts` (dynamic import, worker from the installed package), never imported statically. Why: it needs browser globals and the page is server-rendered first.
- File bytes reach the browser only through `api.sources.content` (S4) with the session cookie; never build a URL to a file.
- Google sign-in lives in `features/auth/googleSignIn.ts`; it stays `GOOGLE_SIGN_IN_CONFIGURED = false` and network-free until the backend OAuth endpoints are in the contracts. Success is only ever a session cookie set by the backend, read through `GET /auth/me`.
- Editor sync lives in `lib/sync/` (`blocks.ts` model and diff, `client.ts`, `storage.ts`) with no React or router imports, and reaches the server only through `SyncTransport`; a WebSocket transport is added behind that interface, not in the editor. Why: the server is authoritative per block and the REST fallback must stay complete.
- The editor document is flat: one top-level TipTap node per canonical block, each with its `block_id`; list items are blocks with `kind` and `depth`, never nested lists. Why: ops, conflicts and comments address blocks by ID.
- Style screens with the shared pieces (`src/styles.css` tokens and `panel`/`page-title`/`section-title`/`lede` utilities, `components/layout/Page.tsx`, `components/data/`, `components/forms/`), not one-off classes. Why: one product, one look.
- An accessible name contains the control's visible text: add `sr-only` text, not a replacing `aria-label`. Why: voice control and the accessibility check.
