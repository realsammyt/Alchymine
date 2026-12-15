"""Tests for the ``Account`` value object and ``get_current_account()``.

``get_current_account`` is the entitlement-aware sibling of
``get_current_admin``: it decodes the JWT, re-reads the user from Postgres,
and hands back a frozen snapshot of what that account is allowed to do.

Two properties matter enough to pin with tests:

- **The plan comes from the database, never the token.** Access tokens live
  30 minutes and refresh tokens 7 days, so a plan claim baked into a JWT
  would give a cancelled subscriber a week of inference we are paying for.
- **A lapsed window degrades to free.** ``effective_plan`` reads the clock,
  so a subscription that ended stops costing money at the period end rather
  than at the user's next token refresh.
"""

from __future__ import annotations

from collections.abc import AsyncGenerator, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta

import jwt
import pytest
import pytest_asyncio
from fastapi import HTTPException, Request
from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from alchymine.api.auth import (
    JWT_ALGORITHM,
    JWT_SECRET_KEY,
    Account,
    create_access_token,
    create_refresh_token,
    get_current_account,
    get_current_admin,
    get_current_user,
)
from alchymine.db.base import Base
from alchymine.db.models import User

# ─── Helpers ──────────────────────────────────────────────────────────────


def _request(cookie_token: str | None = None) -> Request:
    """Build an ASGI request, optionally carrying an ``access_token`` cookie."""
    headers: list[tuple[bytes, bytes]] = []
    if cookie_token is not None:
        headers.append((b"cookie", f"access_token={cookie_token}".encode()))
    return Request({"type": "http", "method": "GET", "path": "/", "headers": headers})


@contextmanager
def _count_queries(db: AsyncSession) -> Iterator[list[str]]:
    """Record SQL statements executed through *db*'s underlying engine."""
    executed: list[str] = []
    bind = db.get_bind()
    sync_engine = getattr(bind, "sync_engine", bind)

    def _before_cursor_execute(
        _conn: object,
        _cursor: object,
        statement: str,
        _parameters: object,
        _context: object,
        _executemany: bool,
    ) -> None:
        executed.append(statement)

    event.listen(sync_engine, "before_cursor_execute", _before_cursor_execute)
    try:
        yield executed
    finally:
        event.remove(sync_engine, "before_cursor_execute", _before_cursor_execute)


@pytest_asyncio.fixture
async def db() -> AsyncGenerator[AsyncSession, None]:
    """An in-memory SQLite session with the schema created."""
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        connect_args={"check_same_thread": False},
    )
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    async with factory() as session:
        yield session
    await engine.dispose()


async def _add_user(db: AsyncSession, **kwargs) -> User:
    user = User(**kwargs)
    db.add(user)
    await db.commit()
    return user


# ─── The dependency ───────────────────────────────────────────────────────


class TestGetCurrentAccount:
    """401 on an unusable token, 403 on a disabled account, Account otherwise."""

    async def test_no_token_is_401(self, db):
        with pytest.raises(HTTPException) as exc:
            await get_current_account(_request(), None, db)
        assert exc.value.status_code == 401

    async def test_malformed_token_is_401(self, db):
        with pytest.raises(HTTPException) as exc:
            await get_current_account(_request(), "not-a-jwt", db)
        assert exc.value.status_code == 401

    async def test_expired_token_is_401(self, db):
        await _add_user(db, id="u-exp", email="exp@test.com")
        token = create_access_token({"sub": "u-exp"}, expires_delta=timedelta(minutes=-5))

        with pytest.raises(HTTPException) as exc:
            await get_current_account(_request(), token, db)
        assert exc.value.status_code == 401

    async def test_refresh_token_is_rejected(self, db):
        """Only access tokens open a gated surface."""
        from alchymine.api.auth import create_refresh_token

        await _add_user(db, id="u-ref", email="ref@test.com")

        with pytest.raises(HTTPException) as exc:
            await get_current_account(_request(), create_refresh_token({"sub": "u-ref"}), db)
        assert exc.value.status_code == 401

    async def test_missing_user_row_is_401(self, db):
        """A validly signed token for a deleted account is not authenticated."""
        token = create_access_token({"sub": "ghost"})

        with pytest.raises(HTTPException) as exc:
            await get_current_account(_request(), token, db)
        assert exc.value.status_code == 401

    async def test_disabled_account_is_403(self, db):
        """Same split as get_current_admin: known user, revoked access."""
        await _add_user(db, id="u-off", email="off@test.com", is_active=False)
        token = create_access_token({"sub": "u-off"})

        with pytest.raises(HTTPException) as exc:
            await get_current_account(_request(), token, db)
        assert exc.value.status_code == 403

    async def test_valid_user_returns_account(self, db):
        period_end = datetime.now(UTC) + timedelta(days=20)
        await _add_user(
            db,
            id="u-pro",
            email="pro@test.com",
            plan="pro",
            plan_status="active",
            plan_period_end=period_end,
        )
        token = create_access_token({"sub": "u-pro"})

        account = await get_current_account(_request(), token, db)

        assert isinstance(account, Account)
        assert account.user_id == "u-pro"
        assert account.email == "pro@test.com"
        assert account.plan == "pro"
        assert account.plan_status == "active"
        assert account.is_admin is False
        assert account.effective_plan == "pro"

    async def test_plan_is_read_from_the_database_not_the_token(self, db):
        """A stale or forged plan claim in the JWT changes nothing."""
        await _add_user(db, id="u-free", email="free@test.com", plan="free")
        token = create_access_token({"sub": "u-free", "plan": "founding"})

        account = await get_current_account(_request(), token, db)

        assert account.plan == "free"
        assert account.effective_plan == "free"

    async def test_admin_flag_travels_on_the_account(self, db):
        await _add_user(db, id="u-adm", email="adm@test.com", is_admin=True)
        token = create_access_token({"sub": "u-adm"})

        account = await get_current_account(_request(), token, db)
        assert account.is_admin is True

    async def test_cookie_token_returns_account(self, db):
        await _add_user(db, id="u-ck", email="ck@test.com", plan="beta")
        token = create_access_token({"sub": "u-ck"})

        account = await get_current_account(_request(cookie_token=token), None, db)
        assert account.user_id == "u-ck"
        assert account.plan == "beta"

    async def test_single_db_read_per_request(self, db):
        """Shared credential decoder avoids a second DB query."""
        await _add_user(db, id="u-one", email="one@test.com", plan="beta")
        token = create_access_token({"sub": "u-one"})

        with _count_queries(db) as queries:
            account = await get_current_account(_request(), token, db)

        assert account.user_id == "u-one"
        assert len(queries) == 1

    async def test_invalid_token_performs_no_db_read(self, db):
        with _count_queries(db) as queries:
            with pytest.raises(HTTPException) as exc:
                await get_current_account(_request(), "not-a-jwt", db)
        assert exc.value.status_code == 401
        assert queries == []


class TestGetCurrentUser:
    """Issue #319 choice (a): get_current_user verifies active account in DB."""

    async def test_no_token_is_401_without_db_read(self, db):
        with _count_queries(db) as queries:
            with pytest.raises(HTTPException) as exc:
                await get_current_user(_request(), None, db)
        assert exc.value.status_code == 401
        assert queries == []

    async def test_malformed_token_is_401_without_db_read(self, db):
        with _count_queries(db) as queries:
            with pytest.raises(HTTPException) as exc:
                await get_current_user(_request(), "not-a-jwt", db)
        assert exc.value.status_code == 401
        assert queries == []

    async def test_expired_token_is_401_without_db_read(self, db):
        await _add_user(db, id="u-uexp", email="uexp@test.com")
        token = create_access_token({"sub": "u-uexp"}, expires_delta=timedelta(minutes=-5))

        with _count_queries(db) as queries:
            with pytest.raises(HTTPException) as exc:
                await get_current_user(_request(), token, db)
        assert exc.value.status_code == 401
        assert queries == []

    async def test_refresh_token_is_rejected_without_db_read(self, db):
        await _add_user(db, id="u-uref", email="uref@test.com")
        token = create_refresh_token({"sub": "u-uref"})

        with _count_queries(db) as queries:
            with pytest.raises(HTTPException) as exc:
                await get_current_user(_request(), token, db)
        assert exc.value.status_code == 401
        assert "token type" in exc.value.detail.lower()
        assert queries == []

    @pytest.mark.parametrize("sub", [None, "", "   ", 123])
    async def test_missing_or_invalid_sub_is_401_without_db_read(self, db, sub):
        claims: dict[str, object] = {
            "type": "access",
            "exp": datetime.now(UTC) + timedelta(minutes=15),
        }
        if sub is not None:
            claims["sub"] = sub
        token = jwt.encode(claims, JWT_SECRET_KEY, algorithm=JWT_ALGORITHM)

        with _count_queries(db) as queries:
            with pytest.raises(HTTPException) as exc:
                await get_current_user(_request(), token, db)
        assert exc.value.status_code == 401
        assert queries == []

    async def test_missing_user_row_is_401(self, db):
        token = create_access_token({"sub": "ghost-user"})

        with pytest.raises(HTTPException) as exc:
            await get_current_user(_request(), token, db)
        assert exc.value.status_code == 401
        assert exc.value.headers == {"WWW-Authenticate": "Bearer"}

    async def test_deleted_account_token_becomes_401(self, db):
        user = await _add_user(db, id="u-del", email="del@test.com")
        token = create_access_token({"sub": "u-del", "email": "del@test.com"})

        payload = await get_current_user(_request(), token, db)
        assert payload["sub"] == "u-del"

        await db.delete(user)
        await db.commit()

        with pytest.raises(HTTPException) as exc:
            await get_current_user(_request(), token, db)
        assert exc.value.status_code == 401

    async def test_disabled_account_is_403(self, db):
        await _add_user(db, id="u-uoff", email="uoff@test.com", is_active=False)
        token = create_access_token({"sub": "u-uoff"})

        with pytest.raises(HTTPException) as exc:
            await get_current_user(_request(), token, db)
        assert exc.value.status_code == 403
        assert "disabled" in exc.value.detail.lower()

    async def test_valid_bearer_returns_payload_with_single_read(self, db):
        await _add_user(db, id="u-ok", email="ok@test.com")
        token = create_access_token({"sub": "u-ok", "email": "ok@test.com"})

        with _count_queries(db) as queries:
            payload = await get_current_user(_request(), token, db)

        assert payload["sub"] == "u-ok"
        assert payload["email"] == "ok@test.com"
        assert payload["type"] == "access"
        assert len(queries) == 1

    async def test_valid_cookie_returns_payload(self, db):
        await _add_user(db, id="u-uck", email="uck@test.com")
        token = create_access_token({"sub": "u-uck", "email": "uck@test.com"})

        payload = await get_current_user(_request(cookie_token=token), None, db)
        assert payload["sub"] == "u-uck"

    async def test_cookie_for_deleted_and_disabled_accounts_fail(self, db):
        ghost = create_access_token({"sub": "u-ghost-ck"})
        with pytest.raises(HTTPException) as exc_missing:
            await get_current_user(_request(cookie_token=ghost), None, db)
        assert exc_missing.value.status_code == 401

        await _add_user(db, id="u-off-ck", email="offck@test.com", is_active=False)
        off_token = create_access_token({"sub": "u-off-ck"})
        with pytest.raises(HTTPException) as exc_disabled:
            await get_current_user(_request(cookie_token=off_token), None, db)
        assert exc_disabled.value.status_code == 403

    async def test_invalid_bearer_does_not_fall_back_to_valid_cookie(self, db):
        await _add_user(db, id="u-prio", email="prio@test.com")
        valid_cookie = create_access_token({"sub": "u-prio"})

        with pytest.raises(HTTPException) as exc:
            await get_current_user(_request(cookie_token=valid_cookie), "bad-bearer", db)
        assert exc.value.status_code == 401


class TestGetCurrentAdmin:
    """Admin dependency shares the decoder and reads the user row exactly once."""

    async def test_no_token_is_401_without_db_read(self, db):
        with _count_queries(db) as queries:
            with pytest.raises(HTTPException) as exc:
                await get_current_admin(_request(), None, db)
        assert exc.value.status_code == 401
        assert queries == []

    async def test_missing_user_row_is_401(self, db):
        token = create_access_token({"sub": "ghost-admin"})

        with pytest.raises(HTTPException) as exc:
            await get_current_admin(_request(), token, db)
        assert exc.value.status_code == 401

    async def test_disabled_admin_is_403(self, db):
        await _add_user(db, id="a-off", email="aoff@test.com", is_admin=True, is_active=False)
        token = create_access_token({"sub": "a-off"})

        with pytest.raises(HTTPException) as exc:
            await get_current_admin(_request(), token, db)
        assert exc.value.status_code == 403
        assert "disabled" in exc.value.detail.lower()

    async def test_non_admin_user_is_403(self, db):
        await _add_user(db, id="a-reg", email="areg@test.com", is_admin=False, is_active=True)
        token = create_access_token({"sub": "a-reg"})

        with pytest.raises(HTTPException) as exc:
            await get_current_admin(_request(), token, db)
        assert exc.value.status_code == 403
        assert "admin" in exc.value.detail.lower()

    async def test_active_admin_bearer_uses_single_db_read(self, db):
        await _add_user(db, id="a-ok", email="aok@test.com", is_admin=True, is_active=True)
        token = create_access_token({"sub": "a-ok"})

        with _count_queries(db) as queries:
            admin = await get_current_admin(_request(), token, db)

        assert isinstance(admin, User)
        assert admin.id == "a-ok"
        assert admin.is_admin is True
        assert len(queries) == 1

    async def test_active_admin_cookie_uses_single_db_read(self, db):
        await _add_user(db, id="a-ck", email="ack@test.com", is_admin=True, is_active=True)
        token = create_access_token({"sub": "a-ck"})

        with _count_queries(db) as queries:
            admin = await get_current_admin(_request(cookie_token=token), None, db)

        assert admin.id == "a-ck"
        assert len(queries) == 1


class TestAttributionSideEffect:
    """The dependency is where a paid call learns whose it is.

    The ledger sites live under ``alchymine/llm/`` with no request and no
    session; this ContextVar is the only thing that names the user.
    """

    async def test_sets_the_user_id_for_the_egress_sites(self, db):
        from alchymine.llm.attribution import current_attribution

        await _add_user(db, id="u-attr", email="attr@test.com")
        token = create_access_token({"sub": "u-attr"})

        await get_current_account(_request(), token, db)

        assert current_attribution()[0] == "u-attr"

    async def test_carries_the_request_id_when_the_middleware_set_one(self, db):
        from alchymine.llm.attribution import current_attribution

        await _add_user(db, id="u-req", email="req@test.com")
        token = create_access_token({"sub": "u-req"})
        request = _request()
        request.state.request_id = "11111111-1111-4111-8111-111111111111"

        await get_current_account(request, token, db)

        assert current_attribution()[2] == "11111111-1111-4111-8111-111111111111"

    async def test_works_without_a_request_id_on_state(self, db):
        """RequestIdMiddleware is not mounted in every test app, or in unit calls."""
        from alchymine.llm.attribution import current_attribution

        await _add_user(db, id="u-nore", email="nore@test.com")
        token = create_access_token({"sub": "u-nore"})

        await get_current_account(_request(), token, db)

        assert current_attribution()[2] is None

    async def test_a_rejected_request_attributes_nothing(self, db):
        """A 401 must not leave a stale user id in the context."""
        from alchymine.llm.attribution import current_attribution, set_attribution

        set_attribution(user_id=None, surface=None, request_id=None)
        with pytest.raises(HTTPException):
            await get_current_account(_request(), "not-a-jwt", db)

        assert current_attribution()[0] is None


# ─── effective_plan ───────────────────────────────────────────────────────


def _account(**kwargs) -> Account:
    defaults = {
        "user_id": "u-1",
        "email": "u@test.com",
        "plan": "pro",
        "plan_status": "active",
        "is_admin": False,
        "plan_period_end": None,
        "trial_ends_at": None,
    }
    return Account(**{**defaults, **kwargs})


class TestEffectivePlan:
    """A paid plan whose window has closed is a free plan."""

    def test_no_period_end_keeps_the_plan(self):
        """Founding (lifetime) and beta have no window to lapse."""
        assert _account(plan="founding").effective_plan == "founding"

    def test_future_period_end_keeps_the_plan(self):
        future = datetime.now(UTC) + timedelta(days=1)
        assert _account(plan="pro", plan_period_end=future).effective_plan == "pro"

    def test_past_period_end_degrades_to_free(self):
        past = datetime.now(UTC) - timedelta(seconds=1)
        assert _account(plan="pro", plan_period_end=past).effective_plan == "free"

    def test_lapsed_blueprint_window_degrades_to_free(self):
        """A $33 one-time purchase buys 33 days of COGS, not a perpetual one."""
        past = datetime.now(UTC) - timedelta(days=1)
        assert _account(plan="blueprint", plan_period_end=past).effective_plan == "free"

    def test_naive_period_end_is_treated_as_utc(self):
        """SQLite hands back naive datetimes; comparing them must not explode."""
        past = datetime.now(UTC).replace(tzinfo=None) - timedelta(days=1)
        assert _account(plan="pro", plan_period_end=past).effective_plan == "free"

    def test_free_stays_free(self):
        assert _account(plan="free").effective_plan == "free"

    def test_account_is_immutable(self):
        """The snapshot must not drift mid-request."""
        from dataclasses import FrozenInstanceError

        account = _account()
        with pytest.raises(FrozenInstanceError):
            account.plan = "founding"  # type: ignore[misc]
