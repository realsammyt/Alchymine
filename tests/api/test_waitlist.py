"""Tests for the public waitlist and admin waitlist management endpoints.

Uses an in-memory SQLite database and overrides the DB dependency so no
external services are needed.  Admin endpoints also override
``get_current_admin``. Tests run the real audit writer.
"""

from __future__ import annotations

import asyncio
import logging
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from alchymine.api.auth import create_access_token, get_current_admin
from alchymine.api.main import app
from alchymine.api.routers import admin as admin_module
from alchymine.api.routers import auth as auth_module
from alchymine.api.routers.auth import WAITLIST_MESSAGE, WaitlistRequest, join_waitlist
from alchymine.db.base import Base
from alchymine.db.models import AdminAuditLog, InviteCode, User, WaitlistEntry

# ─── Helpers ──────────────────────────────────────────────────────────────


def _run(coro):
    """Run a coroutine synchronously."""
    return asyncio.run(coro)


async def _select_rows(session_factory) -> list[tuple[str, str, str]]:
    async with session_factory() as session:
        result = await session.execute(
            select(WaitlistEntry.email, WaitlistEntry.status, WaitlistEntry.interest).order_by(
                WaitlistEntry.email
            )
        )
        return [tuple(row) for row in result.all()]


def _rows(session_factory) -> list[tuple[str, str, str]]:
    """Every waitlist row as (email, status, interest), sorted by email."""
    return _run(_select_rows(session_factory))


def _seed(session_factory, *rows) -> None:
    async def _add() -> None:
        async with session_factory() as session:
            session.add_all(rows)
            await session.commit()

    _run(_add())


def _app_log(caplog) -> str:
    """What the app's own loggers wrote. Driver-level SQL logging (which
    carries bound parameters) is configured separately and out of scope."""
    return "\n".join(r.getMessage() for r in caplog.records if r.name.startswith("alchymine"))


class _Lockstep:
    """A session that holds each caller after its first statement until all
    callers have run theirs, so every one passes the existence check before
    any of them inserts."""

    def __init__(self, session: AsyncSession, barrier: asyncio.Barrier) -> None:
        self._session = session
        self._barrier = barrier
        self._held = False

    async def execute(self, *args, **kwargs):
        result = await self._session.execute(*args, **kwargs)
        if not self._held:
            self._held = True
            await self._barrier.wait()
        return result

    def __getattr__(self, name):
        return getattr(self._session, name)


def _make_admin(session_factory) -> User:
    async def _create() -> User:
        async with session_factory() as session:
            user = User(
                id="admin-wl-1",
                email="admin@waitlist-test.com",
                is_admin=True,
                is_active=True,
            )
            session.add(user)
            await session.commit()
            await session.refresh(user)
            return user

    return _run(_create())


# ─── Shared DB fixture ─────────────────────────────────────────────────────


@pytest.fixture()
def db_session_factory(api_sessions):
    return api_sessions


# ─── Fixtures ─────────────────────────────────────────────────────────────


@pytest.fixture()
def auth_client(db_session_factory):
    """TestClient with the auth router's DB overridden (no admin auth)."""

    async def _get_test_db():
        async with db_session_factory() as session:
            yield session

    app.dependency_overrides[auth_module.get_db] = _get_test_db
    yield TestClient(app)
    app.dependency_overrides.pop(auth_module.get_db, None)


@pytest.fixture()
def admin_client(db_session_factory):
    """TestClient with both the admin router's DB and admin auth overridden."""

    async def _get_test_db():
        async with db_session_factory() as session:
            yield session

    app.dependency_overrides[admin_module.get_db] = _get_test_db

    admin_user = _make_admin(db_session_factory)
    app.dependency_overrides[get_current_admin] = lambda: admin_user

    yield TestClient(app)

    app.dependency_overrides.pop(admin_module.get_db, None)
    app.dependency_overrides.pop(get_current_admin, None)


@pytest.fixture()
def seeded_waitlist_entry(db_session_factory) -> WaitlistEntry:
    """Insert a pending WaitlistEntry and return it."""

    async def _create():
        async with db_session_factory() as session:
            entry = WaitlistEntry(email="seeded@example.com", status="pending")
            session.add(entry)
            await session.commit()
            await session.refresh(entry)
            return entry

    return _run(_create())


# ─── Public Waitlist Endpoint Tests ───────────────────────────────────────


class TestJoinWaitlist:
    """Tests for POST /api/v1/auth/waitlist."""

    def test_new_email_returns_200(self, auth_client: TestClient):
        """A new email should be added and return 200."""
        response = auth_client.post(
            "/api/v1/auth/waitlist",
            json={"email": "new@example.com"},
        )
        assert response.status_code == 200
        data = response.json()
        assert data["already_registered"] is False
        assert "waitlist" in data["message"].lower()

    def test_new_email_stored_in_db(self, auth_client: TestClient, db_session_factory):
        """A new signup should create a WaitlistEntry row in the database."""
        auth_client.post(
            "/api/v1/auth/waitlist",
            json={"email": "stored@example.com"},
        )

        async def _check():
            async with db_session_factory() as session:
                from sqlalchemy import select

                result = await session.execute(
                    select(WaitlistEntry).where(WaitlistEntry.email == "stored@example.com")
                )
                return result.scalar_one_or_none()

        entry = _run(_check())
        assert entry is not None
        assert entry.status == "pending"

    def test_duplicate_gets_the_same_neutral_answer(self, auth_client: TestClient):
        """A repeat signup is indistinguishable from a first one (no enumeration)."""
        first = auth_client.post("/api/v1/auth/waitlist", json={"email": "dup@example.com"})
        second = auth_client.post("/api/v1/auth/waitlist", json={"email": "dup@example.com"})
        assert first.status_code == second.status_code == 200
        assert first.json() == second.json()
        assert second.json() == {"message": WAITLIST_MESSAGE, "already_registered": False}
        assert second.headers["cache-control"] == "no-store"

    def test_case_and_spaces_make_one_lowercased_row(
        self, auth_client: TestClient, db_session_factory
    ):
        auth_client.post("/api/v1/auth/waitlist", json={"email": "  Mixed.Case@Example.COM "})
        auth_client.post("/api/v1/auth/waitlist", json={"email": "mixed.case@example.com"})
        assert _rows(db_session_factory) == [("mixed.case@example.com", "pending", "beta")]

    def test_interest_is_stored_and_defaults_to_beta(
        self, auth_client: TestClient, db_session_factory
    ):
        auth_client.post("/api/v1/auth/waitlist", json={"email": "a@example.com"})
        auth_client.post(
            "/api/v1/auth/waitlist", json={"email": "b@example.com", "interest": "founding"}
        )
        assert _rows(db_session_factory) == [
            ("a@example.com", "pending", "beta"),
            ("b@example.com", "pending", "founding"),
        ]

    def test_a_repeat_never_overwrites_an_existing_entry(
        self, auth_client: TestClient, db_session_factory
    ):
        """Rows stored before lowercasing still match, and keep status and interest."""
        _seed(
            db_session_factory,
            WaitlistEntry(email="Legacy@Example.com", status="invited", interest="pro"),
        )

        response = auth_client.post(
            "/api/v1/auth/waitlist", json={"email": "legacy@example.com", "interest": "founding"}
        )

        assert response.json() == {"message": WAITLIST_MESSAGE, "already_registered": False}
        assert _rows(db_session_factory) == [("Legacy@Example.com", "invited", "pro")]

    @pytest.mark.parametrize(
        "body",
        [
            {"email": "secret-not-an-email"},
            {"email": "x@example.com", "interest": "secret-tier"},
            {"email": "x@example.com", "interest": "Pro"},
            {"email": "x@example.com", "secret_field": "secret-value"},
            {"email": "secret" * 100 + "@example.com"},
        ],
    )
    def test_refusals_echo_nothing_and_store_nothing(
        self, auth_client: TestClient, db_session_factory, body
    ):
        response = auth_client.post("/api/v1/auth/waitlist", json=body)
        assert response.status_code == 422
        assert "secret" not in response.text
        assert "Pro" not in response.text
        assert len(response.text) < 200
        assert response.headers["cache-control"] == "no-store"
        assert _rows(db_session_factory) == []

    def test_the_address_is_never_logged(self, auth_client: TestClient, caplog):
        caplog.set_level(logging.DEBUG)
        auth_client.post("/api/v1/auth/waitlist", json={"email": "private.person@example.com"})
        auth_client.post("/api/v1/auth/waitlist", json={"email": "private.person@example.com"})
        assert "POST /api/v1/auth/waitlist 200" in _app_log(caplog)
        assert "private.person" not in _app_log(caplog)

    def test_concurrent_submits_make_one_row(self, tmp_path):
        """Every caller passes the existence check before any inserts: the unique
        index and ON CONFLICT DO NOTHING must still leave exactly one row."""

        async def scenario() -> list[tuple[str, str, str]]:
            engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'race.db'}")
            async with engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)
            factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
            barrier = asyncio.Barrier(5)

            async def submit(interest: str):
                async with factory() as session:
                    body = WaitlistRequest(email="Race@Example.com", interest=interest)
                    return await join_waitlist(body, db=_Lockstep(session, barrier))

            answers = await asyncio.gather(
                *(submit(i) for i in ("pro", "beta", "founding", "blueprint", "pro"))
            )
            assert {a.model_dump_json() for a in answers} == {answers[0].model_dump_json()}
            rows = await _select_rows(factory)
            await engine.dispose()
            return rows

        rows = _run(scenario())
        assert len(rows) == 1
        assert rows[0][0] == "race@example.com"

    def test_invalid_email_returns_422(self, auth_client: TestClient):
        """An invalid email address should return 422 validation error."""
        response = auth_client.post(
            "/api/v1/auth/waitlist",
            json={"email": "not-an-email"},
        )
        assert response.status_code == 422

    def test_missing_email_returns_422(self, auth_client: TestClient):
        """Omitting the email field should return 422."""
        response = auth_client.post("/api/v1/auth/waitlist", json={})
        assert response.status_code == 422


# ─── Admin Waitlist List Endpoint Tests ───────────────────────────────────


class TestListWaitlist:
    """Tests for GET /api/v1/admin/waitlist."""

    def test_returns_200(self, admin_client: TestClient):
        """Admin waitlist list should return 200."""
        response = admin_client.get("/api/v1/admin/waitlist")
        assert response.status_code == 200

    def test_paginated_structure(self, admin_client: TestClient):
        """Response should include entries, total, page, per_page."""
        response = admin_client.get("/api/v1/admin/waitlist")
        data = response.json()
        assert "entries" in data
        assert "total" in data
        assert "page" in data
        assert "per_page" in data
        assert isinstance(data["entries"], list)

    def test_includes_seeded_entry(
        self, admin_client: TestClient, seeded_waitlist_entry: WaitlistEntry
    ):
        """A seeded entry should appear in the list."""
        response = admin_client.get("/api/v1/admin/waitlist")
        data = response.json()
        emails = [e["email"] for e in data["entries"]]
        assert seeded_waitlist_entry.email in emails

    def test_status_filter(self, admin_client: TestClient, seeded_waitlist_entry: WaitlistEntry):
        """Filtering by status=pending should return only pending entries."""
        response = admin_client.get("/api/v1/admin/waitlist?status=pending")
        data = response.json()
        assert all(e["status"] == "pending" for e in data["entries"])

    def test_status_filter_no_match(
        self, admin_client: TestClient, seeded_waitlist_entry: WaitlistEntry
    ):
        """Filtering by status=registered should return 0 entries when none exist."""
        response = admin_client.get("/api/v1/admin/waitlist?status=registered")
        data = response.json()
        assert data["total"] == 0

    def test_pagination_defaults(self, admin_client: TestClient):
        """Default page=1, per_page=50 should be reflected in response."""
        response = admin_client.get("/api/v1/admin/waitlist")
        data = response.json()
        assert data["page"] == 1
        assert data["per_page"] == 50

    def test_pending_orders_oldest_first_across_pages_with_tie_breaker(
        self, admin_client: TestClient, db_session_factory
    ):
        """Pending queue is FIFO (oldest first) across pages, breaking equal timestamps by id."""
        base = datetime(2026, 12, 1, 12, 0, 0, tzinfo=UTC)
        _seed(
            db_session_factory,
            WaitlistEntry(email="p1-oldest@example.com", status="pending", created_at=base),
            WaitlistEntry(
                email="p2-tie-a@example.com",
                status="pending",
                created_at=base + timedelta(hours=1),
            ),
            WaitlistEntry(
                email="p3-tie-b@example.com",
                status="pending",
                created_at=base + timedelta(hours=1),
            ),
            WaitlistEntry(
                email="invited-mid@example.com",
                status="invited",
                created_at=base + timedelta(hours=2),
            ),
            WaitlistEntry(
                email="p4-mid@example.com",
                status="pending",
                created_at=base + timedelta(hours=3),
            ),
            WaitlistEntry(
                email="p5-newest@example.com",
                status="pending",
                created_at=base + timedelta(hours=4),
            ),
        )

        page1 = admin_client.get("/api/v1/admin/waitlist?status=pending&page=1&per_page=2")
        page2 = admin_client.get("/api/v1/admin/waitlist?status=pending&page=2&per_page=2")
        page3 = admin_client.get("/api/v1/admin/waitlist?status=pending&page=3&per_page=2")

        assert page1.status_code == page2.status_code == page3.status_code == 200
        assert page1.headers["cache-control"] == "no-store"
        assert page1.json()["total"] == 5
        assert [e["email"] for e in page1.json()["entries"]] == [
            "p1-oldest@example.com",
            "p2-tie-a@example.com",
        ]
        assert [e["email"] for e in page2.json()["entries"]] == [
            "p3-tie-b@example.com",
            "p4-mid@example.com",
        ]
        assert [e["email"] for e in page3.json()["entries"]] == [
            "p5-newest@example.com",
        ]

    def test_non_pending_views_order_newest_first(
        self, admin_client: TestClient, db_session_factory
    ):
        """All and invited views keep newest entries first with deterministic tie-breaker."""
        base = datetime(2026, 12, 1, 12, 0, 0, tzinfo=UTC)
        _seed(
            db_session_factory,
            WaitlistEntry(email="older@example.com", status="invited", created_at=base),
            WaitlistEntry(
                email="newer@example.com",
                status="invited",
                created_at=base + timedelta(hours=2),
            ),
        )

        all_resp = admin_client.get("/api/v1/admin/waitlist")
        invited_resp = admin_client.get("/api/v1/admin/waitlist?status=invited")

        assert [e["email"] for e in all_resp.json()["entries"]] == [
            "newer@example.com",
            "older@example.com",
        ]
        assert [e["email"] for e in invited_resp.json()["entries"]] == [
            "newer@example.com",
            "older@example.com",
        ]


# ─── Admin Waitlist Private Lookup Endpoint Tests ─────────────────────────


class TestLookupWaitlist:
    """Tests for POST /api/v1/admin/waitlist/lookup."""

    def test_exact_case_insensitive_lookup_exposes_code_id_never_raw_code(
        self, admin_client: TestClient, db_session_factory
    ):
        """Lookup matches exact email case-insensitively and returns invite_code_id only."""
        raw_code = "RAW-INVITE-CODE-DO-NOT-LEAK"

        async def _setup() -> int:
            async with db_session_factory() as session:
                invite = InviteCode(code=raw_code, max_uses=1, note="Waitlist invitation")
                session.add(invite)
                await session.flush()
                session.add_all(
                    [
                        WaitlistEntry(
                            email="Target.Person@Example.com",
                            status="invited",
                            interest="pro",
                            invite_code_id=invite.id,
                        ),
                        WaitlistEntry(
                            email="prefix-target.person@example.com",
                            status="pending",
                            interest="beta",
                        ),
                        WaitlistEntry(
                            email="other@example.com",
                            status="pending",
                            interest="founding",
                        ),
                    ]
                )
                await session.commit()
                return invite.id

        invite_id = _run(_setup())

        response = admin_client.post(
            "/api/v1/admin/waitlist/lookup",
            json={"email": "  target.person@example.COM  "},
        )

        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"
        data = response.json()
        assert len(data["entries"]) == 1
        assert data["entries"][0]["email"] == "Target.Person@Example.com"
        assert data["entries"][0]["status"] == "invited"
        assert data["entries"][0]["interest"] == "pro"
        assert data["entries"][0]["invite_code_id"] == invite_id
        assert raw_code not in response.text

    def test_lookup_is_exact_not_wildcard_and_returns_empty_on_miss(
        self, admin_client: TestClient, db_session_factory
    ):
        """SQL wildcards (% and _) and non-matching addresses never broaden the lookup."""
        _seed(
            db_session_factory,
            WaitlistEntry(email="first_last@example.com", status="pending"),
            WaitlistEntry(email="firstXlast@example.com", status="pending"),
        )

        hit = admin_client.post(
            "/api/v1/admin/waitlist/lookup",
            json={"email": "first_last@example.com"},
        )
        assert hit.status_code == 200
        assert [e["email"] for e in hit.json()["entries"]] == ["first_last@example.com"]

        wildcard = admin_client.post(
            "/api/v1/admin/waitlist/lookup",
            json={"email": "%@example.com"},
        )
        assert wildcard.status_code == 200
        assert wildcard.headers["cache-control"] == "no-store"
        assert wildcard.json() == {"entries": []}

        miss = admin_client.post(
            "/api/v1/admin/waitlist/lookup",
            json={"email": "nobody@example.com"},
        )
        assert miss.status_code == 200
        assert miss.headers["cache-control"] == "no-store"
        assert miss.json() == {"entries": []}

    def test_lookup_returns_legacy_case_duplicates_oldest_first(
        self, admin_client: TestClient, db_session_factory
    ):
        """If legacy mixed-case rows coexist, exact lookup returns all of them oldest first."""
        base = datetime(2026, 12, 1, 12, 0, 0, tzinfo=UTC)
        _seed(
            db_session_factory,
            WaitlistEntry(
                email="legacy@example.com",
                status="pending",
                created_at=base + timedelta(days=1),
            ),
            WaitlistEntry(
                email="Legacy@Example.com",
                status="invited",
                created_at=base,
            ),
        )

        response = admin_client.post(
            "/api/v1/admin/waitlist/lookup",
            json={"email": "LEGACY@example.com"},
        )
        assert response.status_code == 200
        assert [e["email"] for e in response.json()["entries"]] == [
            "Legacy@Example.com",
            "legacy@example.com",
        ]

    @pytest.mark.parametrize(
        "body",
        [
            {"email": "secret-not-an-email"},
            {"email": ""},
            {"email": "secret with space@example.com"},
            {"email": "x@example.com", "extra_secret": "leak-me"},
            {"email": "secret" * 100 + "@example.com"},
            {"email": ["secret@example.com"]},
            {},
        ],
    )
    def test_lookup_refusals_echo_nothing_and_set_no_store(self, admin_client: TestClient, body):
        """ScrubbedRoute rejects invalid lookup payloads without echoing input."""
        response = admin_client.post("/api/v1/admin/waitlist/lookup", json=body)
        assert response.status_code == 422
        assert "secret" not in response.text
        assert "leak-me" not in response.text
        assert len(response.text) < 200
        assert response.headers["cache-control"] == "no-store"

    def test_lookup_malformed_json_echoes_nothing(self, admin_client: TestClient):
        response = admin_client.post(
            "/api/v1/admin/waitlist/lookup",
            content=b'{"email": "secret@example.com',
            headers={"Content-Type": "application/json"},
        )
        assert response.status_code == 422
        assert "secret" not in response.text
        assert response.headers["cache-control"] == "no-store"

    def test_lookup_never_logs_address_or_writes_audit_log(
        self, admin_client: TestClient, db_session_factory, caplog
    ):
        """Neither hits, misses, nor 422s leak the looked-up address into logs or audit rows."""
        _seed(
            db_session_factory,
            WaitlistEntry(email="private.lookup@example.com", status="pending"),
        )
        caplog.set_level(logging.DEBUG)

        hit = admin_client.post(
            "/api/v1/admin/waitlist/lookup",
            json={"email": "private.lookup@example.com"},
        )
        miss = admin_client.post(
            "/api/v1/admin/waitlist/lookup",
            json={"email": "absent.lookup@example.com"},
        )
        bad = admin_client.post(
            "/api/v1/admin/waitlist/lookup",
            json={"email": "bad.lookup.secret"},
        )

        assert hit.status_code == miss.status_code == 200
        assert bad.status_code == 422
        logs = _app_log(caplog)
        assert "POST /api/v1/admin/waitlist/lookup 200" in logs
        assert "private.lookup" not in logs
        assert "absent.lookup" not in logs
        assert "bad.lookup.secret" not in logs

        async def _audit_count() -> int:
            async with db_session_factory() as session:
                logs_rows = (await session.execute(select(AdminAuditLog))).scalars().all()
                return len(logs_rows)

        assert _run(_audit_count()) == 0


# ─── Admin Waitlist Invite Endpoint Tests ─────────────────────────────────


class TestInviteWaitlistEntries:
    """Tests for POST /api/v1/admin/waitlist/invite."""

    def test_one_durable_invitation_per_entry_without_extra_copies(
        self, admin_client, db_session_factory, seeded_waitlist_entry
    ):
        entry_id = seeded_waitlist_entry.id

        async def durable(email, code, *, expires_at):
            # The provider can never receive a code before the actual commit.
            async with db_session_factory() as session:
                entry = await session.get(WaitlistEntry, entry_id)
                assert entry.status == "invited"
                invite = await session.get(InviteCode, entry.invite_code_id)
                assert invite.code == code
                assert email not in invite.note
                assert code not in repr(invite)
            return True

        send = AsyncMock(side_effect=durable)
        with patch.object(admin_module, "send_invitation_email", new=send):
            body = {"entry_ids": [entry_id, entry_id]}
            first = admin_client.post("/api/v1/admin/waitlist/invite", json=body)
            retry = admin_client.post("/api/v1/admin/waitlist/invite", json=body)
        assert first.status_code == retry.status_code == 201
        assert first.headers["cache-control"] == "no-store"
        assert first.json()["total_emails_sent"] == retry.json()["total_skipped"] == 1
        send.assert_awaited_once()
        removed = admin_client.delete(f"/api/v1/admin/waitlist/{entry_id}")
        assert removed.status_code == 204

        async def history():
            async with db_session_factory() as session:
                logs = (await session.execute(select(AdminAuditLog))).scalars().all()
                assert len({log.id for log in logs}) == 3
                return str([log.detail for log in logs])

        details = _run(history())
        assert seeded_waitlist_entry.email not in details
        assert first.json()["results"][0]["invite_code"] not in details

    def test_failed_audit_never_sends(self, admin_client, seeded_waitlist_entry):
        send = AsyncMock()
        with (
            patch.object(admin_module, "send_invitation_email", new=send),
            patch.object(admin_module, "_audit", side_effect=RuntimeError("storage failed")),
        ):
            response = admin_client.post(
                "/api/v1/admin/waitlist/invite", json={"entry_ids": [seeded_waitlist_entry.id]}
            )
        assert response.status_code == 500
        send.assert_not_awaited()

    def test_invite_pending_entry_returns_201(
        self, admin_client: TestClient, seeded_waitlist_entry: WaitlistEntry
    ):
        """Inviting a pending entry should return 201."""
        with patch.object(admin_module, "send_invitation_email", new=AsyncMock(return_value=True)):
            response = admin_client.post(
                "/api/v1/admin/waitlist/invite",
                json={"entry_ids": [seeded_waitlist_entry.id], "expires_in_days": 7},
            )
        assert response.status_code == 201

    def test_invite_creates_invite_code_and_updates_status(
        self, admin_client: TestClient, seeded_waitlist_entry: WaitlistEntry, db_session_factory
    ):
        """Inviting should create an InviteCode and set status to invited."""
        with patch.object(admin_module, "send_invitation_email", new=AsyncMock(return_value=True)):
            response = admin_client.post(
                "/api/v1/admin/waitlist/invite",
                json={"entry_ids": [seeded_waitlist_entry.id]},
            )
        assert response.status_code == 201
        data = response.json()
        assert data["total_invited"] == 1
        assert data["total_emails_sent"] == 1
        assert len(data["results"]) == 1
        assert data["results"][0]["entry_id"] == seeded_waitlist_entry.id
        assert len(data["results"][0]["invite_code"]) > 8

    def test_invite_skips_non_pending_entries(self, admin_client: TestClient, db_session_factory):
        """Non-pending entries should be skipped and counted in total_skipped."""

        async def _create_invited():
            async with db_session_factory() as session:
                entry = WaitlistEntry(email="already-invited@example.com", status="invited")
                session.add(entry)
                await session.commit()
                await session.refresh(entry)
                return entry

        invited_entry = _run(_create_invited())

        with patch.object(admin_module, "send_invitation_email", new=AsyncMock(return_value=True)):
            response = admin_client.post(
                "/api/v1/admin/waitlist/invite",
                json={"entry_ids": [invited_entry.id]},
            )
        assert response.status_code == 201
        data = response.json()
        assert data["total_invited"] == 0
        assert data["total_skipped"] == 1

    def test_invite_email_failure_still_returns_201(
        self, admin_client: TestClient, seeded_waitlist_entry: WaitlistEntry
    ):
        """Email failure should not block the response — code is still created."""
        with patch.object(admin_module, "send_invitation_email", new=AsyncMock(return_value=False)):
            response = admin_client.post(
                "/api/v1/admin/waitlist/invite",
                json={"entry_ids": [seeded_waitlist_entry.id]},
            )
        assert response.status_code == 201
        data = response.json()
        assert data["total_emails_sent"] == 0
        assert data["results"][0]["email_sent"] is False

    def test_invite_empty_entry_ids_returns_422(self, admin_client: TestClient):
        """Providing an empty entry_ids list should return 422."""
        response = admin_client.post(
            "/api/v1/admin/waitlist/invite",
            json={"entry_ids": []},
        )
        assert response.status_code == 422


# ─── Admin Waitlist Delete Endpoint Tests ─────────────────────────────────


class TestDeleteWaitlistEntry:
    """Tests for DELETE /api/v1/admin/waitlist/{entry_id}."""

    def test_delete_existing_entry_returns_204(
        self, admin_client: TestClient, seeded_waitlist_entry: WaitlistEntry
    ):
        """Deleting an existing entry should return 204."""
        response = admin_client.delete(f"/api/v1/admin/waitlist/{seeded_waitlist_entry.id}")
        assert response.status_code == 204

    def test_delete_removes_entry_from_list(
        self, admin_client: TestClient, seeded_waitlist_entry: WaitlistEntry
    ):
        """After deletion the entry should not appear in the list."""
        admin_client.delete(f"/api/v1/admin/waitlist/{seeded_waitlist_entry.id}")
        response = admin_client.get("/api/v1/admin/waitlist")
        emails = [e["email"] for e in response.json()["entries"]]
        assert seeded_waitlist_entry.email not in emails

    def test_delete_nonexistent_entry_returns_404(self, admin_client: TestClient):
        """Deleting a non-existent entry should return 404."""
        response = admin_client.delete("/api/v1/admin/waitlist/99999")
        assert response.status_code == 404
        assert "not found" in response.json()["detail"].lower()

    def test_delete_does_not_revoke_linked_invite_code_and_audits_code_id_only(
        self, admin_client: TestClient, db_session_factory
    ):
        """Removing a waitlist entry leaves its linked InviteCode active and avoids PII in audit."""
        raw_code = "KEEP-ACTIVE-CODE-98765"

        async def _setup() -> tuple[int, int]:
            async with db_session_factory() as session:
                invite = InviteCode(
                    code=raw_code,
                    max_uses=1,
                    is_active=True,
                    note="Waitlist invitation",
                )
                session.add(invite)
                await session.flush()
                entry = WaitlistEntry(
                    email="keep-code-active@example.com",
                    status="invited",
                    interest="pro",
                    invite_code_id=invite.id,
                )
                session.add(entry)
                await session.commit()
                return entry.id, invite.id

        entry_id, invite_id = _run(_setup())

        response = admin_client.delete(f"/api/v1/admin/waitlist/{entry_id}")
        assert response.status_code == 204

        async def _verify() -> tuple[WaitlistEntry | None, InviteCode | None, list[AdminAuditLog]]:
            async with db_session_factory() as session:
                entry = await session.get(WaitlistEntry, entry_id)
                invite = await session.get(InviteCode, invite_id)
                logs = (await session.execute(select(AdminAuditLog))).scalars().all()
                return entry, invite, list(logs)

        deleted_entry, invite, logs = _run(_verify())
        assert deleted_entry is None
        assert invite is not None
        assert invite.is_active is True
        assert invite.uses_count == 0
        assert len(logs) == 1
        assert logs[0].action == "delete_waitlist_entry"
        assert logs[0].detail == {"status": "invited", "invite_code_id": invite_id}
        assert "keep-code-active@example.com" not in str(logs[0].detail)
        assert raw_code not in str(logs[0].detail)


# ─── Strict Admin Access Control on Waitlist Endpoints ────────────────────


class TestAdminWaitlistAccessControl:
    """Verify real get_current_admin enforcement across all admin waitlist routes."""

    def test_unauthenticated_and_non_admin_are_rejected(self, db_session_factory):
        async def _get_test_db():
            async with db_session_factory() as session:
                yield session

        _seed(
            db_session_factory,
            User(
                id="regular-user-wl",
                email="regular@example.com",
                is_admin=False,
                is_active=True,
            ),
            WaitlistEntry(email="protected@example.com", status="pending"),
        )
        regular_token = create_access_token({"sub": "regular-user-wl"})

        app.dependency_overrides[admin_module.get_db] = _get_test_db
        try:
            client = TestClient(app)

            # Unauthenticated -> 401
            assert client.get("/api/v1/admin/waitlist").status_code == 401
            unauth_lookup = client.post(
                "/api/v1/admin/waitlist/lookup", json={"email": "protected@example.com"}
            )
            assert unauth_lookup.status_code == 401
            assert unauth_lookup.headers["cache-control"] == "no-store"
            assert (
                client.post("/api/v1/admin/waitlist/invite", json={"entry_ids": [1]}).status_code
                == 401
            )
            assert client.delete("/api/v1/admin/waitlist/1").status_code == 401

            # Authenticated non-admin -> 403
            headers = {"Authorization": f"Bearer {regular_token}"}
            assert client.get("/api/v1/admin/waitlist", headers=headers).status_code == 403
            forbid_lookup = client.post(
                "/api/v1/admin/waitlist/lookup",
                json={"email": "protected@example.com"},
                headers=headers,
            )
            assert forbid_lookup.status_code == 403
            assert forbid_lookup.headers["cache-control"] == "no-store"
            assert (
                client.post(
                    "/api/v1/admin/waitlist/invite",
                    json={"entry_ids": [1]},
                    headers=headers,
                ).status_code
                == 403
            )
            assert client.delete("/api/v1/admin/waitlist/1", headers=headers).status_code == 403
        finally:
            app.dependency_overrides.pop(admin_module.get_db, None)


# ─── Registration marks the waitlist entry ────────────────────────────────


class TestRegistrationMarksWaitlist:
    """POST /api/v1/auth/register flips a waitlisted address to registered."""

    def test_any_case_match_is_marked_and_nothing_identifying_is_logged(
        self, auth_client: TestClient, db_session_factory, caplog
    ):
        _seed(
            db_session_factory,
            InviteCode(code="SECRET-INVITE-123", max_uses=5),
            WaitlistEntry(email="Waiter@Example.com", status="invited", interest="pro"),
            WaitlistEntry(email="bystander@example.com", status="pending"),
        )
        caplog.set_level(logging.DEBUG)

        response = auth_client.post(
            "/api/v1/auth/register",
            json={
                "email": "waiter@example.com",
                "password": "a-long-password",
                "promo_code": "SECRET-INVITE-123",
            },
        )

        assert response.status_code == 201
        assert _rows(db_session_factory) == [
            ("Waiter@Example.com", "registered", "pro"),
            ("bystander@example.com", "pending", "beta"),
        ]
        assert "redeemed" in _app_log(caplog)
        assert "SECRET-INVITE-123" not in _app_log(caplog)
        assert "waiter@" not in _app_log(caplog).lower()

    def test_registration_without_a_waitlist_entry_still_succeeds(
        self, auth_client: TestClient, db_session_factory
    ):
        _seed(db_session_factory, InviteCode(code="PLAIN-CODE", max_uses=1))
        response = auth_client.post(
            "/api/v1/auth/register",
            json={
                "email": "new@example.com",
                "password": "a-long-password",
                "promo_code": "PLAIN-CODE",
            },
        )
        assert response.status_code == 201
        assert _rows(db_session_factory) == []
