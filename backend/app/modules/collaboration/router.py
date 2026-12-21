"""Native FastAPI WebSocket endpoint for live collaborative editing and offline recovery."""

from __future__ import annotations

import uuid
from typing import Any
from urllib.parse import urlparse

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.core.db import get_session_factory
from app.core.errors import AppError
from app.modules.collaboration.hub import ConnectedClient, collaboration_hub
from app.modules.documents.models import Branch, Document
from app.modules.documents.schemas import SubmitOpRequest
from app.modules.documents.service import submit_edit_op
from app.modules.identity.models import Case, CaseMembership, Firm, User
from app.modules.identity.models import Session as DbSession
from app.modules.identity.policy import ROLE_PERMISSIONS, CaseAccess
from app.modules.identity.service import resolve_session

collab_router = APIRouter(tags=["collaboration"])


async def _authenticate_ws_session(
    session: AsyncSession, raw_token: str | None
) -> tuple[DbSession, User, Firm] | None:
    """Validate session cookie strictly against PostgreSQL (reuses identity.resolve_session)."""
    ctx = await resolve_session(session, raw_token=raw_token, touch=False)
    if ctx is None:
        return None
    return ctx.session_row, ctx.user, ctx.firm


async def _authorize_ws_branch(
    session: AsyncSession,
    *,
    user: User,
    case_id_str: str,
    doc_id_str: str,
    branch_id_str: str,
) -> tuple[CaseAccess, Document, Branch] | None:
    """Uniform authorization check for WebSocket room entry (same firm + active member)."""
    try:
        case_uuid = uuid.UUID(case_id_str)
        doc_uuid = uuid.UUID(doc_id_str)
        branch_uuid = uuid.UUID(branch_id_str)
    except (ValueError, TypeError):
        return None

    case_row = await session.scalar(
        select(Case).where(Case.id == case_uuid, Case.firm_id == user.firm_id)
    )
    if case_row is None:
        return None
    membership = await session.scalar(
        select(CaseMembership).where(
            CaseMembership.case_id == case_uuid,
            CaseMembership.firm_id == user.firm_id,
            CaseMembership.user_id == user.id,
            CaseMembership.status == "active",
        )
    )
    if membership is None:
        return None
    doc = await session.scalar(
        select(Document).where(Document.id == doc_uuid, Document.case_id == case_uuid)
    )
    if doc is None:
        return None
    branch = await session.scalar(
        select(Branch).where(
            Branch.id == branch_uuid,
            Branch.document_id == doc_uuid,
            Branch.case_id == case_uuid,
        )
    )
    if branch is None:
        return None
    return CaseAccess(user=user, case=case_row, membership=membership), doc, branch


def _ready_payload(
    *,
    branch: Branch,
    role: str,
    membership_version: int,
    presence: list[dict[str, Any]],
) -> dict[str, Any]:
    mode = "edit" if role in {"partner", "editor"} else "read"
    return {
        "type": "ready",
        "branch_id": str(branch.id),
        "document_id": str(branch.document_id),
        "head_revision_id": str(branch.head_revision_id),
        "head_version": branch.head_version,
        "working_version": branch.working_version,
        "saved_version": branch.saved_version,
        "dirty": branch.working_version > branch.saved_version,
        "role": role,
        "mode": mode,
        "membership_version": membership_version,
        "blocks": branch.working_content,
        "presence": presence,
    }


def _is_allowed_ws_origin(websocket: WebSocket, allowed_origins: list[str]) -> bool:
    """Block Cross-Site WebSocket Hijacking (CSWSH) when an Origin header is supplied."""
    origin = websocket.headers.get("origin")
    if not origin:
        # Non-browser WebSocket clients omit Origin; session cookie auth still applies.
        return True
    normalized = origin.strip().rstrip("/").lower()
    if normalized in {o.strip().rstrip("/").lower() for o in allowed_origins if o.strip()}:
        return True
    host = (websocket.headers.get("host") or "").strip().lower()
    parsed = urlparse(normalized)
    return bool(host and parsed.scheme in {"http", "https"} and parsed.netloc == host)


@collab_router.websocket(
    "/ws/cases/{case_id}/documents/{document_id}/branches/{branch_id}"
)
async def branch_collab_ws(
    websocket: WebSocket,
    case_id: str,
    document_id: str,
    branch_id: str,
) -> None:
    """Native FastAPI WebSocket endpoint for branch editing, presence, and offline recovery."""
    settings = get_settings()
    if not _is_allowed_ws_origin(websocket, settings.cors_origin_list):
        await websocket.close(code=4403, reason="origin_not_allowed")
        return
    raw_token = websocket.cookies.get(settings.session_cookie_name)
    factory = get_session_factory()

    async with factory() as session:
        auth = await _authenticate_ws_session(session, raw_token)
        if auth is None:
            await websocket.close(code=4401, reason="unauthenticated")
            return
        sess_row, user, _firm = auth
        authz = await _authorize_ws_branch(
            session,
            user=user,
            case_id_str=case_id,
            doc_id_str=document_id,
            branch_id_str=branch_id,
        )
        if authz is None:
            await websocket.close(code=4404, reason="not_found")
            return
        access, doc, branch = authz
        initial_branch = branch
        initial_role = access.role
        initial_mv = access.membership.membership_version

    await websocket.accept()

    client = ConnectedClient(
        websocket=websocket,
        connection_id=uuid.uuid4(),
        session_id=sess_row.id,
        user_id=user.id,
        display_name=user.display_name,
        case_id=access.case.id,
        document_id=doc.id,
        branch_id=initial_branch.id,
        role=initial_role,
        membership_version=initial_mv,
    )
    presence = await collaboration_hub.connect(client)
    try:
        # Send initial ready snapshot immediately so reconnecting clients can rebase at once.
        await websocket.send_json(
            _ready_payload(
                branch=initial_branch,
                role=initial_role,
                membership_version=initial_mv,
                presence=presence,
            )
        )

        while True:
            msg = await websocket.receive_json()
            if not isinstance(msg, dict):
                await websocket.send_json(
                    {"type": "error", "code": "bad_request", "message": "Expected JSON object."}
                )
                continue

            msg_type = msg.get("type")
            if msg_type == "ping":
                await websocket.send_json({"type": "pong"})
                continue

            if msg_type == "presence.cursor":
                raw_bid = msg.get("block_id")
                block_id = str(raw_bid) if raw_bid is not None else None
                await collaboration_hub.update_cursor(client, block_id)
                continue

            if msg_type == "hello":
                async with factory() as session:
                    reauth = await _authenticate_ws_session(session, raw_token)
                    if reauth is None:
                        await websocket.close(code=4401, reason="session_invalid")
                        return
                    reauthz = await _authorize_ws_branch(
                        session,
                        user=reauth[1],
                        case_id_str=case_id,
                        doc_id_str=document_id,
                        branch_id_str=branch_id,
                    )
                    if reauthz is None:
                        await websocket.send_json(
                            {"type": "access.revoked", "reason": "access_revoked"}
                        )
                        await websocket.close(code=4403, reason="access_revoked")
                        return
                    fresh_access, _doc, fresh_branch = reauthz
                client.role = fresh_access.role
                client.membership_version = fresh_access.membership.membership_version
                cur_presence = await collaboration_hub.room_presence(client.branch_id)
                await websocket.send_json(
                    _ready_payload(
                        branch=fresh_branch,
                        role=fresh_access.role,
                        membership_version=fresh_access.membership.membership_version,
                        presence=cur_presence,
                    )
                )
                continue

            if msg_type == "ops.submit":
                raw_op_id = msg.get("op_id")
                op_body = {
                    k: v
                    for k, v in msg.items()
                    if k in {"client_id", "op_id", "base_version", "changes"}
                }
                async with factory() as session:
                    # Re-check session validity on every op!
                    reauth = await _authenticate_ws_session(session, raw_token)
                    if reauth is None:
                        await websocket.send_json(
                            {
                                "type": "nack",
                                "op_id": str(raw_op_id) if raw_op_id else None,
                                "code": "session_invalid",
                                "message": "Session is no longer valid.",
                            }
                        )
                        await websocket.close(code=4401, reason="session_invalid")
                        return

                    # Re-check current case membership & role directly from PostgreSQL!
                    reauthz = await _authorize_ws_branch(
                        session,
                        user=reauth[1],
                        case_id_str=case_id,
                        doc_id_str=document_id,
                        branch_id_str=branch_id,
                    )
                    if reauthz is None:
                        await websocket.send_json(
                            {
                                "type": "nack",
                                "op_id": str(raw_op_id) if raw_op_id else None,
                                "code": "access_revoked",
                                "message": "Access to this case has been revoked.",
                            }
                        )
                        await websocket.send_json(
                            {"type": "access.revoked", "reason": "access_revoked"}
                        )
                        await websocket.close(code=4403, reason="access_revoked")
                        return

                    fresh_access, _doc, _branch = reauthz
                    session.expire(_branch)
                    client.role = fresh_access.role
                    client.membership_version = fresh_access.membership.membership_version

                    if "doc.edit" not in ROLE_PERMISSIONS.get(fresh_access.role, frozenset()):
                        await websocket.send_json(
                            {
                                "type": "nack",
                                "op_id": str(raw_op_id) if raw_op_id else None,
                                "code": "read_only",
                                "message": "Current role does not permit editing.",
                            }
                        )
                        continue

                    try:
                        payload = SubmitOpRequest.model_validate(op_body)
                    except ValidationError as exc:
                        await websocket.send_json(
                            {
                                "type": "nack",
                                "op_id": str(raw_op_id) if raw_op_id else None,
                                "code": "validation_error",
                                "message": "Invalid edit operation payload.",
                                "errors": exc.errors(include_url=False),
                            }
                        )
                        continue

                    try:
                        res = await submit_edit_op(
                            session,
                            access=fresh_access,
                            document_id=document_id,
                            branch_id=branch_id,
                            payload=payload,
                            raw_body_len=len(str(op_body).encode("utf-8")),
                            request_id=None,
                            ip=websocket.client.host if websocket.client else None,
                            exclude_ws_connection_id=client.connection_id,
                        )
                    except AppError as exc:
                        await websocket.send_json(
                            {
                                "type": "nack",
                                "op_id": str(payload.op_id),
                                "code": exc.code,
                                "message": exc.message,
                            }
                        )
                        continue

                # Ack ONLY after PostgreSQL commit inside submit_edit_op completed!
                await websocket.send_json(
                    {
                        "type": "ack",
                        "op_id": str(payload.op_id),
                        "status": res.status,
                        "duplicate": res.duplicate,
                        "applied_version": res.applied_version,
                        "working_version": res.working_version,
                        "applied_block_ids": [str(bid) for bid in res.applied_block_ids],
                        "conflicts": res.conflicts,
                    }
                )
                continue

            await websocket.send_json(
                {
                    "type": "error",
                    "code": "bad_request",
                    "message": f"Unknown message type: {msg_type}",
                }
            )
    except WebSocketDisconnect:
        pass
    finally:
        await collaboration_hub.disconnect(client)
