"""In-process native FastAPI WebSocket collaboration hub (ephemeral presence, no Yjs)."""

from __future__ import annotations

import asyncio
import uuid
from dataclasses import dataclass
from typing import Any

from fastapi import WebSocket


@dataclass
class ConnectedClient:
    """Single active WebSocket connection tracked in memory (never persisted)."""

    websocket: WebSocket
    connection_id: uuid.UUID
    session_id: uuid.UUID
    user_id: uuid.UUID
    display_name: str
    case_id: uuid.UUID
    document_id: uuid.UUID
    branch_id: uuid.UUID
    role: str
    membership_version: int
    active_block_id: str | None = None

    def presence_payload(self) -> dict[str, Any]:
        return {
            "user_id": str(self.user_id),
            "display_name": self.display_name,
            "role": self.role,
            "active_block_id": self.active_block_id,
        }


class CollaborationHub:
    """Manages branch WebSocket rooms, broadcasts committed edits, and handles revocations."""

    def __init__(self) -> None:
        self._lock = asyncio.Lock()
        self._rooms: dict[uuid.UUID, dict[uuid.UUID, ConnectedClient]] = {}

    async def connect(self, client: ConnectedClient) -> list[dict[str, Any]]:
        """Register an already-accepted client and return current room presence."""
        async with self._lock:
            room = self._rooms.setdefault(client.branch_id, {})
            room[client.connection_id] = client
            presence = [c.presence_payload() for c in room.values()]
        await self.broadcast(
            client.branch_id,
            {"type": "presence.updated", "users": presence},
            exclude_connection_id=client.connection_id,
        )
        return presence

    async def disconnect(self, client: ConnectedClient) -> None:
        """Remove a client from its branch room and notify remaining participants."""
        remaining_presence: list[dict[str, Any]] | None = None
        async with self._lock:
            room = self._rooms.get(client.branch_id)
            if room is not None and client.connection_id in room:
                del room[client.connection_id]
                if not room:
                    del self._rooms[client.branch_id]
                else:
                    remaining_presence = [c.presence_payload() for c in room.values()]
        if remaining_presence is not None:
            await self.broadcast(
                client.branch_id,
                {"type": "presence.updated", "users": remaining_presence},
            )

    async def room_presence(self, branch_id: uuid.UUID) -> list[dict[str, Any]]:
        async with self._lock:
            room = self._rooms.get(branch_id, {})
            return [c.presence_payload() for c in room.values()]

    async def update_cursor(
        self, client: ConnectedClient, active_block_id: str | None
    ) -> None:
        async with self._lock:
            room = self._rooms.get(client.branch_id)
            if room is None or client.connection_id not in room:
                return
            room[client.connection_id].active_block_id = active_block_id
            presence = [c.presence_payload() for c in room.values()]
        await self.broadcast(
            client.branch_id,
            {"type": "presence.updated", "users": presence},
            exclude_connection_id=client.connection_id,
        )

    async def broadcast(
        self,
        branch_id: uuid.UUID,
        message: dict[str, Any],
        *,
        exclude_connection_id: uuid.UUID | None = None,
    ) -> None:
        """Send JSON event to sockets in a branch room; drop dead connections silently."""
        async with self._lock:
            targets = [
                c
                for c in self._rooms.get(branch_id, {}).values()
                if c.connection_id != exclude_connection_id
            ]
        dead: list[ConnectedClient] = []
        for target in targets:
            try:
                await target.websocket.send_json(message)
            except Exception:
                dead.append(target)
        for d in dead:
            await self.disconnect(d)

    async def notify_ops_applied(
        self,
        branch_id: uuid.UUID,
        *,
        author_id: uuid.UUID,
        author_display_name: str,
        op_id: uuid.UUID,
        working_version: int,
        applied_block_ids: list[uuid.UUID],
        changes: list[dict[str, Any]],
        exclude_connection_id: uuid.UUID | None = None,
    ) -> None:
        if not applied_block_ids:
            return
        await self.broadcast(
            branch_id,
            {
                "type": "ops.applied",
                "branch_id": str(branch_id),
                "op_id": str(op_id),
                "author": {
                    "id": str(author_id),
                    "display_name": author_display_name,
                },
                "working_version": working_version,
                "applied_block_ids": [str(bid) for bid in applied_block_ids],
                "changes": changes,
            },
            exclude_connection_id=exclude_connection_id,
        )

    async def notify_branch_head_moved(
        self,
        branch_id: uuid.UUID,
        *,
        head_revision_id: uuid.UUID,
        head_version: int,
        saved_version: int,
        working_version: int,
    ) -> None:
        await self.broadcast(
            branch_id,
            {
                "type": "branch.head_moved",
                "branch_id": str(branch_id),
                "head_revision_id": str(head_revision_id),
                "head_version": head_version,
                "saved_version": saved_version,
                "working_version": working_version,
            },
        )

    async def notify_working_copy_reset(
        self,
        branch_id: uuid.UUID,
        *,
        head_revision_id: uuid.UUID,
        head_version: int,
        working_version: int,
        saved_version: int,
        blocks: list[dict[str, Any]],
        reason: str,
    ) -> None:
        await self.broadcast(
            branch_id,
            {
                "type": "working_copy.reset",
                "branch_id": str(branch_id),
                "head_revision_id": str(head_revision_id),
                "head_version": head_version,
                "working_version": working_version,
                "saved_version": saved_version,
                "blocks": blocks,
                "reason": reason,
            },
        )

    async def notify_role_changed(
        self,
        case_id: uuid.UUID,
        user_id: uuid.UUID,
        *,
        new_role: str,
        membership_version: int,
    ) -> None:
        """Update cached role on active sockets and push role.changed immediately."""
        mode = "edit" if new_role in {"partner", "editor"} else "read"
        async with self._lock:
            targets = [
                c
                for room in self._rooms.values()
                for c in room.values()
                if c.case_id == case_id and c.user_id == user_id
            ]
            for c in targets:
                c.role = new_role
                c.membership_version = membership_version
        for target in targets:
            try:
                await target.websocket.send_json(
                    {
                        "type": "role.changed",
                        "case_id": str(case_id),
                        "role": new_role,
                        "mode": mode,
                        "membership_version": membership_version,
                    }
                )
            except Exception:
                await self.disconnect(target)

    async def revoke_user_case_access(
        self,
        case_id: uuid.UUID,
        user_id: uuid.UUID,
    ) -> None:
        """Send access.revoked and close all sockets for (case_id, user_id) with code 4403."""
        async with self._lock:
            targets = [
                c
                for room in self._rooms.values()
                for c in room.values()
                if c.case_id == case_id and c.user_id == user_id
            ]
        for target in targets:
            await self.disconnect(target)
            try:
                await target.websocket.send_json(
                    {
                        "type": "access.revoked",
                        "case_id": str(case_id),
                        "reason": "access_revoked",
                    }
                )
            except Exception:
                pass
            try:
                await target.websocket.close(code=4403, reason="access_revoked")
            except Exception:
                pass

    async def revoke_session(self, session_id: uuid.UUID) -> None:
        """Close all sockets bound to a revoked session with code 4401."""
        async with self._lock:
            targets = [
                c
                for room in self._rooms.values()
                for c in room.values()
                if c.session_id == session_id
            ]
        for target in targets:
            await self.disconnect(target)
            try:
                await target.websocket.send_json(
                    {
                        "type": "session.revoked",
                        "reason": "session_invalid",
                    }
                )
            except Exception:
                pass
            try:
                await target.websocket.close(code=4401, reason="session_invalid")
            except Exception:
                pass

    async def reset_all(self) -> None:
        """Clear in-memory rooms (for test isolation)."""
        async with self._lock:
            self._rooms.clear()


collaboration_hub = CollaborationHub()
