# Vaidh Workspace — Frontend Folder Structure and Implementation Plan

**Based on:** `VAIDH_SYSTEM_ARCHITECTURE_FINAL.md`, `VAIDH_DATABASE_SCHEMA_FINAL.md`, `VAIDH_API_CONTRACTS_FINAL.md`, and the frontend instructions.
**Status:** proposal for approval. Nothing has been built yet.

---

## 1. What I found in the documents

### 1.1 What the frontend has to respect

| Rule from the specs | What it means for the UI |
|---|---|
| Session is an HttpOnly cookie; CSRF token comes from login and `GET /auth/me` (A1, A3) | The frontend never stores a session token. The CSRF token lives in memory and goes into `X-CSRF-Token` on every POST/PUT/PATCH/DELETE |
| Non-member → uniform `404`; member without permission → `403` naming the code (§1.3) | One "Not found" screen for every case-scoped 404 (it never says "access denied"). A 403 shows which permission is missing |
| `GET /cases/{id}` returns `my_role` and `my_permissions` (C3) | The UI hides or disables actions using `my_permissions` from the server. It never works out permissions itself |
| `Idempotency-Key` required on 16 endpoints (§1.4) | Each user action creates one key and reuses it on retry. Double-clicks and lost responses can't create duplicates |
| Optimistic tokens: `expected_head_version`, `expected_state_version`, `expected_resolution_version`, `If-Match` (§1.5) | Every mutation sends the version it read. A 409/412 shows a "this changed, refresh" banner. Nothing is retried silently |
| No TanStack Query or openapi-typescript (arch §2) | Types are written by hand from §3 of the API contracts. Data loading uses small custom hooks |
| Block model with stable `block_id`, types `paragraph / heading / list_item`, bold/italic runs, `lang` (API §3) | TipTap gets a `blockId` attribute on every block and a two-way mapper Block ⇄ TipTap JSON. Hindi blocks keep `lang="hi"` |
| Block-level sync: ops with `op_id`, `base_version`, per-block `base_rev`; conflicts come back in the ack (arch §6) | A sync client with a localStorage op queue (cleared on logout), resent with the original `op_id`s. Conflicts open a "yours vs theirs" resolver (B7/B8) |
| Fallback ladder: REST ops + polling is a complete Level 1 (arch §6.3) | The REST transport (B6 + 2-second polling) gets built first. WebSocket sits behind the same interface |
| Evidence is tri-state; unknown is never 0; a correction is never shown as approved (API §3, E1) | The evidence table shows "Unknown (reason)", a "Conflict" badge listing every source, and separate "Correction" and "Partner-approved" markers |
| Approval binds exact revisions and `result_hash`; any change supersedes it (V6, V8) | The approve button echoes exactly what's on screen. Stale banners name what moved (`left_head_changed` etc.). Merge requires a confirmation dialog |
| Money in minor units, ISO-8601 UTC timestamps (§1.1) | One formatter for INR (`amount_minor` → "INR 3,000,000") and one for dates in local time |

### 1.2 Gaps and conflicts to settle before or during the build

1. **Next.js isn't available in Lovable.** Lovable builds React + TypeScript + Tailwind apps on TanStack Router/Start with Vite. I can meet the spec's actual intent: a client-side-only SPA, TypeScript strict, Tailwind, TipTap, PDF.js, no server routes, no server data fetching, no backend of its own. Routing and the build tool would differ from the spec. Everything under `features/` and `lib/` is framework-agnostic, so a later move to Next.js would only mean rewriting the thin route files. If Next.js is a hard requirement, the app needs building outside Lovable.
2. **The API contracts file is incomplete.** Its contents list sections 5–8 (WebSocket contract, critical behaviours incl. "section 6.8" AI demo scenarios, requirement mapping, implementation order), but the file ends after section 4.14 (`GET /health`). The architecture doc names the messages (`hello`, `ready`, `ops.submit`, `ack`, `nack`, `ops.applied`, `working_copy.reset`, `access.revoked`, `role.changed`, `ai.request.updated`) and close codes (`4401/4403/4404/4429`). It doesn't give the exact WebSocket URL or payloads. Until section 5 arrives, I'll build the REST transport and keep the WebSocket client as a typed stub.
3. **No invitation link format is defined.** I4 takes a `token` in the body, but no doc says how the token reaches the browser. Proposal: an `/invite?token=…` route that reads the token and calls I4. The backend's email or link generator would need to match.
4. **Dashboard scope.** There's no cross-case activity or summary endpoint (the activity feed is postponed, arch §12.3). The dashboard will use only C1 (cases with `my_role`) and A3 (memberships, firm), so nothing is invented. Per-case counts like open reviews would need extra calls per document. I'll leave those out unless you want them.
5. **User management means case members only.** There are no firm-level user endpoints, no password change and no session list (all postponed). Area 12 will cover case members (M1–M4), invitations (I1–I4) and case settings (C4).
6. **Cookie setup for the real backend.** The session cookie is `SameSite=Lax`, so browsers won't send it on cross-site `fetch` calls. When connecting to FastAPI, the frontend and API must be on the same site (e.g. `app.firm.com` + `api.firm.com`, or a reverse proxy), and the frontend origin must be on the CORS allowlist. Mock mode isn't affected.

---

## 2. Proposed folder structure

Routes stay thin and mirror the spec's `app/` tree (arch §11). The real logic lives in `features/` and `lib/`, matching the spec's feature list (arch §3.3).

```
src/
  routes/                                   # thin route files only (mirror spec's app/)
    __root.tsx                              # providers, error boundary, toasts
    login.tsx                               # A1
    invite.tsx                              # I4 redemption (token from link)
    _app.tsx                                # authenticated shell: sidebar, A3 bootstrap, session guard
    _app.index.tsx                          # dashboard: cases (C1), create case (C2)
    _app.cases.$caseId.tsx                  # case layout: header, tabs, my_permissions (C3)
    _app.cases.$caseId.index.tsx            # → workspace
    _app.cases.$caseId.workspace.tsx        # W1, W2, S1–S3, D1
    _app.cases.$caseId.sources.$fileId.tsx  # S4 (PDF.js), S5, S6
    _app.cases.$caseId.documents.$docId.tsx              # editor: D2, B1–B8, CM1–CM3, AI1–AI7
    _app.cases.$caseId.documents.$docId.history.tsx      # D3, D4, X1, RS1, D5
    _app.cases.$caseId.documents.$docId.reviews.tsx      # V1, V2
    _app.cases.$caseId.documents.$docId.reviews.$reviewId.tsx  # V3–V9, X2–X4
    _app.cases.$caseId.evidence.tsx         # E1–E5
    _app.cases.$caseId.members.tsx          # M1–M4, I1–I3
    _app.cases.$caseId.settings.tsx         # C4, AI8–AI11 (case AI context)
    _app.cases.$caseId.audit.tsx            # AU1

  features/                                 # one folder per spec feature
    auth/           LoginForm, useSession, InviteRedeemForm
    cases/          CaseList, CaseCard, CreateCaseDialog, CaseHeader, CaseSettingsForm
    members/        MemberTable, AddMemberDialog, RoleSelect, RevokeDialog, InvitationList, InviteDialog (token shown once)
    workspace/      FolderTree (from folder_path), FileList, UploadDialog, ReplaceVersionDialog, SearchPanel
    source-viewer/  PdfViewer (PDF.js, bytes via authorised fetch), DocxBlockView, EvidenceHighlights, VersionSwitcher, ReferenceCheck
    editor/         DocumentEditor (TipTap), extensions/blockId.ts, Toolbar, BranchSwitcher, SaveVersionDialog,
                    SyncStatus (saved / unsaved / offline / not saved), EditConflictResolver, ReadOnlyBanner, PresenceBar
    comments/       CommentRail, CommentThread, NewCommentPopover, UnresolvedComments
    versions/       VersionTimeline, RevisionViewer, DiffView (block + word diff, moved), RestoreDialog, ExportButton, CreateBranchDialog
    evidence/       EvidenceTable, FieldRow (single / conflict / unknown), EntrySourceLink, CorrectionDialog, ApproveValueButton, ExtractButton
    reviews/        ReviewList, CreateReviewDialog, ReviewHeader (state machine), MergePreview, ConflictCard (grouped by clause),
                    ResolutionForm (reason required), ApprovalPanel, StaleApprovalBanner, MergeDialog, ReviewHistory
    ai/             AiPanel, AiRequestForm, RequestStatus, ProposalDiff, ContextItemsManager, DemoControls (demo mode only)
    audit/          AuditTable, AuditFilters

  lib/
    api/
      types.ts          # every shared schema from API §3 (UserRef, Block, Branch, Revision, SourceFile, Comment,
                        # EvidenceEntry/Value, Conflict, Preview, Approval, ReviewRequest, AiRequest, Proposal, AuditEvent)
      errors.ts         # error envelope (§1.7) + full code registry (§1.8) → typed ApiError + plain-language messages
      http.ts           # fetch wrapper: credentials:'include', base URL /api/v1, X-CSRF-Token, Idempotency-Key,
                        # If-Match, X-Request-Id, cursor pagination helper
      contract.ts       # interface VaidhApi: one method per endpoint (72), grouped as in API §4
      real/             # real implementation, one file per group: auth, cases, members, workspace, sources, documents,
                        # comments, evidence, branches, merge, reviews, restore, ai, audit
      index.ts          # picks real or mock from VITE_API_MODE; nothing else imports real/ or mock/ directly
    mock/
      fixtures/         # seed story from schema §6: Mehta & Rao, Iyer & Menon; Maya, Arjun, Nisha, Kabir, Leena;
                        # Sahyadri acquisition, restricted Aravali case, Malabar; agreement v1/v2, evidence, branches, review
      server/           # in-memory VaidhApi: same status codes and error codes (uniform 404, 403, 409 stale, idempotent replay)
      sample-files/     # small sample PDF for the viewer
    sync/
      blocks.ts         # Block[] ⇄ TipTap JSON; diff local doc → per-block changes (insert/update/delete/move)
      opQueue.ts        # pending ops in localStorage, keyed by user + branch; cleared on logout
      transport.ts      # interface SyncTransport { submit, onApplied, onReset, onRevoked }
      restTransport.ts  # B6 + B5 polling (Level 1)
      wsTransport.ts    # WebSocket (Level 2), stubbed until API §5 is supplied
      syncClient.ts     # base_version / base_rev tracking, rebase on reconnect, conflict surfacing
    hooks/              # useQuery-lite (load/error/refetch), useMutation with idempotency key, usePolling
    format.ts           # INR minor units, dates, EvidenceValue display ("Unknown — clause absent", never 0)
    hash.ts             # SHA-256 via Web Crypto (AI selection text_hash)
    ids.ts              # uuid for op_id, client_id, idempotency keys

  components/
    ui/                 # shadcn/ui primitives, restyled to the Vaidh tokens
    layout/             # AppSidebar, Topbar, PageHeader, CaseTabs, SplitPane (document | side panel)
    feedback/           # LoadingSkeleton, EmptyState, ErrorState, NotFound, PermissionNotice, ConfirmDialog, StaleBanner, Toasts
    data/               # DataTable, StatusBadge, RoleBadge, UserAvatar, VersionChip ("Older version")

  styles/
    tokens.css          # colours, type scale, spacing, radii (neutral legal palette, serif for document body)
```

**Rules**
- Components never call `fetch`. Everything goes through `lib/api` (`VaidhApi`), so mock and real can be swapped with one env variable.
- Mock code lives only under `lib/mock/` and is never imported by features.
- No secrets, keys or tokens in frontend code. The invitation token shown once by I1 is never stored.
- Route files only compose feature components. They hold no business logic.

---

## 3. Design direction

- **Feel:** a quiet, document-first legal workspace, not an admin dashboard. Warm neutral paper background, ink-dark text, one restrained accent (deep teal or oxblood), clear state colours for conflict, stale, approved and unknown.
- **Type:** a clean sans for the interface. A readable serif for document text in the editor, diff and viewer, with a Devanagari-capable fallback for Hindi.
- **Layout:** a persistent left sidebar (firm, cases, current user). A case header with tabs (Workspace · Evidence · Members · Settings · Audit, depending on permissions). Document screens use a three-pane layout: outline · document · side panel (comments / versions / AI).
- **States everywhere:** skeleton loading, empty states with the next action, inline errors with request ID, success toasts. Confirmation dialogs for merge, approve, revoke approval, restore, member removal, invitation revoke and case restriction.
- **Accessibility:** keyboard navigation, visible focus, ARIA on the editor toolbar and dialogs, WCAG AA contrast, meaning never carried by colour alone.

---

## 4. Implementation stages

Each stage ends with a typecheck, production build, navigation check and a spec-consistency review against the endpoints listed.

| Stage | Scope | Endpoints |
|---|---|---|
| **1. Foundation** | Project setup (TS strict), design tokens, app shell + sidebar, all routes as skeletons, `lib/api` (types, http, errors, contract, mock switch), mock fixtures, login, session bootstrap + guard, logout, dashboard (case list, create case for firm partners), Not Found / permission screens | A1–A3, C1, C2, H1 |
| **2. Case workspace and sources** | Case layout with `my_permissions`, folder tree, file list, upload + replace with "Older version" labels, case search, PDF.js viewer (bytes via authorised fetch), DOCX block view, reference check after replacement | C3, W1, W2, S1–S6 |
| **3. Editor and sync** | Create document (import / blank), TipTap with block IDs, Block ⇄ TipTap mapper (paragraph, heading, list item, bold, italic, Hindi), working copy, REST ops with queue and polling, sync status, save version, edit-conflict resolver, reviewer read-only mode, offline queue + resend, access-revoked "not saved" state | D1, D2, B1, B3, B5, B6, B4, B7, B8 |
| **4. Branches, versions, comments** | Branch create/switch, version timeline across branches, revision viewer, block + word diff (moved shown as moved), restore, DOCX export; comment rail anchored to blocks, replies, resolve/reopen, unresolved comments | B2, D3–D5, X1, RS1, CM1–CM3 |
| **5. Evidence** | Evidence table (single / conflict / unknown), source links into the viewer with highlights, run extraction, lawyer corrections with mandatory note, partner approve/revoke of a value | E1–E5 |
| **6. Reviews and merge** | Review list + create, submit / request changes, merge preview, conflict resolver grouped by clause with mandatory reason, approval panel bound to exact revisions and hash, stale banners, atomic merge dialog (dirty-target handling), state history | V1–V9, X2–X4 |
| **7. Members, invitations, settings, audit** | Member table, add member, role change and revoke (If-Match, last-partner guard), invitations (token shown once), invite redemption page, case settings (restricted ⇒ AI off), audit log with filters | M1–M4, I1–I4, C4, AU1 |
| **8. AI assistance panel** | Request from a selection (text hash), status/progress, proposal diff, accept / reject / cancel / retry, stale reasons, AI disabled state for restricted cases, case context items, demo controls | AI1–AI12 |
| **Later** | WebSocket transport, presence, live `access.revoked` / `role.changed` | Needs API §5 |

**Order rationale:** this follows the backend's own priorities (security → integrity → end-to-end flow). The editor and sync arrive early (Stage 3) because they carry the most risk (arch §2 "risky items").

---

## 5. Decisions needed

1. **Stack:** accept Lovable's React + Vite + TanStack Router SPA in place of Next.js (everything else as specified), or build the Next.js version elsewhere.
2. **Missing API sections 5–8:** please share them if they exist, especially the WebSocket contract and the AI demo scenarios (§6.8).
3. **Invitation link:** OK to use `/invite?token=…`?
4. **Go-ahead for Stage 1.**
