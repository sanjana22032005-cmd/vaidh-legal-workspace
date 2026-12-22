"""Integration tests verifying all 18 core tables, extensions, constraints, and triggers."""

from __future__ import annotations

import hashlib
import json
import os

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.crypto import encrypt_source_bytes
from app.core.ids import uuid7
from scripts.seed import CASE_UUIDS, FIRM_UUIDS, USER_UUIDS

EXPECTED_CORE_TABLES = {
    "firms",
    "users",
    "sessions",
    "cases",
    "invitations",
    "case_memberships",
    "source_files",
    "documents",
    "revisions",
    "branches",
    "edit_ops",
    "evidence_entries",
    "comments",
    "review_requests",
    "merge_previews",
    "approvals",
    "idempotency_keys",
    "audit_log",
}


async def test_exact_18_core_tables_and_extensions_exist(db_session: AsyncSession) -> None:
    result = await db_session.execute(
        text(
            "SELECT tablename FROM pg_tables "
            "WHERE schemaname = 'public' AND tablename <> 'alembic_version'"
        )
    )
    tables = {row[0] for row in result.fetchall()}
    expected_ai_tables = {"ai_requests", "ai_replies", "case_context_items"}
    expected_platform_extensions = {"notifications"}
    assert tables == EXPECTED_CORE_TABLES | expected_ai_tables | expected_platform_extensions
    assert len(tables) == 22

    ext_result = await db_session.execute(
        text("SELECT extname FROM pg_extension WHERE extname IN ('citext','pgcrypto','btree_gin')")
    )
    assert {row[0] for row in ext_result.fetchall()} == {"citext", "pgcrypto", "btree_gin"}


async def test_restricted_case_cannot_enable_ai(db_session: AsyncSession) -> None:
    with pytest.raises(IntegrityError):
        await db_session.execute(
            text(
                "INSERT INTO cases ("
                "  id, firm_id, client_name, external_ref, name, restricted, ai_enabled, created_by"
                ") VALUES ("
                "  :id, :firm_id, 'Test Client', 'TEST-AI-CHK', 'Bad case', true, true, :created_by"
                ")"
            ),
            {
                "id": uuid7(),
                "firm_id": FIRM_UUIDS["FIRM-A"],
                "created_by": USER_UUIDS["A-PARTNER"],
            },
        )


async def test_cross_firm_case_membership_blocked_by_composite_fk(db_session: AsyncSession) -> None:
    # Leena (FIRM-B) cannot hold membership in CASE-ACQ (FIRM-A).
    with pytest.raises(IntegrityError):
        await db_session.execute(
            text(
                "INSERT INTO case_memberships (id, case_id, firm_id, user_id, role, granted_by) "
                "VALUES (:id, :case_id, :firm_id, :user_id, 'reviewer', :granted_by)"
            ),
            {
                "id": uuid7(),
                "case_id": CASE_UUIDS["A-ACQ-001"],
                "firm_id": FIRM_UUIDS["FIRM-A"],
                "user_id": USER_UUIDS["B-MEMBER"],
                "granted_by": USER_UUIDS["A-PARTNER"],
            },
        )


async def test_guest_cannot_be_editor_and_non_partner_cannot_be_case_partner(
    db_session: AsyncSession,
) -> None:
    # Kabir is guest -> cannot be editor on CASE-RES
    with pytest.raises(DBAPIError, match="guest"):
        await db_session.execute(
            text(
                "INSERT INTO case_memberships (id, case_id, firm_id, user_id, role, granted_by) "
                "VALUES (:id, :case_id, :firm_id, :user_id, 'editor', :granted_by)"
            ),
            {
                "id": uuid7(),
                "case_id": CASE_UUIDS["A-RESTRICTED-002"],
                "firm_id": FIRM_UUIDS["FIRM-A"],
                "user_id": USER_UUIDS["A-REVIEWER"],
                "granted_by": USER_UUIDS["A-PARTNER"],
            },
        )
    await db_session.rollback()

    # Nisha is member (not firm partner) -> cannot be case partner on CASE-RES
    with pytest.raises(DBAPIError, match="firm_role=partner"):
        await db_session.execute(
            text(
                "INSERT INTO case_memberships (id, case_id, firm_id, user_id, role, granted_by) "
                "VALUES (:id, :case_id, :firm_id, :user_id, 'partner', :granted_by)"
            ),
            {
                "id": uuid7(),
                "case_id": CASE_UUIDS["A-RESTRICTED-002"],
                "firm_id": FIRM_UUIDS["FIRM-A"],
                "user_id": USER_UUIDS["A-EDITOR-2"],
                "granted_by": USER_UUIDS["A-PARTNER"],
            },
        )


async def test_last_active_partner_cannot_be_revoked(db_session: AsyncSession) -> None:
    with pytest.raises(DBAPIError, match="last active partner"):
        await db_session.execute(
            text(
                "UPDATE case_memberships "
                "SET status = 'revoked', revoked_at = now(), revoked_by = :by "
                "WHERE case_id = :case_id AND user_id = :user_id"
            ),
            {
                "by": USER_UUIDS["A-PARTNER"],
                "case_id": CASE_UUIDS["A-ACQ-001"],
                "user_id": USER_UUIDS["A-PARTNER"],
            },
        )


async def test_audit_log_is_immutable(db_session: AsyncSession) -> None:
    aid = uuid7()
    await db_session.execute(
        text(
            "INSERT INTO audit_log (id, actor_kind, action, outcome, entity_type, details) "
            "VALUES (:id, 'system', 'test.event', 'success', 'system', '{}'::jsonb)"
        ),
        {"id": aid},
    )
    await db_session.flush()

    with pytest.raises(DBAPIError, match="immutable"):
        await db_session.execute(
            text("UPDATE audit_log SET action = 'tampered' WHERE id = :id"),
            {"id": aid},
        )
    await db_session.rollback()


async def test_source_file_self_fk_immutability_and_evidence_locator_trigger(
    db_session: AsyncSession,
) -> None:
    sf_id = uuid7()
    case_id = CASE_UUIDS["A-ACQ-001"]
    payload = encrypt_source_bytes(
        b"%PDF-1.4 sample test",
        file_id=sf_id,
        case_id=case_id,
        master_key=os.urandom(32),
        kek_id="test-kek",
    )
    block_text = "This agreement takes effect on 15 June 2027."
    blocks = [{"ordinal": 0, "page": 1, "heading_path": "1. Effective date", "text": block_text}]

    await db_session.execute(
        text(
            "INSERT INTO source_files ("
            "  id, case_id, source_group_id, source_key, revision_no, display_name, folder_path, "
            "  original_filename, media_type, size_bytes, sha256, ciphertext, nonce, wrapped_dek, "
            "  kek_id, blocks, search_text, parser_version, uploaded_by"
            ") VALUES ("
            "  :id, :case_id, :id, :source_key, 1, :display_name, 'Test', "
            "  'test.pdf', 'application/pdf', :size_bytes, :sha256, :ciphertext, :nonce,"
            "  :wrapped_dek, "
            "  :kek_id, CAST(:blocks AS jsonb), :search_text, 'test-1.0', :uploaded_by"
            ")"
        ),
        {
            "id": sf_id,
            "case_id": case_id,
            "source_key": f"TEST-{sf_id.hex[:8]}",
            "display_name": f"Test Source {sf_id.hex[:8]}",
            "size_bytes": payload.size_bytes,
            "sha256": payload.sha256,
            "ciphertext": payload.ciphertext,
            "nonce": payload.nonce,
            "wrapped_dek": payload.wrapped_dek,
            "kek_id": payload.kek_id,
            "blocks": json.dumps(blocks),
            "search_text": block_text,
            "uploaded_by": USER_UUIDS["A-PARTNER"],
        },
    )
    await db_session.flush()

    # Valid evidence quote passes T7 locator trigger
    quote = "15 June 2027"
    start = block_text.index(quote)
    end = start + len(quote)
    await db_session.execute(
        text(
            "INSERT INTO evidence_entries ("
            "  id, case_id, field_key, kind, value_state, value_date, display_text, qualifier, "
            "  source_file_id, block_ordinal, quote, quote_start, quote_end, method, "
            "  extractor_version, created_by"
            ") VALUES ("
            "  :id, :case_id, 'effective_date', 'extracted', 'value', DATE '2027-06-15', "
            "  '15 June 2027', 'stated', "
            "  :sf_id, 0, :quote, :start, :end, 'rule', 'v1', :by"
            ")"
        ),
        {
            "id": uuid7(),
            "case_id": case_id,
            "sf_id": sf_id,
            "quote": quote,
            "start": start,
            "end": end,
            "by": USER_UUIDS["A-PARTNER"],
        },
    )
    await db_session.flush()

    # Wrong quote offset must fail T7 locator trigger
    with pytest.raises(DBAPIError, match="Evidence quote does not match"):
        async with db_session.begin_nested():
            await db_session.execute(
                text(
                    "INSERT INTO evidence_entries ("
                    "  id, case_id, field_key, kind, value_state, value_date, display_text, "
                    "  qualifier, source_file_id, block_ordinal, quote, quote_start, quote_end, "
                    "  method, extractor_version, created_by"
                    ") VALUES ("
                    "  :id, :case_id, 'effective_date', 'extracted', 'value', DATE '2027-06-15', "
                    "  '15 June 2027', 'stated', "
                    "  :sf_id, 0, 'WRONG QUOTE!', 0, 12, 'rule', 'v1', :by"
                    ")"
                ),
                {"id": uuid7(), "case_id": case_id, "sf_id": sf_id, "by": USER_UUIDS["A-PARTNER"]},
            )

    # source_files row must reject UPDATE (T1 immutability)
    with pytest.raises(DBAPIError, match="immutable"):
        async with db_session.begin_nested():
            await db_session.execute(
                text("UPDATE source_files SET search_text = 'modified' WHERE id = :id"),
                {"id": sf_id},
            )


async def test_unknown_evidence_cannot_store_numeric_zero(db_session: AsyncSession) -> None:
    with pytest.raises(IntegrityError):
        await db_session.execute(
            text(
                "INSERT INTO evidence_entries ("
                "  id, case_id, field_key, kind, value_state, value_days, unknown_reason, "
                "  display_text, method, note, created_by"
                ") VALUES ("
                "  :id, :case_id, 'notice_period', 'correction', 'unknown', 0, 'clause_absent', "
                "  'Unknown', 'manual', 'No notice period', :by"
                ")"
            ),
            {"id": uuid7(), "case_id": CASE_UUIDS["A-ACQ-001"], "by": USER_UUIDS["A-EDITOR-1"]},
        )


async def test_revisions_immutability_and_writer_guard(db_session: AsyncSession) -> None:
    doc_id = uuid7()
    rev_id = uuid7()
    case_id = CASE_UUIDS["A-ACQ-001"]
    content_hash = hashlib.sha256(b"[]").hexdigest()

    await db_session.execute(
        text(
            "INSERT INTO documents (id, case_id, folder_path, title, created_by) "
            "VALUES (:id, :case_id, 'Drafts', :title, :by)"
        ),
        {
            "id": doc_id,
            "case_id": case_id,
            "title": f"Test Doc {doc_id.hex[:8]}",
            "by": USER_UUIDS["A-PARTNER"],
        },
    )

    # Reviewer (Kabir) cannot write revisions (T8)
    with pytest.raises(DBAPIError, match="Role reviewer cannot write"):
        async with db_session.begin_nested():
            await db_session.execute(
                text(
                    "INSERT INTO revisions ("
                    "  id, case_id, document_id, revision_no, kind, content, content_hash, "
                    "  block_ids, plain_text, author_id, branch_name"
                    ") VALUES ("
                    "  :id, :case_id, :doc_id, 1, 'import', '[]'::jsonb, :hash, "
                    "  '{}'::uuid[], '', :author, 'main'"
                    ")"
                ),
                {
                    "id": rev_id,
                    "case_id": case_id,
                    "doc_id": doc_id,
                    "hash": content_hash,
                    "author": USER_UUIDS["A-REVIEWER"],
                },
            )

    # Partner (Maya) can insert import revision
    await db_session.execute(
        text(
            "INSERT INTO revisions ("
            "  id, case_id, document_id, revision_no, kind, content, content_hash, "
            "  block_ids, plain_text, author_id, branch_name"
            ") VALUES ("
            "  :id, :case_id, :doc_id, 1, 'import', '[]'::jsonb, :hash, "
            "  '{}'::uuid[], 'initial text', :author, 'main'"
            ")"
        ),
        {
            "id": rev_id,
            "case_id": case_id,
            "doc_id": doc_id,
            "hash": content_hash,
            "author": USER_UUIDS["A-PARTNER"],
        },
    )
    await db_session.flush()

    # Revisions are immutable (T1)
    with pytest.raises(DBAPIError, match="immutable"):
        async with db_session.begin_nested():
            await db_session.execute(
                text("UPDATE revisions SET plain_text = 'tampered' WHERE id = :id"),
                {"id": rev_id},
            )
