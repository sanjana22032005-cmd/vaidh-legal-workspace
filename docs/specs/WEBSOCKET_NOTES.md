# WebSocket collaboration: details supplied by the user (20 Dec 2026)

Supplements `VAIDH_API_CONTRACTS_FINAL.md`, whose sections 5–8 are missing. The backend is implemented and verified.

**Endpoint:** `/api/v1/ws/cases/{case_id}/documents/{document_id}/branches/{branch_id}`

**Client events:** `hello`, `ping`, `presence.cursor`, `ops.submit`

**Server events:** `ready`, `pong`, `presence.updated`, `ack`, `nack`, `ops.applied`, `branch.head_moved`, `working_copy.reset`, `role.changed`, `access.revoked`, `session.revoked`

**Close codes:** `4401` invalid, expired or revoked session · `4403` access revoked · `4404` missing, restricted or unauthorized room · `1000` normal close

Block-level, server-authoritative; duplicate operations are deduplicated; supports reconnection, conflict handling, live role changes and access revocation. REST fallback: the working-copy and edit-operation endpoints (B5, B6).

**Not yet specified:** the payload of each event. Do not invent fields.

**AI:** AI1–AI12 are not implemented in the backend yet. Placeholder UI only.
