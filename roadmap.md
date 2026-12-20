# Vaidh frontend roadmap

Stages follow `docs/specs/VAIDH_FRONTEND_PLAN.md` §4. Each waits for the user's go-ahead.

- [x] Stage 1: Foundation (shell, routes, API layer, mock, login, session guard, dashboard, create case)
- [x] Stage 2: Case workspace and sources (W1, W2, S1–S6, PDF.js preview)
- [ ] Stage 3: Editor and sync (D1, D2, B1, B3–B8; add TipTap)
- [ ] Stage 4: Branches, versions, comments
- [ ] Stage 5: Evidence
- [ ] Stage 6: Reviews and merge
- [ ] Stage 7: Members, invitations (/invite?token=…), settings, audit
- [ ] Stage 8: AI assistance panel as a clearly labelled placeholder only (AI1–AI12 are not implemented in the backend; no mock AI presented as real)
- [ ] Later: WebSocket transport. Endpoint, event names and close codes are in docs/specs/WEBSOCKET_NOTES.md; message payloads are still not specified, so ask for them before building

## Open questions for the backend (waiting on the user)

- Which key in a 403 body names the missing permission? The client reads `required_permission`, then `permission`.
- No endpoint returns one source file by ID, and search hits and evidence sources carry only `source_file_id`. The viewer finds the file's group through W1 and S3; a `source_group_id` on those objects, or a get-by-ID endpoint, would remove that.
- W2: which fields identify a document hit (`kind: "document"`)? Only a source hit is shown in the contracts, so draft hits are listed without a link.
- S5: is `heading_path` ever null, and is there a way to tell a heading passage from body text?
- S6: are there `match` / `verdict` values other than `exact | similar` and `valid | needs_review`?
- WebSocket message payloads (see docs/specs/WEBSOCKET_NOTES.md).

## Google sign-in (requested 20 Dec)

- [ ] Login page: "Continue with Google" button under the form with an OR divider, official branding, marked as not yet configured. No OAuth endpoint is invented and no sign-in is simulated.
- [ ] Waits on the backend: the Google OAuth endpoints (Authorization Code + PKCE, verified server-side, sets the normal session cookie, returns the normal user and CSRF data). Wire the button once they are in the contracts.
