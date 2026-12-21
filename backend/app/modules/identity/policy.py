"""CasePolicy — single authorisation chokepoint matching VAIDH_API_CONTRACTS_FINAL.md."""

from __future__ import annotations

import uuid
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.modules.identity.models import Case, CaseMembership, User
from app.modules.platform.service import write_audit_event

# Exact permission matrix from VAIDH_API_CONTRACTS_FINAL.md section 2.
ROLE_PERMISSIONS: dict[str, frozenset[str]] = {
    "partner": frozenset(
        {
            "case.read",
            "case.upload",
            "doc.edit",
            "doc.comment",
            "review.request",
            "review.request_changes",
            "review.approve",
            "evidence.correct",
            "evidence.approve",
            "ai.use",
            "members.manage",
            "audit.read",
        }
    ),
    "editor": frozenset(
        {
            "case.read",
            "case.upload",
            "doc.edit",
            "doc.comment",
            "review.request",
            "review.request_changes",
            "evidence.correct",
            "ai.use",
        }
    ),
    "reviewer": frozenset(
        {
            "case.read",
            "doc.comment",
            "review.request_changes",
        }
    ),
}


def permissions_for_role(role: str) -> list[str]:
    """Return sorted permission codes granted to a case role."""
    return sorted(ROLE_PERMISSIONS.get(role, frozenset()))


@dataclass(frozen=True, slots=True)
class CaseAccess:
    """Freshly verified case access context read directly from PostgreSQL."""

    user: User
    case: Case
    membership: CaseMembership

    @property
    def role(self) -> str:
        return self.membership.role

    @property
    def permissions(self) -> list[str]:
        return permissions_for_role(self.membership.role)

    def has(self, permission: str) -> bool:
        return permission in ROLE_PERMISSIONS.get(self.membership.role, frozenset())


class CasePolicy:
    """Two-level authorisation guard: same firm + active case membership + permission.

    Never caches decisions; always queries PostgreSQL.
    Non-members, missing cases, other firms, and malformed IDs return the exact same 404.
    Active members lacking the required permission receive 403 naming the code.
    """

    @staticmethod
    def parse_uuid_or_404(raw_id: str) -> uuid.UUID:
        try:
            return uuid.UUID(raw_id)
        except (ValueError, TypeError) as exc:
            raise AppError(
                status_code=404,
                code="not_found",
                message="Resource not found.",
            ) from exc

    @staticmethod
    async def require_firm_partner(
        session: AsyncSession,
        *,
        user: User,
        request_id: str | None = None,
        ip: str | None = None,
    ) -> None:
        """Require firm-level partner role (used only for POST /cases)."""
        if user.firm_role != "partner":
            await write_audit_event(
                session,
                action="case.create",
                outcome="denied",
                entity_type="case",
                actor_user_id=user.id,
                firm_id=user.firm_id,
                request_id=request_id,
                details={"reason": "firm_partner_required"},
                ip=ip,
            )
            await session.commit()
            raise AppError(
                status_code=403,
                code="permission_denied",
                message="Permission denied.",
                details={"required_permission": "firm.partner"},
            )

    @staticmethod
    async def require(
        session: AsyncSession,
        *,
        user: User,
        case_id: str | uuid.UUID,
        permission: str,
        request_id: str | None = None,
        ip: str | None = None,
        audit_action: str = "case.access",
    ) -> CaseAccess:
        """Enforce firm isolation, active case membership, and required permission."""
        parsed_case_id = (
            case_id if isinstance(case_id, uuid.UUID) else CasePolicy.parse_uuid_or_404(case_id)
        )

        # Two-level DB lookup every request: case must belong to user's firm AND
        # user must hold an active case_memberships row on that case.
        row = (
            await session.execute(
                select(Case, CaseMembership)
                .join(
                    CaseMembership,
                    (CaseMembership.case_id == Case.id)
                    & (CaseMembership.firm_id == Case.firm_id)
                    & (CaseMembership.user_id == user.id)
                    & (CaseMembership.status == "active"),
                )
                .where(
                    Case.id == parsed_case_id,
                    Case.firm_id == user.firm_id,
                )
            )
        ).first()

        if row is None:
            # Uniform 404 (no resource metadata leaked). Audit with ID + reason code only.
            await write_audit_event(
                session,
                action=audit_action,
                outcome="denied",
                entity_type="case",
                actor_user_id=user.id,
                firm_id=user.firm_id,
                case_id=None,  # Never attach another firm's/unknown case_id FK that may not exist.
                entity_id=parsed_case_id,
                request_id=request_id,
                details={"reason": "no_membership", "requested_case_id": str(parsed_case_id)},
                ip=ip,
            )
            await session.commit()
            raise AppError(
                status_code=404,
                code="not_found",
                message="Resource not found.",
            )

        case, membership = row
        access = CaseAccess(user=user, case=case, membership=membership)
        if not access.has(permission):
            await write_audit_event(
                session,
                action=audit_action,
                outcome="denied",
                entity_type="case",
                actor_user_id=user.id,
                firm_id=user.firm_id,
                case_id=case.id,
                entity_id=case.id,
                request_id=request_id,
                details={"reason": "permission_denied", "required_permission": permission},
                ip=ip,
            )
            await session.commit()
            raise AppError(
                status_code=403,
                code="permission_denied",
                message="You do not have permission to perform this action.",
                details={"required_permission": permission},
            )

        return access
