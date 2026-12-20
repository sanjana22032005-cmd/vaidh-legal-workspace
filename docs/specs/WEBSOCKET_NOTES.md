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

Presence is per connection and carries only the active block, not a caret position. The WebSocket transport is still not built in the frontend (it was not part of Stages 5 and 6).

**AI:** AI1–AI12 are not implemented in the backend yet. Placeholder UI only.
