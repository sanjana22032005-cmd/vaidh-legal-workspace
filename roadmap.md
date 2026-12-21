# Vaidh frontend roadmap

Stages follow `docs/specs/VAIDH_FRONTEND_PLAN.md` §4. Each waits for the user's go-ahead.

- [x] Stage 1: Foundation (shell, routes, API layer, mock, login, session guard, dashboard, create case)
- [x] Stage 2: Case workspace and sources (W1, W2, S1–S6, PDF.js preview)
- [x] Stage 3: Document editor (TipTap, block IDs, working copy over REST with 2-second polling, save version, edit conflicts, read-only mode, offline queue, new draft; D1, D2, B1, B3–B8)
- [x] Stage 4: Version history page (timeline D3, version viewer D4, DOCX export D5, comparison X1, restore RS1), branches (list, create B2, guarded switching), comments in the editor (CM1–CM3: threads, replies, resolve/reopen, paragraph markers). Shapes follow docs/specs/openapi.json. Approved 20 Dec
- [x] Stage 5: Evidence (E1–E5): evidence page with summary, filters, search and table; extraction; corrections; partner approval and withdrawal; detail panel with source link
- [x] Stage 6: Reviews and merge (X1–X4, V1–V9): case-wide reviews page, new review, review page (side-by-side comparison, three-way merge, conflict resolution, feedback, partner approval, merge), merge history. Shapes follow docs/specs/BACKEND_REFERENCE_STAGE5_6.md. Approved 20 Dec
- [x] Stage 7 (the user's "Remaining Modules" brief, 20 Dec): case members (M1–M4), invitations and the acceptance page at /invite?token=… (I1–I4), case settings (C4), audit log (AU1), account settings at /settings, notifications at /notifications, AI assistant placeholder as a case tab, breadcrumbs and the bell in the top bar. Approved 20 Dec; backend integration is the next stage and must not start unasked
- [x] Final UI/UX polish (the user's "Final UI/UX Polish and Production-Ready Frontend" brief, 20 Dec; Stage 7 was approved the same day): one design system (tokens, panel and type utilities, restyled controls), shared `PageBody`/`SectionHeader`, `StatTile`, `SegmentedControl`, `FilterSelect`, `PasswordInput`; dark green sidebar, fixed top bar, compact case header; sign-in validation and password reveal; dashboard search, counts, quick actions and recent activity (the caller's sample notifications); editor status bar kept in view; evidence table; accessibility and responsive fixes. No route, API contract, service, sync or editor-model change. Waiting for the user's review
- [x] AI assistance: a clearly labelled placeholder only (AI1–AI12 are not implemented in the backend; nothing is sent anywhere and no suggestion is produced)
- [x] Live collaboration and presence over WebSocket (Stage 8, integrated by Antigravity, commit e04406c): `lib/sync/wsTransport.ts`, real mode only, REST fallback kept. Verified on 20 Dec with tests and a stubbed socket only; never run against the FastAPI backend
- [x] Stage 8 follow-ups (21 Dec, draft "Stage 8 verification", awaiting the user's review; not checked against a live backend): live role changes update the case header, tabs and actions without a reload; `presence.cursor` is sent (throttled) and other people's blocks are marked; 8 s handshake timeout with REST fallback; presence shows one entry per person. Details in docs/specs/WEBSOCKET_NOTES.md.
- [x] Reliability pass (21 Dec): 8 s `ready` timeout and a 25 s ping / 10 s pong watchdog (close, REST fallback, one retry at a time); permissions fail closed while a role change cannot be confirmed by C3; refused handshakes checked over REST. Stubbed network only, not a live backend.
- [ ] Still open from Stage 8 verification (need the running backend): 4401/4404 at connect are sent before accept, so a browser sees 1006 and the frontend relies on REST returning 401/404. (Since the reliability pass each refused handshake triggers one REST read, and a 401 or 404 there ends the socket retries; see WEBSOCKET_NOTES.) Live role changes reach only a person who has a draft open (other screens have no socket). A brief "Offline" badge can show on the first two reconnect attempts. `bun run lint` reports formatting-only (prettier) errors across the code base (2,277 on 21 Dec), no code errors; not auto-formatted at the user's request.
- [x] User settings and notifications (built in Stage 7 as the brief asked). The contracts have no endpoints for either, so the profile is read-only from A3, notification preferences are a preview that is not saved, and notifications are sample records behind `lib/notifications` (in real mode the page says they are not available)

The user will send the complete backend and frontend ZIP (OpenAPI and backend documentation) before backend integration; until then everything runs on the isolated sample services.

The user wants the whole frontend finished before backend integration, one stage per approval: after each stage report pages, components, routes, tests and outstanding issues, then wait. By the end every navigation item must lead to a working page, with no blank pages or dead buttons.

## Backend reachability

No publicly reachable HTTPS backend is configured and the hosted preview must not call 127.0.0.1, so nothing has been run against FastAPI. The real services in `src/lib/api/real/` are written against the contracts and the backend source and tested only against a stubbed fetch. Never report a backend integration test as passed unless it ran against the real backend.

## Open questions for the backend (waiting on the user)

Stage 7:
- AU1 (`GET /cases/{case_id}/audit`) is in the API contracts but not in docs/specs/openapi.json. The app follows the contracts.
- Audit action names for members and invitations: the contracts name only `access.member_revoked` and `case.updated`. The sample log uses `access.member_granted`, `access.member_role_changed`, `access.member_reinstated`, `access.invitation_created`, `access.invitation_revoked`, `access.invitation_redeemed` as placeholders; the screen shows any action it does not know from its code.
- I4 gives no way to look at an invitation before redeeming it, so the acceptance page cannot name the case or role until after acceptance.
- I4: what happens when the invited email belongs to an account in another firm (sample service: 410 like any unavailable invitation), and when an outside guest redeems an editor invitation (sample service: 422, because a guest may only be a reviewer)?
- I1: is an editor invitation to a brand-new outside person refused at creation or only at redemption?
- I3: can an expired invitation be revoked (sample service: yes), and is revoking twice a 204 or a 409 (sample service: 204)?
- M2: adding someone whose membership was revoked earlier: `membership_exists` (sample service) or a reinstatement?
- M1: are revoked members returned to every member or only to partners (sample service: everyone, without emails)?
- C4: what "closed" changes besides the status flag is not specified; the settings page says only that the case is marked closed.
- No endpoints exist for: profile or password change, notification list/read marks/preferences, firm details beyond the name and the caller's firm role in A3.

- E4: the contracts say a withdrawn approval can be given again; the backend source refuses any entry whose `approved_at` was ever set. The app follows the source and explains the refusal.
- E1 returns no trace of a withdrawn approval and no extractor version or method, so "revoked" counts and approval history cannot be shown from it (they are in the audit log, Stage 7).
- E3: a correction has no qualifier (`qualifier` is always null), so the form cannot set proposed/stated on a correction.
- E2 dedup: the unique index includes `block_ordinal` and `quote_start`, which are null for "clause absent"; in PostgreSQL nulls do not collide, so a re-run may add a second "clause absent" row. The sample service treats it as already present.
- Evidence sources carry `source_file_id`, `source_key` and `revision_no` but no file name; the name is looked up in W1.
- Reviews have no assigned reviewer and no submission timestamp; there is no case-wide list of reviews or merges (V2 is per draft), so the case pages call V2, V3 and X3 per draft and review.
- X4 choices are `take_left | take_right | custom | delete`; there is no "keep both" (custom wording covers it). `resolved_by` is a user ID without a name.
- B4/RS1: does saving a version supersede an active approval at once (contracts, sample service) or only mark it stale until the merge is tried (V3 `stale`, V8)? The app handles both.
- The contracts' `<ReviewRequest>` (`active_approval`, `stale`), `<Preview>` (`is_current`, `unresolved_conflict_ids`) and conflict type `both_modified` differ from the backend source (`approvals[]` on V3, `modify_modify`). The app follows the source.

- Which key in a 403 body names the missing permission? The client reads `required_permission`, then `permission`.
- No endpoint returns one source file by ID, and search hits and evidence sources carry only `source_file_id`. The viewer finds the file's group through W1 and S3; a `source_group_id` on those objects, or a get-by-ID endpoint, would remove that.
- W2: which fields identify a document hit (`kind: "document"`)? Only a source hit is shown in the contracts, so draft hits are listed without a link.
- S5: is `heading_path` ever null, and is there a way to tell a heading passage from body text?
- S6: are there `match` / `verdict` values other than `exact | similar` and `valid | needs_review`?
- Comments: when does `anchor_status` become `passage_unresolved`? The sample service uses it when the paragraph is still there but the quoted passage is no longer in it.
- Comments: who is the author of a comment a merge carries over (sample data: the original author)? Must `anchor_revision_id` be a version the branch is built on (sample service: yes, else 404)?
- Comments have no live event in the WebSocket list; the panel refreshes every 15 seconds.
- B2: what is the "name format" behind the 422? The sample service checks 1–120 characters only.
- RS1 `already_current`: same revision only, or same content (sample service: either)?
- X1: can one change be both `modified` and carry `moved`? The screen shows both when it does.
- B8: OpenAPI types `applied_version` as an integer; what is returned when "theirs" is kept and nothing is applied?
- OpenAPI gives no response schema for D1, B2, B4, CM2, RS1 and D5; those shapes come from the API contracts document.
- D5: the download name is built in the app (title and version number), not read from `Content-Disposition`.

## Google sign-in (requested 20 Dec)

- [x] Login page: "Continue with Google" button under the form with an OR divider, official branding, marked as not yet configured. No OAuth endpoint is invented and no sign-in is simulated.
- [ ] Waits on the backend: the Google OAuth endpoints (Authorization Code + PKCE, verified server-side, sets the normal session cookie, returns the normal user and CSRF data). Wire the button once they are in the contracts.
