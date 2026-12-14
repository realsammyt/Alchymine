"""Focused tests for hardened admin invite code controls and #340 waitlist completion path.

Covers:
- Exact optional safe positive numeric ``?code_id=`` lookup on ``GET /admin/invite-codes``
- Combining ``code_id`` with ``active_only`` and deterministic ordering across pages
- Privacy: raw invite code values never appear in audit logs or error messages, and
  responses set ``Cache-Control: no-store``
- Auth guards for unauthenticated and non-admin callers
- Concurrent use/deletion and concurrent delete/update safety
- End-to-end verified waitlist removal -> code lookup by ID -> revoke/delete workflow
"""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, patch

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from alchymine.api.auth import create_access_token, get_current_admin
from alchymine.api.main import app
from alchymine.api.routers import admin as admin_module
from alchymine.api.routers import auth as auth_module
from alchymine.db.base import Base
from alchymine.db.models import AdminAuditLog, InviteCode, User, WaitlistEntry

# ─── Helpers ──────────────────────────────────────────────────────────────


def _run(coro):
    return asyncio.run(coro)


def _seed(session_factory, *rows) -> None:
    async def _add() -> None:
        async with session_factory() as session:
            session.add_all(rows)
            await session.commit()

    _run(_add())


def _make_admin(session_factory, admin_id: str = "admin-ic-1") -> User:
    async def _create() -> User:
        async with session_factory() as session:
            user = User(
                id=admin_id,
                email=f"{admin_id}@test.example",
                is_admin=True,
                is_active=True,
            )
            session.add(user)
            await session.commit()
            await session.refresh(user)
            return user

    return _run(_create())


def _audit_rows(session_factory) -> list[AdminAuditLog]:
    async def _fetch() -> list[AdminAuditLog]:
        async with session_factory() as session:
            result = await session.execute(select(AdminAuditLog).order_by(AdminAuditLog.id))
            return list(result.scalars().all())

    return _run(_fetch())


# ─── Fixtures ─────────────────────────────────────────────────────────────


@pytest.fixture()
def db_session_factory(api_sessions):
    return api_sessions


@pytest.fixture()
def admin_user(db_session_factory) -> User:
    return _make_admin(db_session_factory)


@pytest.fixture()
def admin_client(db_session_factory, admin_user):
    """TestClient with admin & auth DB overridden and admin auth satisfied."""

    async def _get_test_db():
        async with db_session_factory() as session:
            yield session

    app.dependency_overrides[admin_module.get_db] = _get_test_db
    app.dependency_overrides[auth_module.get_db] = _get_test_db
    app.dependency_overrides[get_current_admin] = lambda: admin_user

    yield TestClient(app)

    app.dependency_overrides.pop(admin_module.get_db, None)
    app.dependency_overrides.pop(auth_module.get_db, None)
    app.dependency_overrides.pop(get_current_admin, None)


# ─── Exact code_id lookup, active_only, and stable ordering ───────────────


class TestInviteCodeLookupAndOrder:
    """Tests for GET /api/v1/admin/invite-codes?code_id=... and stable ordering."""

    def test_exact_code_id_lookup_returns_only_matching_code(
        self, admin_client: TestClient, db_session_factory
    ) -> None:
        first = InviteCode(code="EXACT-CODE-ONE", created_by="admin-ic-1", max_uses=1)
        second = InviteCode(code="EXACT-CODE-TWO", created_by="admin-ic-1", max_uses=2)
        _seed(db_session_factory, first, second)

        resp = admin_client.get(f"/api/v1/admin/invite-codes?code_id={second.id}")
        assert resp.status_code == 200
        assert resp.headers.get("cache-control") == "no-store"
        data = resp.json()
        assert data["total"] == 1
        assert len(data["codes"]) == 1
        assert data["codes"][0]["id"] == second.id
        assert data["codes"][0]["code"] == "EXACT-CODE-TWO"

    def test_code_id_missing_returns_empty_paginated_result(
        self, admin_client: TestClient, db_session_factory
    ) -> None:
        _seed(
            db_session_factory,
            InviteCode(code="PRESENT-ONLY", created_by="admin-ic-1", max_uses=1),
        )

        resp = admin_client.get("/api/v1/admin/invite-codes?code_id=999999")
        assert resp.status_code == 200
        assert resp.headers.get("cache-control") == "no-store"
        assert resp.json() == {
            "codes": [],
            "total": 0,
            "page": 1,
            "per_page": 20,
        }

    def test_code_id_combines_with_active_only_filter(
        self, admin_client: TestClient, db_session_factory
    ) -> None:
        active_code = InviteCode(
            code="ACTIVE-COMBO", created_by="admin-ic-1", max_uses=1, is_active=True
        )
        revoked_code = InviteCode(
            code="REVOKED-COMBO", created_by="admin-ic-1", max_uses=1, is_active=False
        )
        _seed(db_session_factory, active_code, revoked_code)

        # Active code + active_only=true -> matched
        active_resp = admin_client.get(
            f"/api/v1/admin/invite-codes?code_id={active_code.id}&active_only=true"
        )
        assert active_resp.status_code == 200
        assert active_resp.json()["total"] == 1
        assert active_resp.json()["codes"][0]["id"] == active_code.id

        # Revoked code + active_only=true -> empty
        revoked_active_only = admin_client.get(
            f"/api/v1/admin/invite-codes?code_id={revoked_code.id}&active_only=true"
        )
        assert revoked_active_only.status_code == 200
        assert revoked_active_only.json()["total"] == 0
        assert revoked_active_only.json()["codes"] == []

        # Revoked code + active_only=false -> matched
        revoked_all = admin_client.get(
            f"/api/v1/admin/invite-codes?code_id={revoked_code.id}&active_only=false"
        )
        assert revoked_all.status_code == 200
        assert revoked_all.json()["total"] == 1
        assert revoked_all.json()["codes"][0]["id"] == revoked_code.id
        assert revoked_all.json()["codes"][0]["is_active"] is False

    @pytest.mark.parametrize(
        "bad_code_id",
        [
            "",
            "0",
            "-1",
            "+1",
            "01",
            "1.5",
            "1_000",
            "abc",
            "RAW-SECRET-INVITE-CANARY",
            "2147483648",
            "999999999999999999999999",
            "٢",
        ],
    )
    def test_invalid_code_id_rejected_with_422_without_echoing_input(
        self, admin_client: TestClient, bad_code_id: str
    ) -> None:
        resp = admin_client.get("/api/v1/admin/invite-codes", params={"code_id": bad_code_id})
        assert resp.status_code == 422
        assert resp.headers.get("cache-control") == "no-store"
        if bad_code_id:
            assert bad_code_id not in resp.text

    def test_stable_order_uses_id_desc_tiebreaker_across_pages(
        self, admin_client: TestClient, db_session_factory
    ) -> None:
        same_ts = datetime(2026, 12, 10, 12, 0, 0, tzinfo=UTC)
        older_ts = same_ts - timedelta(hours=1)
        newer_ts = same_ts + timedelta(hours=1)

        c_older = InviteCode(code="ORD-OLDER", created_by="admin-ic-1", created_at=older_ts)
        c_tie_1 = InviteCode(code="ORD-TIE-1", created_by="admin-ic-1", created_at=same_ts)
        c_tie_2 = InviteCode(code="ORD-TIE-2", created_by="admin-ic-1", created_at=same_ts)
        c_tie_3 = InviteCode(code="ORD-TIE-3", created_by="admin-ic-1", created_at=same_ts)
        c_newer = InviteCode(code="ORD-NEWER", created_by="admin-ic-1", created_at=newer_ts)
        _seed(db_session_factory, c_older, c_tie_1, c_tie_2, c_tie_3, c_newer)

        expected_ids = [c_newer.id, c_tie_3.id, c_tie_2.id, c_tie_1.id, c_older.id]

        page1 = admin_client.get("/api/v1/admin/invite-codes?page=1&per_page=2")
        page2 = admin_client.get("/api/v1/admin/invite-codes?page=2&per_page=2")
        page3 = admin_client.get("/api/v1/admin/invite-codes?page=3&per_page=2")
        assert page1.status_code == page2.status_code == page3.status_code == 200

        combined_ids = [row["id"] for resp in (page1, page2, page3) for row in resp.json()["codes"]]
        assert combined_ids == expected_ids


# ─── Privacy: no raw invite values in audit entries or error messages ─────


class TestInviteCodePrivacy:
    """Raw invite codes must never appear in audit trails or error responses."""

    def test_audit_entries_never_store_raw_invite_codes(
        self, admin_client: TestClient, db_session_factory
    ) -> None:
        canary_single = "CANARY-SINGLE-AUDIT-901"
        safety_events: list[dict] = []

        def _capture_safety(*_args, **kwargs) -> None:
            safety_events.append(kwargs)

        with patch.object(admin_module, "safety_log_event", side_effect=_capture_safety):
            create_resp = admin_client.post(
                "/api/v1/admin/invite-codes",
                json={"code": canary_single, "max_uses": 2, "note": "Audit check"},
            )
            assert create_resp.status_code == 201
            assert create_resp.headers.get("cache-control") == "no-store"
            created_id = create_resp.json()["id"]

            bulk_resp = admin_client.post(
                "/api/v1/admin/invite-codes/bulk",
                json={"count": 2, "max_uses": 1, "note": "Bulk check"},
            )
            assert bulk_resp.status_code == 201
            assert bulk_resp.headers.get("cache-control") == "no-store"
            bulk_canaries = [row["code"] for row in bulk_resp.json()]

            patch_resp = admin_client.patch(
                f"/api/v1/admin/invite-codes/{created_id}",
                json={
                    "is_active": False,
                    "max_uses": 3,
                    "note": "Updated note",
                    "expires_at": "2027-01-01T00:00:00+00:00",
                },
            )
            assert patch_resp.status_code == 200
            assert patch_resp.headers.get("cache-control") == "no-store"

            delete_resp = admin_client.delete(f"/api/v1/admin/invite-codes/{created_id}")
            assert delete_resp.status_code == 204
            assert delete_resp.headers.get("cache-control") == "no-store"

        all_canaries = [canary_single, *bulk_canaries]
        audits = _audit_rows(db_session_factory)
        assert [a.action for a in audits] == [
            "create_invite_code",
            "bulk_create_invite_codes",
            "update_invite_code",
            "delete_invite_code",
        ]

        serialized_db_audits = repr(
            [(a.action, a.target_type, a.target_id, a.detail) for a in audits]
        )
        serialized_safety_audits = repr(safety_events)
        for canary in all_canaries:
            assert canary not in serialized_db_audits
            assert canary not in serialized_safety_audits

    def test_error_messages_never_echo_raw_invite_codes(self, admin_client: TestClient) -> None:
        canary_dup = "CANARY-DUP-777"
        first = admin_client.post(
            "/api/v1/admin/invite-codes",
            json={"code": canary_dup, "max_uses": 1},
        )
        assert first.status_code == 201

        # Duplicate custom code -> 409 without echoing raw value
        dup = admin_client.post(
            "/api/v1/admin/invite-codes",
            json={"code": canary_dup, "max_uses": 1},
        )
        assert dup.status_code == 409
        assert dup.headers.get("cache-control") == "no-store"
        assert canary_dup not in dup.text

        # Oversized custom code -> 422 without echoing raw value
        long_canary = "CANARY-LONG-" + ("X" * 60)
        too_long = admin_client.post(
            "/api/v1/admin/invite-codes",
            json={"code": long_canary, "max_uses": 1},
        )
        assert too_long.status_code == 422
        assert too_long.headers.get("cache-control") == "no-store"
        assert long_canary not in too_long.text

        # Blank custom code -> 422
        blank = admin_client.post(
            "/api/v1/admin/invite-codes",
            json={"code": "   ", "max_uses": 1},
        )
        assert blank.status_code == 422
        assert blank.headers.get("cache-control") == "no-store"

        # Scrubbed Pydantic validation error when wrong type contains raw code
        canary_type = "CANARY-BAD-TYPE-111"
        bad_body = admin_client.post(
            "/api/v1/admin/invite-codes",
            json={"code": [canary_type], "max_uses": 1},
        )
        assert bad_body.status_code == 422
        assert bad_body.headers.get("cache-control") == "no-store"
        assert canary_type not in bad_body.text

        # Invalid expires_at must not echo raw code placed in that field
        canary_exp = "CANARY-EXPIRES-222"
        bad_exp = admin_client.post(
            "/api/v1/admin/invite-codes",
            json={"max_uses": 1, "expires_at": canary_exp},
        )
        assert bad_exp.status_code == 400
        assert bad_exp.headers.get("cache-control") == "no-store"
        assert canary_exp not in bad_exp.text

        # Path param misuse with raw invite code on PATCH & DELETE must not echo it
        canary_path = "CANARY-PATH-PARAM-333"
        bad_patch = admin_client.patch(
            f"/api/v1/admin/invite-codes/{canary_path}",
            json={"is_active": False},
        )
        assert bad_patch.status_code == 422
        assert bad_patch.headers.get("cache-control") == "no-store"
        assert canary_path not in bad_patch.text

        bad_delete = admin_client.delete(f"/api/v1/admin/invite-codes/{canary_path}")
        assert bad_delete.status_code == 422
        assert bad_delete.headers.get("cache-control") == "no-store"
        assert canary_path not in bad_delete.text


# ─── Auth guards ──────────────────────────────────────────────────────────


class TestInviteCodeAuthGuards:
    """Verify unauthenticated and non-admin callers are rejected."""

    def test_unauthenticated_and_non_admin_rejected(self, db_session_factory) -> None:
        regular_user = User(
            id="non-admin-ic-1",
            email="regular@test.example",
            is_admin=False,
            is_active=True,
        )
        _seed(db_session_factory, regular_user)

        async def _get_test_db():
            async with db_session_factory() as session:
                yield session

        app.dependency_overrides[admin_module.get_db] = _get_test_db
        try:
            client = TestClient(app)
            # Unauthenticated -> 401
            assert client.get("/api/v1/admin/invite-codes?code_id=1").status_code == 401
            assert (
                client.patch("/api/v1/admin/invite-codes/1", json={"is_active": False}).status_code
                == 401
            )
            assert client.delete("/api/v1/admin/invite-codes/1").status_code == 401

            # Non-admin JWT -> 403
            token = create_access_token({"sub": regular_user.id, "email": regular_user.email})
            headers = {"Authorization": f"Bearer {token}"}
            assert (
                client.get("/api/v1/admin/invite-codes?code_id=1", headers=headers).status_code
                == 403
            )
            assert (
                client.patch(
                    "/api/v1/admin/invite-codes/1",
                    json={"is_active": False},
                    headers=headers,
                ).status_code
                == 403
            )
            assert client.delete("/api/v1/admin/invite-codes/1", headers=headers).status_code == 403
        finally:
            app.dependency_overrides.pop(admin_module.get_db, None)


# ─── Concurrency protection & end-to-end waitlist completion path ─────────


class TestInviteCodeConcurrencyAndWorkflow:
    """Protect concurrent use/deletion/update and test verified waitlist removal flow."""

    def test_delete_refuses_code_that_was_already_used_and_writes_no_audit(
        self, admin_client: TestClient, db_session_factory
    ) -> None:
        used_code = InviteCode(
            code="USED-CODE-NO-DELETE",
            created_by="admin-ic-1",
            max_uses=1,
            uses_count=1,
            is_active=True,
        )
        _seed(db_session_factory, used_code)

        resp = admin_client.delete(f"/api/v1/admin/invite-codes/{used_code.id}")
        assert resp.status_code == 400
        assert resp.headers.get("cache-control") == "no-store"
        assert "used" in resp.json()["detail"].lower()
        assert used_code.code not in resp.text

        # Row still exists and no delete audit log was recorded
        check = admin_client.get(f"/api/v1/admin/invite-codes?code_id={used_code.id}")
        assert check.status_code == 200
        assert check.json()["total"] == 1
        assert [
            a for a in _audit_rows(db_session_factory) if a.action == "delete_invite_code"
        ] == []

    def test_concurrent_delete_and_redemption_never_deletes_used_code(self, tmp_path) -> None:
        """File-backed SQLite concurrency test with expire_on_commit=True.

        When a code is redeemed before ``delete_invite_code`` executes its
        conditional ``DELETE ... WHERE uses_count = 0``, the delete is refused
        with 400, the row remains intact, and no delete audit record is written.
        """
        db_file = tmp_path / "invite_race.db"
        engine = create_async_engine(
            f"sqlite+aiosqlite:///{db_file}",
            connect_args={"timeout": 15},
        )
        factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=True)

        async def _scenario() -> None:
            async with engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)

            admin = User(
                id="admin-race-1",
                email="admin-race@test.example",
                is_admin=True,
                is_active=True,
            )
            code = InviteCode(
                code="RACE-REDEEM-VS-DELETE",
                created_by=admin.id,
                max_uses=1,
                uses_count=0,
                is_active=True,
            )
            async with factory() as session:
                session.add_all([admin, code])
                await session.flush()
                code_id = code.id
                await session.commit()

            caller_admin = User(
                id="admin-race-1",
                email="admin-race@test.example",
                is_admin=True,
                is_active=True,
            )

            # Concurrent redemption commits uses_count = 1 in another session right
            # before delete_invite_code runs its atomic conditional DELETE.
            async with factory() as redeem_session:
                row = (
                    await redeem_session.execute(select(InviteCode).where(InviteCode.id == code_id))
                ).scalar_one()
                row.uses_count = 1
                await redeem_session.commit()

            async with factory() as delete_session:
                with pytest.raises(HTTPException) as exc_info:
                    await admin_module.delete_invite_code(
                        code_id=str(code_id),
                        db=delete_session,
                        admin=caller_admin,
                    )
                assert exc_info.value.status_code == 400
                assert "RACE-REDEEM-VS-DELETE" not in str(exc_info.value.detail)

            async with factory() as verify_session:
                remaining = (
                    await verify_session.execute(select(InviteCode).where(InviteCode.id == code_id))
                ).scalar_one_or_none()
                audits = (
                    (
                        await verify_session.execute(
                            select(AdminAuditLog).where(
                                AdminAuditLog.action == "delete_invite_code"
                            )
                        )
                    )
                    .scalars()
                    .all()
                )
                assert remaining is not None
                assert remaining.uses_count == 1
                assert audits == []

            await engine.dispose()

        _run(_scenario())

    def test_concurrent_double_delete_produces_one_success_one_404_and_one_audit(
        self, tmp_path
    ) -> None:
        """Two concurrent deletes against the same unused code write exactly one audit."""
        db_file = tmp_path / "invite_double_delete.db"
        engine = create_async_engine(
            f"sqlite+aiosqlite:///{db_file}",
            connect_args={"timeout": 15},
        )
        factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=True)

        async def _scenario() -> None:
            async with engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)

            admin = User(
                id="admin-dd-1",
                email="admin-dd@test.example",
                is_admin=True,
                is_active=True,
            )
            code = InviteCode(
                code="DOUBLE-DELETE-RACE",
                created_by=admin.id,
                max_uses=1,
                uses_count=0,
                is_active=True,
            )
            async with factory() as session:
                session.add_all([admin, code])
                await session.flush()
                code_id = code.id
                await session.commit()

            caller_admin = User(
                id="admin-dd-1",
                email="admin-dd@test.example",
                is_admin=True,
                is_active=True,
            )

            async def _attempt_delete() -> int:
                async with factory() as session:
                    try:
                        await admin_module.delete_invite_code(
                            code_id=str(code_id),
                            db=session,
                            admin=caller_admin,
                        )
                        return 204
                    except HTTPException as exc:
                        return exc.status_code

            statuses = await asyncio.gather(_attempt_delete(), _attempt_delete())
            assert sorted(statuses) == [204, 404]

            async with factory() as verify_session:
                audits = (
                    (
                        await verify_session.execute(
                            select(AdminAuditLog).where(
                                AdminAuditLog.action == "delete_invite_code"
                            )
                        )
                    )
                    .scalars()
                    .all()
                )
                assert len(audits) == 1
                assert audits[0].target_id == str(code_id)

            await engine.dispose()

        _run(_scenario())

    def test_concurrent_delete_during_patch_returns_404_without_audit_or_500(
        self, tmp_path
    ) -> None:
        """If a code is deleted after PATCH's snapshot read and before UPDATE, PATCH returns 404."""
        db_file = tmp_path / "invite_patch_delete_race.db"
        engine = create_async_engine(
            f"sqlite+aiosqlite:///{db_file}",
            connect_args={"timeout": 15},
        )
        factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=True)

        class _DeleteAfterFirstReadSession:
            """Deletes the invite row from another session right after PATCH's initial SELECT."""

            def __init__(self, inner: AsyncSession, code_id: int) -> None:
                self._inner = inner
                self._code_id = code_id
                self._selects = 0

            async def execute(self, *args, **kwargs):
                result = await self._inner.execute(*args, **kwargs)
                self._selects += 1
                if self._selects == 1:
                    async with factory() as other:
                        from sqlalchemy import delete as sa_delete

                        await other.execute(
                            sa_delete(InviteCode).where(InviteCode.id == self._code_id)
                        )
                        await other.commit()
                return result

            def __getattr__(self, name: str):
                return getattr(self._inner, name)

        async def _scenario() -> None:
            async with engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)

            admin = User(
                id="admin-pd-1",
                email="admin-pd@test.example",
                is_admin=True,
                is_active=True,
            )
            code = InviteCode(
                code="PATCH-VS-DELETE-RACE",
                created_by=admin.id,
                max_uses=1,
                uses_count=0,
                is_active=True,
            )
            async with factory() as session:
                session.add_all([admin, code])
                await session.flush()
                code_id = code.id
                await session.commit()

            caller_admin = User(
                id="admin-pd-1",
                email="admin-pd@test.example",
                is_admin=True,
                is_active=True,
            )

            async with factory() as patch_session:
                wrapped = _DeleteAfterFirstReadSession(patch_session, code_id)
                with pytest.raises(HTTPException) as exc_info:
                    await admin_module.update_invite_code(
                        code_id=str(code_id),
                        body=admin_module.UpdateInviteCodeRequest(is_active=False),
                        db=wrapped,  # type: ignore[arg-type]
                        admin=caller_admin,
                    )
                assert exc_info.value.status_code == 404

            async with factory() as verify_session:
                audits = (
                    (
                        await verify_session.execute(
                            select(AdminAuditLog).where(
                                AdminAuditLog.action == "update_invite_code"
                            )
                        )
                    )
                    .scalars()
                    .all()
                )
                assert audits == []

            await engine.dispose()

        _run(_scenario())

    def test_patch_works_with_expire_on_commit_true(self, tmp_path) -> None:
        """Verify PATCH does not fail with lazy-load errors when expire_on_commit=True."""
        db_file = tmp_path / "invite_patch_expire.db"
        engine = create_async_engine(f"sqlite+aiosqlite:///{db_file}")
        factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=True)

        async def _scenario() -> None:
            async with engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)

            admin = User(
                id="admin-exp-1",
                email="admin-exp@test.example",
                is_admin=True,
                is_active=True,
            )
            code = InviteCode(
                code="EXPIRE-ON-COMMIT-TEST",
                created_by=admin.id,
                max_uses=1,
                uses_count=0,
                is_active=True,
            )
            async with factory() as session:
                session.add_all([admin, code])
                await session.flush()
                code_id = code.id
                await session.commit()

            caller_admin = User(
                id="admin-exp-1",
                email="admin-exp@test.example",
                is_admin=True,
                is_active=True,
            )

            async with factory() as patch_session:
                result = await admin_module.update_invite_code(
                    code_id=str(code_id),
                    body=admin_module.UpdateInviteCodeRequest(is_active=False),
                    db=patch_session,
                    admin=caller_admin,
                )
                assert result.id == code_id
                assert result.is_active is False

            await engine.dispose()

        _run(_scenario())

    def test_verified_waitlist_removal_completion_path_end_to_end(
        self, admin_client: TestClient, db_session_factory
    ) -> None:
        """Full operator path: invite waitlist -> remove entry -> lookup code_id -> revoke -> delete."""
        entry = WaitlistEntry(
            email="verified.remove@example.com",
            status="pending",
            interest="founding",
        )
        _seed(db_session_factory, entry)

        with patch.object(admin_module, "send_invitation_email", new=AsyncMock(return_value=True)):
            invite_resp = admin_client.post(
                "/api/v1/admin/waitlist/invite",
                json={"entry_ids": [entry.id]},
            )
        assert invite_resp.status_code == 201
        raw_code = invite_resp.json()["results"][0]["invite_code"]

        # Private exact email lookup yields invite_code_id (no raw code).
        lookup_resp = admin_client.post(
            "/api/v1/admin/waitlist/lookup",
            json={"email": "verified.remove@example.com"},
        )
        assert lookup_resp.status_code == 200
        matched = lookup_resp.json()["entries"][0]
        code_id = matched["invite_code_id"]
        assert isinstance(code_id, int) and code_id >= 1
        assert raw_code not in lookup_resp.text

        # Step 1: Remove waitlist entry (does NOT auto-revoke code).
        rm_resp = admin_client.delete(f"/api/v1/admin/waitlist/{entry.id}")
        assert rm_resp.status_code == 204

        # Step 2: Jump directly to code_id lookup — still active.
        code_lookup = admin_client.get(f"/api/v1/admin/invite-codes?code_id={code_id}")
        assert code_lookup.status_code == 200
        assert code_lookup.json()["total"] == 1
        assert code_lookup.json()["codes"][0]["id"] == code_id
        assert code_lookup.json()["codes"][0]["is_active"] is True

        # Step 3: Revoke the code explicitly -> registration with it is blocked.
        revoke_resp = admin_client.patch(
            f"/api/v1/admin/invite-codes/{code_id}",
            json={"is_active": False},
        )
        assert revoke_resp.status_code == 200
        assert revoke_resp.json()["is_active"] is False

        reg_blocked = admin_client.post(
            "/api/v1/auth/register",
            json={
                "email": "someone@example.com",
                "password": "StrongPassword123!",
                "promo_code": raw_code,
            },
        )
        assert reg_blocked.status_code == 403

        # Step 4: Active-only + code_id now returns empty, while unfiltered still shows revoked.
        assert (
            admin_client.get(
                f"/api/v1/admin/invite-codes?code_id={code_id}&active_only=true"
            ).json()["total"]
            == 0
        )
        assert (
            admin_client.get(f"/api/v1/admin/invite-codes?code_id={code_id}").json()["total"] == 1
        )

        # Step 5: Unused code can also be hard-deleted.
        del_resp = admin_client.delete(f"/api/v1/admin/invite-codes/{code_id}")
        assert del_resp.status_code == 204
        assert (
            admin_client.get(f"/api/v1/admin/invite-codes?code_id={code_id}").json()["total"] == 0
        )

        # Verify zero raw invite codes leaked into any audit row across the whole flow.
        audits = _audit_rows(db_session_factory)
        serialized = repr([(a.action, a.target_id, a.detail) for a in audits])
        assert raw_code not in serialized
