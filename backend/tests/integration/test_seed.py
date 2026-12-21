"""Integration tests verifying seeded firms, users, cases, invitations, and memberships."""

from __future__ import annotations

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.core.security import verify_password
from app.modules.identity.models import Case, CaseMembership, Firm, Invitation, User
from scripts.reset import reset_database
from scripts.seed import CASE_UUIDS, INV_KABIR_UUID, USER_UUIDS, seed_database


async def test_seed_matches_sample_data_and_is_idempotent(db_session: AsyncSession) -> None:
    # Start from a clean reset so this test passes regardless of suite execution order.
    await reset_database(db_session)

    # Re-running seed must insert zero duplicates.
    counts = await seed_database(db_session)
    assert all(count == 0 for count in counts.values())

    assert await db_session.scalar(select(func.count(Firm.id))) == 2
    assert await db_session.scalar(select(func.count(User.id))) == 5
    assert await db_session.scalar(select(func.count(Case.id))) == 3
    assert await db_session.scalar(select(func.count(CaseMembership.id))) == 7
    assert await db_session.scalar(select(func.count(Invitation.id))) == 1

    # Verify restricted case invariant
    restricted_case = await db_session.get(Case, CASE_UUIDS["A-RESTRICTED-002"])
    assert restricted_case is not None
    assert restricted_case.restricted is True
    assert restricted_case.ai_enabled is False

    # Verify Nisha has NO access to restricted case and Leena has NO access to Firm A cases
    nisha_res = await db_session.scalar(
        select(CaseMembership).where(
            CaseMembership.user_id == USER_UUIDS["A-EDITOR-2"],
            CaseMembership.case_id == CASE_UUIDS["A-RESTRICTED-002"],
        )
    )
    assert nisha_res is None

    leena_acq = await db_session.scalar(
        select(CaseMembership).where(
            CaseMembership.user_id == USER_UUIDS["B-MEMBER"],
            CaseMembership.case_id == CASE_UUIDS["A-ACQ-001"],
        )
    )
    assert leena_acq is None

    # Verify Kabir's membership links to his accepted invitation
    kabir_mem = await db_session.scalar(
        select(CaseMembership).where(
            CaseMembership.user_id == USER_UUIDS["A-REVIEWER"],
            CaseMembership.case_id == CASE_UUIDS["A-ACQ-001"],
        )
    )
    assert kabir_mem is not None
    assert kabir_mem.role == "reviewer"
    assert kabir_mem.granted_via_invitation_id == INV_KABIR_UUID

    # Verify Argon2id password hash validates against local seed password
    maya = await db_session.get(User, USER_UUIDS["A-PARTNER"])
    assert maya is not None
    assert maya.password_hash.startswith("$argon2id$")
    assert verify_password(maya.password_hash, get_settings().seed_default_password) is True
