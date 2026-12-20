# Vaidh frontend roadmap

Stages follow `docs/specs/VAIDH_FRONTEND_PLAN.md` §4. Each waits for the user's go-ahead.

- [x] Stage 1: Foundation (shell, routes, API layer, mock, login, session guard, dashboard, create case)
- [x] Stage 2: Case workspace and sources (W1, W2, S1–S6, PDF.js preview)
- [x] Stage 3: Document editor (TipTap, block IDs, working copy over REST with 2-second polling, save version, edit conflicts, read-only mode, offline queue, new draft; D1, D2, B1, B3–B8). Waiting for the user's review before Stage 4
- [ ] Stage 4: Revision history and branch management, comments (B2, D3–D5, X1, RS1, CM1–CM3)
- [ ] Stage 5: Evidence extraction and review (E1–E5)
- [ ] Stage 6: Comparison, three-way merge preview, review requests, partner approval and merge (V1–V9, X2–X4)
- [ ] Stage 7: Case members and invitations (/invite?token=…), case settings, audit log (M1–M4, I1–I4, C4, AU1)
- [ ] Stage 8: AI assistance panel as a clearly labelled placeholder only (AI1–AI12 are not implemented in the backend; no mock AI presented as real)
- [ ] Live collaboration and presence over WebSocket. Endpoint, event names and close codes are in docs/specs/WEBSOCKET_NOTES.md; message payloads are still not specified, so ask for them before building
- [ ] User settings and notifications (requested 20 Dec). The contracts have no endpoints for either (no profile, password change or notification API), so ask what these screens should show before building

The user wants the whole frontend finished before backend integration, one stage per approval: after each stage report pages, components, routes, tests and outstanding issues, then wait. By the end every navigation item must lead to a working page, with no blank pages or dead buttons.

## Open questions for the backend (waiting on the user)

- Which key in a 403 body names the missing permission? The client reads `required_permission`, then `permission`.
- No endpoint returns one source file by ID, and search hits and evidence sources carry only `source_file_id`. The viewer finds the file's group through W1 and S3; a `source_group_id` on those objects, or a get-by-ID endpoint, would remove that.
- W2: which fields identify a document hit (`kind: "document"`)? Only a source hit is shown in the contracts, so draft hits are listed without a link.
- S5: is `heading_path` ever null, and is there a way to tell a heading passage from body text?
- S6: are there `match` / `verdict` values other than `exact | similar` and `valid | needs_review`?
- WebSocket message payloads (see docs/specs/WEBSOCKET_NOTES.md).

## Google sign-in (requested 20 Dec)

- [x] Login page: "Continue with Google" button under the form with an OR divider, official branding, marked as not yet configured. No OAuth endpoint is invented and no sign-in is simulated.
- [ ] Waits on the backend: the Google OAuth endpoints (Authorization Code + PKCE, verified server-side, sets the normal session cookie, returns the normal user and CSRF data). Wire the button once they are in the contracts.
