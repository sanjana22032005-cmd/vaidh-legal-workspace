"""Idempotent Day 1 seed script loading firms, users, cases, invitations, and memberships.

Reads directly from ``sample_data/seed_data.json`` (configured via ``SAMPLE_DATA_DIR``)
and maps its string labels to the foundational UUIDv7 identifiers from
``VAIDH_DATABASE_SCHEMA_FINAL.md`` section 6.1.
"""

from __future__ import annotations

import asyncio
import json
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.core.db import dispose_engine, get_session_factory
from app.core.security import generate_opaque_token, hash_password, hash_token
from app.modules.identity.models import Case, CaseMembership, Firm, Invitation, User
from app.modules.platform.models import AuditLog

FIRM_UUIDS: dict[str, uuid.UUID] = {
    "FIRM-A": uuid.UUID("019b3c00-0000-7000-8000-000000000001"),
    "FIRM-B": uuid.UUID("019b3c00-0000-7000-8000-000000000002"),
}
FIRM_SLUGS: dict[str, str] = {
    "FIRM-A": "mehta-rao",
    "FIRM-B": "iyer-menon",
}
USER_UUIDS: dict[str, uuid.UUID] = {
    "A-PARTNER": uuid.UUID("019b3c00-0000-7000-8000-000000000011"),
    "A-EDITOR-1": uuid.UUID("019b3c00-0000-7000-8000-000000000012"),
    "A-EDITOR-2": uuid.UUID("019b3c00-0000-7000-8000-000000000013"),
    "A-REVIEWER": uuid.UUID("019b3c00-0000-7000-8000-000000000014"),
    "B-MEMBER": uuid.UUID("019b3c00-0000-7000-8000-000000000015"),
}
CASE_UUIDS: dict[str, uuid.UUID] = {
    "A-ACQ-001": uuid.UUID("019b3c00-0000-7000-8000-000000000031"),
    "A-RESTRICTED-002": uuid.UUID("019b3c00-0000-7000-8000-000000000032"),
    "B-MATTER-001": uuid.UUID("019b3c00-0000-7000-8000-000000000033"),
}
MEMBERSHIP_UUIDS: dict[tuple[str, str], uuid.UUID] = {
    ("A-ACQ-001", "A-PARTNER"): uuid.UUID("019b3c00-0000-7000-8000-000000000041"),
    ("A-RESTRICTED-002", "A-PARTNER"): uuid.UUID("019b3c00-0000-7000-8000-000000000042"),
    ("A-ACQ-001", "A-EDITOR-1"): uuid.UUID("019b3c00-0000-7000-8000-000000000043"),
    ("A-RESTRICTED-002", "A-EDITOR-1"): uuid.UUID("019b3c00-0000-7000-8000-000000000044"),
    ("A-ACQ-001", "A-EDITOR-2"): uuid.UUID("019b3c00-0000-7000-8000-000000000045"),
    ("A-ACQ-001", "A-REVIEWER"): uuid.UUID("019b3c00-0000-7000-8000-000000000046"),
    ("B-MATTER-001", "B-MEMBER"): uuid.UUID("019b3c00-0000-7000-8000-000000000047"),
}
INV_KABIR_UUID = uuid.UUID("019b3c00-0000-7000-8000-000000000051")

FIRM_ROLE_MAP = {
    "partner": "partner",
    "editor": "member",
    "invited_reviewer": "guest",
}
CASE_ROLE_MAP = {
    "partner": "partner",
    "editor": "editor",
    "invited_reviewer": "reviewer",
    "reviewer": "reviewer",
}


def load_seed_json(sample_data_dir: Path) -> dict[str, Any]:
    seed_path = sample_data_dir / "seed_data.json"
    if not seed_path.exists():
        raise FileNotFoundError(f"seed_data.json not found at {seed_path}")
    return json.loads(seed_path.read_text(encoding="utf-8"))


async def seed_database(
    session: AsyncSession, *, sample_data_dir: Path | None = None
) -> dict[str, int]:
    """Insert Day 1 identity, case, invitation, and membership seed records idempotently."""
    settings = get_settings()
    data_dir = sample_data_dir or settings.resolved_sample_data_dir
    raw = load_seed_json(data_dir)
    clients_by_id = {c["id"]: c["name"] for c in raw["clients"]}
    password_hash = hash_password(settings.seed_default_password)
    now = datetime.now(UTC)

    counts = {"firms": 0, "users": 0, "cases": 0, "invitations": 0, "case_memberships": 0}

    # 1. Firms
    for firm_row in raw["firms"]:
        label = firm_row["id"]
        firm_id = FIRM_UUIDS[label]
        slug = FIRM_SLUGS[label]
        stmt = (
            pg_insert(Firm)
            .values(id=firm_id, name=firm_row["name"], slug=slug)
            .on_conflict_do_nothing(index_elements=[Firm.id])
        )
        result = await session.execute(stmt)
        counts["firms"] += result.rowcount or 0

    # 2. Users
    for user_row in raw["users"]:
        label = user_row["id"]
        user_id = USER_UUIDS[label]
        firm_id = FIRM_UUIDS[user_row["firm_id"]]
        firm_role = FIRM_ROLE_MAP[user_row["role"]]
        stmt = (
            pg_insert(User)
            .values(
                id=user_id,
                firm_id=firm_id,
                firm_role=firm_role,
                email=user_row["email"],
                display_name=user_row["name"],
                password_hash=password_hash,
                status="active",
                password_changed_at=now,
            )
            .on_conflict_do_nothing(index_elements=[User.id])
        )
        result = await session.execute(stmt)
        counts["users"] += result.rowcount or 0

    # Pick each firm's partner as default creator/granter
    firm_partner_id: dict[str, uuid.UUID] = {}
    for user_row in raw["users"]:
        if user_row["role"] == "partner" and user_row["firm_id"] not in firm_partner_id:
            firm_partner_id[user_row["firm_id"]] = USER_UUIDS[user_row["id"]]

    # 3. Cases
    for matter_row in raw["matters"]:
        ext_ref = matter_row["id"]
        case_id = CASE_UUIDS[ext_ref]
        firm_label = matter_row["firm_id"]
        restricted = ext_ref == "A-RESTRICTED-002"
        ai_enabled = not restricted
        stmt = (
            pg_insert(Case)
            .values(
                id=case_id,
                firm_id=FIRM_UUIDS[firm_label],
                client_name=clients_by_id[matter_row["client_id"]],
                external_ref=ext_ref,
                name=matter_row["name"],
                restricted=restricted,
                ai_enabled=ai_enabled,
                status="open",
                created_by=firm_partner_id[firm_label],
            )
            .on_conflict_do_nothing(index_elements=[Case.id])
        )
        result = await session.execute(stmt)
        counts["cases"] += result.rowcount or 0

    # 4. Accepted starting invitation for Kabir Das (A-REVIEWER -> A-ACQ-001)
    kabir_created_at = datetime(2027, 6, 18, 6, 0, tzinfo=UTC)
    kabir_accepted_at = datetime(2027, 6, 19, 6, 0, tzinfo=UTC)
    kabir_expires_at = datetime(2027, 6, 20, 6, 0, tzinfo=UTC)
    existing_inv = await session.scalar(
        select(Invitation.id).where(Invitation.id == INV_KABIR_UUID)
    )
    if existing_inv is None:
        session.add(
            Invitation(
                id=INV_KABIR_UUID,
                case_id=CASE_UUIDS["A-ACQ-001"],
                firm_id=FIRM_UUIDS["FIRM-A"],
                invited_email="kabir@reviewer.example",
                case_role="reviewer",
                token_hash=hash_token(generate_opaque_token(32)),
                created_by=USER_UUIDS["A-PARTNER"],
                created_at=kabir_created_at,
                expires_at=kabir_expires_at,
                accepted_at=kabir_accepted_at,
                accepted_by=USER_UUIDS["A-REVIEWER"],
            )
        )
        await session.flush()
        counts["invitations"] += 1

    # 5. Case memberships (exact mapping from seed_data.json)
    for m_row in raw["matter_memberships"]:
        matter_label = m_row["matter_id"]
        user_label = m_row["user_id"]
        membership_id = MEMBERSHIP_UUIDS[(matter_label, user_label)]
        user_firm_label = next(u["firm_id"] for u in raw["users"] if u["id"] == user_label)
        is_kabir_acq = (matter_label, user_label) == ("A-ACQ-001", "A-REVIEWER")
        via_inv = INV_KABIR_UUID if is_kabir_acq else None
        stmt = (
            pg_insert(CaseMembership)
            .values(
                id=membership_id,
                case_id=CASE_UUIDS[matter_label],
                firm_id=FIRM_UUIDS[user_firm_label],
                user_id=USER_UUIDS[user_label],
                role=CASE_ROLE_MAP[m_row["role"]],
                status="active",
                membership_version=1,
                granted_by=firm_partner_id[user_firm_label],
                granted_via_invitation_id=via_inv,
            )
            .on_conflict_do_nothing(index_elements=[CaseMembership.id])
        )
        result = await session.execute(stmt)
        counts["case_memberships"] += result.rowcount or 0

    # 6. Audit record for seed execution (counts only; no secrets or text)
    if any(v > 0 for v in counts.values()):
        session.add(
            AuditLog(
                actor_kind="system",
                actor_user_id=None,
                action="seed.completed",
                outcome="success",
                entity_type="system",
                details={"scope": "day1_core", "inserted": counts},
            )
        )

    await session.commit()
    return counts


async def _main() -> None:
    try:
        factory = get_session_factory()
        async with factory() as session:
            counts = await seed_database(session)
        print(f"Seed complete (newly inserted rows): {counts}")
    finally:
        await dispose_engine()


if __name__ == "__main__":
    asyncio.run(_main())
