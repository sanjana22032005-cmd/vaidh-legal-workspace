"""Integration tests for native FastAPI WebSocket collaboration and revocation."""

from __future__ import annotations

import asyncio
import json
import uuid
from typing import Any

from httpx import ASGITransport, AsyncClient
from starlette.websockets import WebSocketDisconnect

from app.config import get_settings
from app.main import app
from app.modules.collaboration.hub import collaboration_hub
from scripts.seed import CASE_UUIDS

SEED_PW = get_settings().seed_default_password
COOKIE_NAME = get_settings().session_cookie_name
CASE_FIRM_B = str(CASE_UUIDS["B-MATTER-001"])


class _AsgiWsSession:
    """Minimal in-loop ASGI WebSocket harness (avoids cross-loop asyncpg issues)."""

    def __init__(
        self,
        path: str,
        cookie_value: str | None,
        extra_headers: list[tuple[bytes, bytes]] | None = None,
    ) -> None:
        self.in_q: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self.out_q: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        headers = []
        if cookie_value is not None:
            headers.append((b"cookie", f"{COOKIE_NAME}={cookie_value}".encode("latin-1")))
        if extra_headers:
            headers.extend(extra_headers)
        scope = {
            "type": "websocket",
            "asgi": {"version": "3.0", "spec_version": "2.3"},
            "http_version": "1.1",
            "scheme": "ws",
            "path": path,
            "raw_path": path.encode("ascii"),
            "query_string": b"",
            "headers": headers,
            "client": ("127.0.0.1", 50000),
            "server": ("testserver", 80),
            "subprotocols": [],
        }
        self._task = asyncio.create_task(app(scope, self._receive, self._send))

    async def _receive(self) -> dict[str, Any]:
        return await self.in_q.get()

    async def _send(self, message: dict[str, Any]) -> None:
        await self.out_q.put(message)

    async def start(self) -> dict[str, Any]:
        await self.in_q.put({"type": "websocket.connect"})
        return await asyncio.wait_for(self.out_q.get(), timeout=5.0)

    async def send_json(self, data: dict[str, Any]) -> None:
        await self.in_q.put({"type": "websocket.receive", "text": json.dumps(data)})

    async def recv_event(self, timeout: float = 5.0) -> dict[str, Any]:
        msg = await asyncio.wait_for(self.out_q.get(), timeout=timeout)
        if msg["type"] == "websocket.close":
            raise WebSocketDisconnect(code=msg.get("code", 1000))
        return json.loads(msg["text"])

    async def recv_until(self, event_type: str, timeout: float = 5.0) -> dict[str, Any]:
        deadline = asyncio.get_event_loop().time() + timeout
        while True:
            rem = max(0.05, deadline - asyncio.get_event_loop().time())
            ev = await self.recv_event(timeout=rem)
            if ev.get("type") == event_type:
                return ev

    async def close(self) -> None:
        await self.in_q.put({"type": "websocket.disconnect", "code": 1000})
        try:
            await asyncio.wait_for(self._task, timeout=3.0)
        except (TimeoutError, asyncio.CancelledError):
            self._task.cancel()


async def _login(email: str) -> tuple[AsyncClient, str, str]:
    c = AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver")
    r = await c.post("/api/v1/auth/login", json={"email": email, "password": SEED_PW})
    assert r.status_code == 200, r.text
    cookie = c.cookies.get(COOKIE_NAME)
    assert cookie is not None
    return c, r.json()["csrf_token"], cookie


def _para(bid: str, text: str) -> dict[str, Any]:
    return {
        "block_id": bid,
        "type": "paragraph",
        "level": None,
        "list": None,
        "lang": "en",
        "runs": [{"text": text, "bold": False, "italic": False}],
    }


async def test_ws_auth_isolation_collab_dedupe_offline_and_revocation() -> None:
    await collaboration_hub.reset_all()
    maya, maya_csrf, maya_cookie = await _login("maya@mehtarao.example")
    arjun, arjun_csrf, arjun_cookie = await _login("arjun@mehtarao.example")
    kabir, _, kabir_cookie = await _login("kabir@reviewer.example")
    leena, _, leena_cookie = await _login("leena@iyermenon.example")
    try:
        uid = uuid.uuid4().hex[:6]
        case_resp = await maya.post(
            "/api/v1/cases",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"wc-{uid}"},
            json={
                "client_name": "WS Client",
                "external_ref": f"WS-{uid}",
                "name": f"WS Case {uid}",
                "restricted": False,
            },
        )
        assert case_resp.status_code == 201
        case_id = case_resp.json()["id"]

        m_arjun = await maya.post(
            f"/api/v1/cases/{case_id}/members",
            headers={"X-CSRF-Token": maya_csrf},
            json={"user_email": "arjun@mehtarao.example", "role": "editor"},
        )
        assert m_arjun.status_code == 201
        arjun_membership_id = m_arjun.json()["id"]
        arjun_mv = m_arjun.json()["membership_version"]

        m_kabir = await maya.post(
            f"/api/v1/cases/{case_id}/members",
            headers={"X-CSRF-Token": maya_csrf},
            json={"user_email": "kabir@reviewer.example", "role": "reviewer"},
        )
        assert m_kabir.status_code == 201

        doc = (
            await maya.post(
                f"/api/v1/cases/{case_id}/documents",
                headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"wd-{uid}"},
                json={"mode": "blank", "title": f"WS Doc {uid}", "folder_path": "Drafts"},
            )
        ).json()
        doc_id = doc["document"]["id"]
        br_id = doc["main_branch"]["id"]
        ws_path = f"/api/v1/ws/cases/{case_id}/documents/{doc_id}/branches/{br_id}"

        # 1. Invalid/missing cookie -> close 4401.
        ws_bad = _AsgiWsSession(ws_path, None)
        first = await ws_bad.start()
        assert first["type"] == "websocket.close" and first["code"] == 4401
        await ws_bad.close()

        # 2. Cross-firm user -> close 4404.
        ws_cross = _AsgiWsSession(ws_path, leena_cookie)
        first_cross = await ws_cross.start()
        assert first_cross["type"] == "websocket.close" and first_cross["code"] == 4404
        await ws_cross.close()

        # 3. Connect Maya, Arjun (editor), and Kabir (reviewer).
        ws_maya = _AsgiWsSession(ws_path, maya_cookie)
        ws_arjun = _AsgiWsSession(ws_path, arjun_cookie)
        ws_kabir = _AsgiWsSession(ws_path, kabir_cookie)
        assert (await ws_maya.start())["type"] == "websocket.accept"
        ready_maya = await ws_maya.recv_until("ready")
        assert ready_maya["mode"] == "edit"
        b0_id = ready_maya["blocks"][0]["block_id"]
        b0_rev = ready_maya["blocks"][0]["rev"]

        assert (await ws_arjun.start())["type"] == "websocket.accept"
        ready_arjun = await ws_arjun.recv_until("ready")
        assert ready_arjun["mode"] == "edit"

        assert (await ws_kabir.start())["type"] == "websocket.accept"
        ready_kabir = await ws_kabir.recv_until("ready")
        assert ready_kabir["mode"] == "read"

        # Reviewer cannot submit edits -> nack(read_only).
        await ws_kabir.send_json(
            {
                "type": "ops.submit",
                "client_id": str(uuid.uuid4()),
                "op_id": str(uuid.uuid4()),
                "base_version": 1,
                "changes": [
                    {
                        "block_id": b0_id,
                        "action": "update",
                        "base_rev": b0_rev,
                        "block": _para(b0_id, "No"),
                    }
                ],
            }
        )
        nack_k = await ws_kabir.recv_until("nack")
        assert nack_k["code"] == "read_only"

        # 4. Two users edit separate blocks live -> both receive ack + other gets ops.applied.
        b1_id = str(uuid.uuid4())
        op_maya_id = str(uuid.uuid4())
        client_maya = str(uuid.uuid4())
        maya_op_msg = {
            "type": "ops.submit",
            "client_id": client_maya,
            "op_id": op_maya_id,
            "base_version": 1,
            "changes": [
                {
                    "block_id": b0_id,
                    "action": "update",
                    "base_rev": b0_rev,
                    "block": _para(b0_id, "Maya block 0"),
                }
            ],
        }
        await ws_maya.send_json(maya_op_msg)
        ack_m = await ws_maya.recv_until("ack")
        assert ack_m["status"] == "applied" and ack_m["duplicate"] is False
        pushed_a = await ws_arjun.recv_until("ops.applied")
        assert pushed_a["op_id"] == op_maya_id

        # Duplicate op_id -> ack duplicate=True, no re-apply.
        await ws_maya.send_json(maya_op_msg)
        ack_dup = await ws_maya.recv_until("ack")
        assert ack_dup["duplicate"] is True
        assert ack_dup["applied_version"] == ack_m["applied_version"]

        # Arjun inserts a separate block cleanly.
        op_arjun_id = str(uuid.uuid4())
        await ws_arjun.send_json(
            {
                "type": "ops.submit",
                "client_id": str(uuid.uuid4()),
                "op_id": op_arjun_id,
                "base_version": 1,
                "changes": [
                    {
                        "block_id": b1_id,
                        "action": "insert",
                        "base_rev": 0,
                        "after_block_id": b0_id,
                        "block": _para(b1_id, "Arjun separate block"),
                    }
                ],
            }
        )
        ack_a = await ws_arjun.recv_until("ack")
        assert ack_a["status"] == "applied"
        pushed_m = await ws_maya.recv_until("ops.applied")
        assert pushed_m["op_id"] == op_arjun_id

        # 5. Offline recovery: disconnect Maya, Arjun edits via REST, Maya reconnects & rebases.
        await ws_maya.close()
        rest_edit = await arjun.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/branches/{br_id}/ops",
            headers={"X-CSRF-Token": arjun_csrf},
            json={
                "client_id": str(uuid.uuid4()),
                "op_id": str(uuid.uuid4()),
                "base_version": ack_a["working_version"],
                "changes": [
                    {
                        "block_id": b0_id,
                        "action": "update",
                        "base_rev": ack_m["applied_version"],
                        "block": _para(b0_id, "Arjun REST edit while Maya offline"),
                    }
                ],
            },
        )
        assert rest_edit.status_code == 200

        ws_maya2 = _AsgiWsSession(ws_path, maya_cookie)
        assert (await ws_maya2.start())["type"] == "websocket.accept"
        ready_m2 = await ws_maya2.recv_until("ready")
        assert ready_m2["working_version"] == rest_edit.json()["working_version"]

        # Maya sends stale offline op against b0 -> ack conflicted retaining both versions!
        await ws_maya2.send_json(
            {
                "type": "ops.submit",
                "client_id": client_maya,
                "op_id": str(uuid.uuid4()),
                "base_version": ack_m["working_version"],
                "changes": [
                    {
                        "block_id": b0_id,
                        "action": "update",
                        "base_rev": ack_m["applied_version"],  # stale!
                        "block": _para(b0_id, "Maya offline edit"),
                    }
                ],
            }
        )
        ack_conf = await ws_maya2.recv_until("ack")
        assert ack_conf["status"] == "conflicted"
        assert (
            ack_conf["conflicts"][0]["theirs"]["runs"][0]["text"]
            == "Arjun REST edit while Maya offline"
        )
        assert ack_conf["conflicts"][0]["yours"]["runs"][0]["text"] == "Maya offline edit"

        # 6. Role downgrade (editor -> reviewer) during active WS pushes role.changed(mode="read")
        #    and rejects subsequent edits with nack(read_only).
        downgrade = await maya.patch(
            f"/api/v1/cases/{case_id}/members/{arjun_membership_id}",
            headers={"X-CSRF-Token": maya_csrf, "If-Match": f'"{arjun_mv}"'},
            json={"role": "reviewer"},
        )
        assert downgrade.status_code == 200
        arjun_mv = downgrade.json()["membership_version"]
        ev_role = await ws_arjun.recv_until("role.changed")
        assert ev_role["role"] == "reviewer" and ev_role["mode"] == "read"
        await ws_arjun.send_json(
            {
                "type": "ops.submit",
                "client_id": str(uuid.uuid4()),
                "op_id": str(uuid.uuid4()),
                "base_version": 1,
                "changes": [
                    {
                        "block_id": b0_id,
                        "action": "update",
                        "base_rev": b0_rev,
                        "block": _para(b0_id, "Denied after downgrade"),
                    }
                ],
            }
        )
        nack_down = await ws_arjun.recv_until("nack")
        assert nack_down["code"] == "read_only"

        # 7. Access revocation during active WS session -> receives access.revoked & closes 4403!
        rev_resp = await maya.delete(
            f"/api/v1/cases/{case_id}/members/{arjun_membership_id}",
            headers={"X-CSRF-Token": maya_csrf, "If-Match": f'"{arjun_mv}"'},
        )
        assert rev_resp.status_code == 204
        ev_rev = await ws_arjun.recv_until("access.revoked")
        assert ev_rev["type"] == "access.revoked"
        closed_4403 = False
        try:
            await ws_arjun.recv_event(timeout=2.0)
        except WebSocketDisconnect as exc:
            closed_4403 = exc.code == 4403
        assert closed_4403 is True

        # 7. Logout closes Maya's active WS with 4401.
        lo = await maya.post("/api/v1/auth/logout", headers={"X-CSRF-Token": maya_csrf})
        assert lo.status_code == 204
        ev_lo = await ws_maya2.recv_until("session.revoked")
        assert ev_lo["type"] == "session.revoked"
        closed_4401 = False
        try:
            await ws_maya2.recv_event(timeout=2.0)
        except WebSocketDisconnect as exc:
            closed_4401 = exc.code == 4401
        assert closed_4401 is True

        await ws_maya2.close()
        await ws_arjun.close()
        await ws_kabir.close()
    finally:
        await collaboration_hub.reset_all()
        for c in (maya, arjun, kabir, leena):
            await c.aclose()


async def test_ws_concurrent_ops_preserve_both_edits_no_lost_update() -> None:
    """Regression: two simultaneous WS ops.submit frames against the same branch must serialize.

    Previously _authorize_ws_branch populated Branch in the SQLAlchemy identity map before
    submit_edit_op called SELECT ... FOR UPDATE without populate_existing=True, causing both
    concurrent ops to commit the same applied_version and silently overwrite one edit.
    """
    await collaboration_hub.reset_all()
    maya, maya_csrf, maya_cookie = await _login("maya@mehtarao.example")
    arjun, _, arjun_cookie = await _login("arjun@mehtarao.example")
    try:
        uid = uuid.uuid4().hex[:6]
        case_resp = await maya.post(
            "/api/v1/cases",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"wsc-{uid}"},
            json={
                "client_name": "WS Concurrency",
                "external_ref": f"WSC-{uid}",
                "name": f"WS Concurrency Case {uid}",
                "restricted": False,
            },
        )
        assert case_resp.status_code == 201
        case_id = case_resp.json()["id"]

        grant = await maya.post(
            f"/api/v1/cases/{case_id}/members",
            headers={"X-CSRF-Token": maya_csrf},
            json={"user_email": "arjun@mehtarao.example", "role": "editor"},
        )
        assert grant.status_code == 201

        doc_resp = await maya.post(
            f"/api/v1/cases/{case_id}/documents",
            headers={"X-CSRF-Token": maya_csrf, "Idempotency-Key": f"wscd-{uid}"},
            json={"mode": "blank", "title": "Concurrent Draft", "folder_path": "Drafts"},
        )
        assert doc_resp.status_code == 201
        doc_id = doc_resp.json()["document"]["id"]
        branch_id = doc_resp.json()["main_branch"]["id"]

        # Seed two distinct blocks first
        b1_id = str(uuid.uuid4())
        b2_id = str(uuid.uuid4())
        wc0 = await maya.get(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/branches/{branch_id}/working-copy"
        )
        assert wc0.status_code == 200
        first_bid = wc0.json()["blocks"][0]["block_id"]
        seed_op = await maya.post(
            f"/api/v1/cases/{case_id}/documents/{doc_id}/branches/{branch_id}/ops",
            headers={"X-CSRF-Token": maya_csrf},
            json={
                "client_id": str(uuid.uuid4()),
                "op_id": str(uuid.uuid4()),
                "base_version": wc0.json()["working_version"],
                "changes": [
                    {
                        "block_id": b1_id,
                        "action": "insert",
                        "base_rev": 0,
                        "after_block_id": first_bid,
                        "block": _para(b1_id, "Block One Initial"),
                    },
                    {
                        "block_id": b2_id,
                        "action": "insert",
                        "base_rev": 0,
                        "after_block_id": b1_id,
                        "block": _para(b2_id, "Block Two Initial"),
                    },
                ],
            },
        )
        assert seed_op.status_code == 200
        wc1 = (
            await maya.get(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/branches/{branch_id}/working-copy"
            )
        ).json()
        base_ver = wc1["working_version"]
        rev_b1 = next(b["rev"] for b in wc1["blocks"] if b["block_id"] == b1_id)
        rev_b2 = next(b["rev"] for b in wc1["blocks"] if b["block_id"] == b2_id)

        ws_path = f"/api/v1/ws/cases/{case_id}/documents/{doc_id}/branches/{branch_id}"
        ws_maya = _AsgiWsSession(ws_path, maya_cookie)
        ws_arjun = _AsgiWsSession(ws_path, arjun_cookie)
        assert (await ws_maya.start())["type"] == "websocket.accept"
        assert (await ws_arjun.start())["type"] == "websocket.accept"
        await ws_maya.recv_until("ready")
        await ws_arjun.recv_until("ready")

        # Fire two simultaneous WS ops.submit frames against the same base_version
        op_maya = {
            "type": "ops.submit",
            "client_id": str(uuid.uuid4()),
            "op_id": str(uuid.uuid4()),
            "base_version": base_ver,
            "changes": [
                {
                    "block_id": b1_id,
                    "action": "update",
                    "base_rev": rev_b1,
                    "block": _para(b1_id, "Maya Concurrent Edit"),
                }
            ],
        }
        op_arjun = {
            "type": "ops.submit",
            "client_id": str(uuid.uuid4()),
            "op_id": str(uuid.uuid4()),
            "base_version": base_ver,
            "changes": [
                {
                    "block_id": b2_id,
                    "action": "update",
                    "base_rev": rev_b2,
                    "block": _para(b2_id, "Arjun Concurrent Edit"),
                }
            ],
        }
        await asyncio.gather(ws_maya.send_json(op_maya), ws_arjun.send_json(op_arjun))
        ack_maya, ack_arjun = await asyncio.gather(
            ws_maya.recv_until("ack"),
            ws_arjun.recv_until("ack"),
        )

        # Versions MUST be strictly distinct and monotonic (base_ver+1, base_ver+2)
        applied_versions = sorted([ack_maya["applied_version"], ack_arjun["applied_version"]])
        assert applied_versions == [base_ver + 1, base_ver + 2], (ack_maya, ack_arjun)

        # PostgreSQL working copy MUST contain BOTH edits (zero lost update!)
        wc_final = (
            await maya.get(
                f"/api/v1/cases/{case_id}/documents/{doc_id}/branches/{branch_id}/working-copy"
            )
        ).json()
        assert wc_final["working_version"] == base_ver + 2
        texts = {
            b["block_id"]: "".join(r["text"] for r in b["runs"]) for b in wc_final["blocks"]
        }
        assert texts[b1_id] == "Maya Concurrent Edit"
        assert texts[b2_id] == "Arjun Concurrent Edit"

        await ws_maya.close()
        await ws_arjun.close()
    finally:
        await collaboration_hub.reset_all()
        for c in (maya, arjun):
            await c.aclose()


async def test_ws_rejects_disallowed_cross_site_origin() -> None:
    """Regression: CSWSH protection rejects foreign Origin headers with close code 4403."""
    from app.modules.collaboration.router import _is_allowed_ws_origin

    class _FakeWs:
        def __init__(self, headers: dict[str, str]) -> None:
            self.headers = headers

    allowed = ["http://localhost:3000"]
    assert _is_allowed_ws_origin(_FakeWs({}), allowed) is True
    assert _is_allowed_ws_origin(_FakeWs({"origin": "http://localhost:3000"}), allowed) is True
    assert (
        _is_allowed_ws_origin(
            _FakeWs({"origin": "http://127.0.0.1:3000", "host": "127.0.0.1:3000"}), allowed
        )
        is True
    )
    assert (
        _is_allowed_ws_origin(
            _FakeWs({"origin": "https://evil.example", "host": "127.0.0.1:3000"}), allowed
        )
        is False
    )

    maya, _, maya_cookie = await _login("maya@mehtarao.example")
    try:
        ws_evil = _AsgiWsSession(
            "/api/v1/ws/cases/00000000-0000-0000-0000-000000000001"
            "/documents/00000000-0000-0000-0000-000000000002"
            "/branches/00000000-0000-0000-0000-000000000003",
            maya_cookie,
            extra_headers=[(b"origin", b"https://evil.example"), (b"host", b"127.0.0.1:3000")],
        )
        msg = await ws_evil.start()
        assert msg.get("type") == "websocket.close"
        assert msg.get("code") == 4403
        await ws_evil.close()
    finally:
        await maya.aclose()
