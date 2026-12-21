# WebSocket collaboration: details supplied by the user (20 Dec 2026)

Supplements `VAIDH_API_CONTRACTS_FINAL.md`, whose sections 5–8 are missing. The backend is implemented and verified.

**Endpoint:** `/api/v1/ws/cases/{case_id}/documents/{document_id}/branches/{branch_id}`

**Client events:** `hello`, `ping`, `presence.cursor`, `ops.submit`

**Server events:** `ready`, `pong`, `presence.updated`, `ack`, `nack`, `ops.applied`, `branch.head_moved`, `working_copy.reset`, `role.changed`, `access.revoked`, `session.revoked`

**Close codes:** `4401` invalid, expired or revoked session · `4403` access revoked · `4404` missing, restricted or unauthorized room · `1000` normal close

Block-level, server-authoritative; duplicate operations are deduplicated; supports reconnection, conflict handling, live role changes and access revocation. REST fallback: the working-copy and edit-operation endpoints (B5, B6).

**Payloads (supplied 20 Dec 2026, later the same day):** the backend source for the hub and the WebSocket router is in `BACKEND_REFERENCE_STAGE5_6.md` (`collaboration/hub.py`, `collaboration/router.py`, and `tests/integration/test_collaboration_ws.py`). It defines every message, so the payloads are no longer unknown. Take fields only from there:

- Client → server: `{type:"hello"}`, `{type:"ping"}`, `{type:"presence.cursor", block_id}`, `{type:"ops.submit", client_id, op_id, base_version, changes}` (the B6 body).
- `ready`: `branch_id, document_id, head_revision_id, head_version, working_version, saved_version, dirty, role, mode ("edit"|"read"), membership_version, blocks, presence`.
- `presence.updated`: `users: [{user_id, display_name, role, active_block_id}]`.
- `ack`: `op_id, status, duplicate, applied_version, working_version, applied_block_ids, conflicts`. `nack`: `op_id, code, message` (+ `errors` for `validation_error`; codes seen: `session_invalid`, `access_revoked`, `read_only`, `validation_error`, or an API error code).
- `ops.applied`: `branch_id, op_id, author {id, display_name}, working_version, applied_block_ids, changes`.
- `branch.head_moved`: `branch_id, head_revision_id, head_version, saved_version, working_version`.
- `working_copy.reset`: the same plus `blocks` and `reason` (e.g. `"merge"`).
- `role.changed`, `access.revoked` (`reason`), `session.revoked`, `pong`, and `error` (`code, message`).

Presence is per connection and carries only the active block, not a caret position. The WebSocket transport was added in Stage 8 (`src/lib/sync/wsTransport.ts`, used in real mode only; the sample services have no socket).

**Checked on 20 Dec 2026 (final verification), not against a live backend:**

- `collaboration/router.py` closes with `4401` and `4404` *before* `websocket.accept()`. A browser cannot read a close code from a refused handshake: it reports `1006`. So at connect time the frontend will not see `4401`/`4404`; it retries, moves to the REST fallback, and the REST calls then return 401 or 404. Codes sent after the socket is accepted (`4401` on logout, `4403` on revocation) do reach the browser. To be confirmed against the running backend.
- ~~The frontend never sends `presence.cursor`~~ and ~~no handshake timeout~~: both fixed on 21 Dec 2026, see below.

**Collaboration follow-up (21 Dec 2026), not checked against a live backend:**

- **Live role changes.** `role.changed` (or a changed `role` on a polled working copy) updates the draft at once; the case frame shows the new role and reads C3 again for `my_permissions` without unmounting the open screen (`CaseLayout.roleChanged`). Permissions are never derived from the role. Editing resumes without a reload when rights return and no text was lost.
- **Cursor presence.** The editor sends `{type:"presence.cursor", block_id}` when the reader's block changes: at most one message per 400 ms, never a repeat of the same block, and again after each `ready` (a new connection starts with no position). Other people's `active_block_id` is shown as a marker on the block and in the people panel. The protocol carries a block only, so there is no caret or selection.
- **Connection timeout.** A handshake that has not opened after 8 s is abandoned and closed; the state goes to `fallback` (REST polling) at once and reconnecting continues with the usual backoff, one socket at a time. A socket that opens after it was abandoned is closed.
- **One entry per person.** The hub lists presence per connection. `lib/sync/presence.ts` collapses the list by `user_id`: a person is listed while any of their connections is, with the role of the newest connection and the position of the newest connection that reports one.

**Reliability pass (21 Dec 2026, later), not checked against a live backend:**

- **Ready timeout.** The server sends `ready` straight after accepting. An open socket with no `ready` after 8 s is detached, closed (`1000`, `ready_timeout`) and replaced after the usual backoff; the state goes to `fallback` at once. Edits still waiting for an `ack` on it are sent by REST (B6) with the same `op_id`.
- **Heartbeat.** A `ping` goes out every 25 s. If nothing at all (a `pong` or any other message) arrives within 10 s of a ping, the socket is treated the same way (`pong_timeout`). Worst case a dead connection is noticed after about 35 s.
- **After an unusable connection** the next one is not shown as live, and carries no edits, until its `ready` arrives, so a server that accepts and stays silent cannot flip the state between Live and Polling.
- **Handshake refusal (4401 / 4404 before `accept`).** Browser limitation: the WebSocket API exposes no status or close code for a handshake that was refused; every such failure is `1006`, the same as a network fault or a proxy that blocks upgrades. The client therefore cannot tell them apart from the socket alone, and does not guess: `1006` never signs anyone out or shows "access lost" by itself. Instead each refused handshake triggers one REST read of the working copy (B5), in a hidden tab too. `401` there ends the socket retries and the session layer signs the user out; `404` ends the retries and the draft shows its access-lost notice; any other result (success, network error, 5xx) keeps retrying on the REST fallback. The same applies to any REST call the transport makes (B5, B6). Codes sent on an accepted socket (`4401`, `4403`, `4404`) are read directly, as before.
- **Not reliably detectable client-side:** which of 4401/4404 the server chose at handshake (only the REST answer says); a session that expires while a healthy socket stays open and the server sends no `session.revoked`/`4401`; a backgrounded tab whose timers the browser throttles (the heartbeat may then fire late, or cause one needless reconnect on wake).
- **Unconfirmed permissions.** After a role change the case frame reads C3 again. If that read fails, or has not answered within 2 s, `my_permissions` is cut down to `case.read` (when it was already held) until a read succeeds; it retries after 1, 3 and 8 s and then every 15 s, and on request. Nothing is derived from the role name. The open draft becomes read-only but is not reloaded: typed text stays, is still sent if the draft's own mode allows it, and the unsaved-text warning is unchanged.

**AI:** AI1–AI12 are not implemented in the backend yet. Placeholder UI only.
