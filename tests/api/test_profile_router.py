"""Tests for the profile CRUD API router.

Uses an in-memory SQLite database via ``app.dependency_overrides`` to inject
a test session into all endpoints that depend on ``get_db_session``.
"""

from __future__ import annotations

from collections.abc import AsyncGenerator
from pathlib import Path
from typing import Any

import pytest
import pytest_asyncio
from cryptography.fernet import Fernet
from httpx import ASGITransport, AsyncClient
from sqlalchemy import event, func, select, text
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.pool import NullPool

# Import all models so Base.metadata is populated
import alchymine.db.models  # noqa: F401
from alchymine.api.auth import create_access_token, get_current_admin, get_current_user
from alchymine.api.deps import get_db_session
from alchymine.db import repository
from alchymine.db.base import Base
from alchymine.db.models import IntakeData, User

# ─── Test fixtures ─────────────────────────────────────────────────────

TEST_USER_ID = "user-1"
OTHER_USER_ID = "user-2"


@pytest.fixture(autouse=True)
def _set_encryption_key(monkeypatch: pytest.MonkeyPatch) -> None:
    """Ensure a valid Fernet key is available for encryption in tests."""
    key = Fernet.generate_key().decode()
    monkeypatch.setenv("ALCHYMINE_ENCRYPTION_KEY", key)


@pytest_asyncio.fixture
async def engine() -> AsyncGenerator[AsyncEngine, None]:
    """Create an in-memory SQLite async engine with schema."""
    eng = create_async_engine(
        "sqlite+aiosqlite://",
        connect_args={"check_same_thread": False},
        echo=False,
    )
    async with eng.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield eng
    async with eng.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
    await eng.dispose()


@pytest_asyncio.fixture
async def session_factory(
    engine: AsyncEngine,
) -> async_sessionmaker[AsyncSession]:
    """Return a session factory bound to the test engine."""
    return async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)


@pytest_asyncio.fixture
async def client(
    engine: AsyncEngine,
    session_factory: async_sessionmaker[AsyncSession],
) -> AsyncGenerator[AsyncClient, None]:
    """Provide an async HTTP test client with DB dependency overridden."""
    from alchymine.api.deps import set_db_engine
    from alchymine.api.main import app
    from alchymine.workers.tasks import _set_task_engine

    async def _override_get_db_session() -> AsyncGenerator[AsyncSession, None]:
        async with session_factory() as session:
            try:
                yield session
                await session.commit()
            except Exception:
                await session.rollback()
                raise

    app.dependency_overrides[get_db_session] = _override_get_db_session
    set_db_engine(engine)
    _set_task_engine(engine)

    transport = ASGITransport(app=app)  # type: ignore[arg-type]
    async with AsyncClient(transport=transport, base_url="http://testserver") as ac:
        yield ac

    app.dependency_overrides.clear()
    set_db_engine(None)
    _set_task_engine(None)


@pytest_asyncio.fixture
async def admin_client(
    engine: AsyncEngine,
    session_factory: async_sessionmaker[AsyncSession],
) -> AsyncGenerator[AsyncClient, None]:
    """Provide an async HTTP test client authenticated as an admin user."""
    from alchymine.api.deps import set_db_engine
    from alchymine.api.main import app
    from alchymine.workers.tasks import _set_task_engine

    async def _override_get_db_session() -> AsyncGenerator[AsyncSession, None]:
        async with session_factory() as session:
            try:
                yield session
                await session.commit()
            except Exception:
                await session.rollback()
                raise

    async def _admin_user() -> dict:
        return {
            "sub": TEST_USER_ID,
            "email": "admin@example.com",
            "is_admin": True,
            "type": "access",
        }

    async def _admin_user_obj() -> User:
        """Return a mock admin User ORM object for get_current_admin override."""
        from unittest.mock import MagicMock

        user = MagicMock(spec=User)
        user.id = TEST_USER_ID
        user.email = "admin@example.com"
        user.is_admin = True
        user.is_active = True
        return user

    app.dependency_overrides[get_db_session] = _override_get_db_session
    app.dependency_overrides[get_current_user] = _admin_user
    app.dependency_overrides[get_current_admin] = _admin_user_obj
    set_db_engine(engine)
    _set_task_engine(engine)

    transport = ASGITransport(app=app)  # type: ignore[arg-type]
    async with AsyncClient(transport=transport, base_url="http://testserver") as ac:
        yield ac

    app.dependency_overrides.clear()
    set_db_engine(None)
    _set_task_engine(None)


@pytest_asyncio.fixture
async def registered_client(
    client: AsyncClient,
    session_factory: async_sessionmaker[AsyncSession],
) -> AsyncGenerator[AsyncClient, None]:
    """HTTP client authenticated with a real JWT for a seeded registered account.

    Removes ``tests/api/conftest.py``'s ``get_current_user`` override so every
    request exercises the production auth + DB verification path end to end.
    """
    from alchymine.api.main import app

    await _seed_registered_user(session_factory, user_id=TEST_USER_ID)
    token = create_access_token({"sub": TEST_USER_ID, "email": f"{TEST_USER_ID}@example.com"})
    client.headers["Authorization"] = f"Bearer {token}"

    original = app.dependency_overrides.pop(get_current_user, None)
    try:
        yield client
    finally:
        client.headers.pop("Authorization", None)
        if original is not None:
            app.dependency_overrides[get_current_user] = original


@pytest_asyncio.fixture
async def file_backed_real_auth_client(
    tmp_path: Path,
) -> AsyncGenerator[tuple[AsyncClient, async_sessionmaker[AsyncSession]], None]:
    """AsyncClient backed by a file SQLite DB (NullPool + FK enforcement) and real auth.

    Every request gets its own real DB connection and runs the production
    ``get_current_user`` dependency with no auth override.
    """
    from alchymine.api.deps import set_db_engine
    from alchymine.api.main import app
    from alchymine.workers.tasks import _set_task_engine

    url = f"sqlite+aiosqlite:///{(tmp_path / 'profile_router_races.db').as_posix()}"
    eng = create_async_engine(url, poolclass=NullPool)

    @event.listens_for(eng.sync_engine, "connect")
    def _enable_foreign_keys(dbapi_conn: Any, _connection_record: Any) -> None:
        cursor = dbapi_conn.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()

    async with eng.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    factory = async_sessionmaker(eng, class_=AsyncSession, expire_on_commit=False)

    async def _override_get_db_session() -> AsyncGenerator[AsyncSession, None]:
        async with factory() as session:
            try:
                yield session
                await session.commit()
            except Exception:
                await session.rollback()
                raise

    original_auth = app.dependency_overrides.pop(get_current_user, None)
    original_db = app.dependency_overrides.get(get_db_session)
    app.dependency_overrides[get_db_session] = _override_get_db_session
    set_db_engine(eng)
    _set_task_engine(eng)

    transport = ASGITransport(app=app)  # type: ignore[arg-type]
    try:
        async with AsyncClient(transport=transport, base_url="http://testserver") as ac:
            yield ac, factory
    finally:
        if original_db is not None:
            app.dependency_overrides[get_db_session] = original_db
        else:
            app.dependency_overrides.pop(get_db_session, None)
        if original_auth is not None:
            app.dependency_overrides[get_current_user] = original_auth
        set_db_engine(None)
        _set_task_engine(None)
        await eng.dispose()


# ─── Helpers ───────────────────────────────────────────────────────────

_VALID_PROFILE = {
    "full_name": "Maria Elena Vasquez",
    "birth_date": "1992-03-15",
    "intention": "family",
}

_FULL_PROFILE = {
    "full_name": "Maria Elena Vasquez",
    "birth_date": "1992-03-15",
    "birth_time": "14:14:00",
    "birth_city": "Mexico City",
    "intention": "family",
    "assessment_responses": {"big_five_1": 4, "big_five_2": 2},
    "family_structure": "single parent",
}


# ─── POST /api/v1/profile — Save intake ───────────────────────────────


@pytest.mark.asyncio
async def test_create_profile_minimal(registered_client: AsyncClient) -> None:
    """POST with only required fields returns 200 with profile data for a registered account."""
    resp = await registered_client.post("/api/v1/profile", json=_VALID_PROFILE)
    assert resp.status_code == 200
    data = resp.json()
    assert data["id"] == TEST_USER_ID
    assert data["version"] == "2.0"
    assert data["intake"]["full_name"] == "Maria Elena Vasquez"
    assert data["intake"]["birth_date"] == "1992-03-15"
    assert data["intake"]["intention"] == "family"


@pytest.mark.asyncio
async def test_create_profile_full(registered_client: AsyncClient) -> None:
    """POST with all fields populates intake completely."""
    resp = await registered_client.post("/api/v1/profile", json=_FULL_PROFILE)
    assert resp.status_code == 200
    data = resp.json()
    assert data["intake"]["birth_time"] == "14:14:00"
    assert data["intake"]["birth_city"] == "Mexico City"
    assert data["intake"]["assessment_responses"]["big_five_1"] == 4
    assert data["intake"]["family_structure"] == "single parent"


@pytest.mark.asyncio
async def test_create_profile_validation_missing_name(client: AsyncClient) -> None:
    """POST without full_name returns 422 validation error."""
    resp = await client.post(
        "/api/v1/profile",
        json={
            "birth_date": "1992-03-15",
            "intention": "family",
        },
    )
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_create_profile_validation_missing_birth_date(client: AsyncClient) -> None:
    """POST without birth_date returns 422 validation error."""
    resp = await client.post(
        "/api/v1/profile",
        json={
            "full_name": "Test User",
            "intention": "career",
        },
    )
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_create_profile_validation_short_name(client: AsyncClient) -> None:
    """POST with name shorter than 2 chars returns 422."""
    resp = await client.post(
        "/api/v1/profile",
        json={
            "full_name": "X",
            "birth_date": "1992-03-15",
            "intention": "career",
        },
    )
    assert resp.status_code == 422


# ─── POST /api/v1/profile — birth_timezone ────────────────────────────


@pytest.mark.asyncio
async def test_create_profile_with_birth_timezone(registered_client: AsyncClient) -> None:
    """POST with a valid IANA birth_timezone stores and returns it."""
    resp = await registered_client.post(
        "/api/v1/profile",
        json={**_VALID_PROFILE, "birth_timezone": "America/Toronto"},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["intake"]["birth_timezone"] == "America/Toronto"

    # Round-trip: GET returns the persisted timezone
    get_resp = await registered_client.get(f"/api/v1/profile/{data['id']}")
    assert get_resp.status_code == 200
    assert get_resp.json()["intake"]["birth_timezone"] == "America/Toronto"


@pytest.mark.asyncio
async def test_create_profile_without_birth_timezone(registered_client: AsyncClient) -> None:
    """birth_timezone is optional — omitting it returns None (legacy behavior)."""
    resp = await registered_client.post("/api/v1/profile", json=_VALID_PROFILE)
    assert resp.status_code == 200
    assert resp.json()["intake"]["birth_timezone"] is None


@pytest.mark.asyncio
async def test_create_profile_invalid_birth_timezone_returns_422(client: AsyncClient) -> None:
    """POST with a non-IANA timezone string returns 422."""
    resp = await client.post(
        "/api/v1/profile",
        json={**_VALID_PROFILE, "birth_timezone": "Not/A_Real_Zone"},
    )
    assert resp.status_code == 422
    assert "Invalid IANA timezone" in resp.text


@pytest.mark.asyncio
async def test_update_intake_layer_birth_timezone(registered_client: AsyncClient) -> None:
    """PUT intake layer with a valid birth_timezone persists it."""
    create_resp = await registered_client.post("/api/v1/profile", json=_VALID_PROFILE)
    assert create_resp.status_code == 200
    user_id = create_resp.json()["id"]

    resp = await registered_client.put(
        f"/api/v1/profile/{user_id}/intake",
        json={"data": {"birth_timezone": "Europe/Paris"}},
    )
    assert resp.status_code == 200
    assert resp.json()["intake"]["birth_timezone"] == "Europe/Paris"


@pytest.mark.asyncio
async def test_update_intake_layer_invalid_birth_timezone_returns_422(
    registered_client: AsyncClient,
) -> None:
    """PUT intake layer with an invalid timezone returns 422."""
    create_resp = await registered_client.post("/api/v1/profile", json=_VALID_PROFILE)
    assert create_resp.status_code == 200
    user_id = create_resp.json()["id"]

    resp = await registered_client.put(
        f"/api/v1/profile/{user_id}/intake",
        json={"data": {"birth_timezone": "EST5EDT/Bogus"}},
    )
    assert resp.status_code == 422
    assert "Invalid IANA timezone" in resp.json()["detail"]


# ─── POST /api/v1/profile — Create with intentions ───────────────────


@pytest.mark.asyncio
async def test_create_profile_with_intentions(registered_client: AsyncClient) -> None:
    """POST with intentions list stores and returns all intentions."""
    resp = await registered_client.post(
        "/api/v1/profile",
        json={
            "full_name": "Multi Intent User",
            "birth_date": "1990-05-20",
            "intention": "career",
            "intentions": ["career", "money", "business"],
        },
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["intake"]["intentions"] == ["career", "money", "business"]
    assert data["intake"]["intention"] == "career"


@pytest.mark.asyncio
async def test_create_profile_legacy_intention_only(registered_client: AsyncClient) -> None:
    """POST without intentions returns intentions: ["<intention>"] via fallback."""
    resp = await registered_client.post(
        "/api/v1/profile",
        json={
            "full_name": "Legacy User",
            "birth_date": "1985-08-10",
            "intention": "health",
        },
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["intake"]["intentions"] == ["health"]


@pytest.mark.asyncio
async def test_create_profile_too_many_intentions(client: AsyncClient) -> None:
    """POST with more than 3 intentions returns 422."""
    resp = await client.post(
        "/api/v1/profile",
        json={
            "full_name": "Too Many Intents",
            "birth_date": "1990-01-01",
            "intention": "career",
            "intentions": ["career", "money", "health", "family"],
        },
    )
    assert resp.status_code == 422


# ─── POST /api/v1/profile — Create-or-update (issue #314) ─────────────


async def _seed_registered_user(
    session_factory: async_sessionmaker[AsyncSession],
    user_id: str = TEST_USER_ID,
) -> None:
    """Insert the durable users row that ``/auth/register`` creates.

    The JWT ``sub`` of a registered account IS this row's primary key, so
    every POST /profile from that account lands on an existing users row.
    """
    async with session_factory() as session:
        session.add(
            User(
                id=user_id,
                email=f"{user_id}@example.com",
                password_hash="$2b$12$fake.registered.account.hash",
                invite_code_used="BETA-INVITE",
                plan="beta",
            )
        )
        await session.commit()


@pytest.mark.asyncio
async def test_post_profile_for_registered_account_returns_200(
    client: AsyncClient,
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    """POST by an already-registered account updates instead of 500ing (#314)."""
    await _seed_registered_user(session_factory)

    resp = await client.post("/api/v1/profile", json=_VALID_PROFILE)

    assert resp.status_code == 200
    data = resp.json()
    assert data["id"] == TEST_USER_ID
    assert data["intake"]["full_name"] == "Maria Elena Vasquez"


@pytest.mark.asyncio
async def test_post_profile_preserves_account_credentials(
    client: AsyncClient,
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    """Fields outside ProfileCreateRequest survive a POST untouched."""
    await _seed_registered_user(session_factory)
    async with session_factory() as session:
        before = await session.get(User, TEST_USER_ID)
        assert before is not None
        created_at = before.created_at

    resp = await client.post("/api/v1/profile", json=_FULL_PROFILE)
    assert resp.status_code == 200

    async with session_factory() as session:
        after = await session.get(User, TEST_USER_ID)
        assert after is not None
        assert after.email == f"{TEST_USER_ID}@example.com"
        assert after.password_hash == "$2b$12$fake.registered.account.hash"
        assert after.invite_code_used == "BETA-INVITE"
        assert after.plan == "beta"
        assert after.created_at == created_at


@pytest.mark.asyncio
async def test_post_profile_is_idempotent(registered_client: AsyncClient) -> None:
    """Repeated POSTs overwrite cleanly with the same state (200 each time)."""
    first = await registered_client.post("/api/v1/profile", json=_FULL_PROFILE)
    assert first.status_code == 200

    second = await registered_client.post("/api/v1/profile", json=_FULL_PROFILE)
    assert second.status_code == 200

    assert second.json()["id"] == first.json()["id"] == TEST_USER_ID
    assert second.json()["intake"] == first.json()["intake"]


@pytest.mark.asyncio
async def test_post_profile_clears_optional_fields_not_resupplied(
    registered_client: AsyncClient,
) -> None:
    """The body is the whole profile: optional fields left out are cleared."""
    full = await registered_client.post("/api/v1/profile", json=_FULL_PROFILE)
    assert full.status_code == 200
    assert full.json()["intake"]["birth_city"] == "Mexico City"

    minimal = await registered_client.post("/api/v1/profile", json=_VALID_PROFILE)
    assert minimal.status_code == 200
    intake = minimal.json()["intake"]
    assert intake["birth_time"] is None
    assert intake["birth_city"] is None
    assert intake["assessment_responses"] is None
    assert intake["family_structure"] is None


@pytest.mark.asyncio
async def test_post_profile_keeps_other_layers(registered_client: AsyncClient) -> None:
    """Re-posting intake does not wipe the identity/healing layers."""
    create = await registered_client.post("/api/v1/profile", json=_VALID_PROFILE)
    assert create.status_code == 200
    user_id = create.json()["id"]
    await registered_client.put(
        f"/api/v1/profile/{user_id}/identity",
        json={"data": {"numerology": {"life_path": 7}}},
    )

    resp = await registered_client.post("/api/v1/profile", json=_VALID_PROFILE)

    assert resp.status_code == 200
    assert resp.json()["identity"]["numerology"]["life_path"] == 7


@pytest.mark.asyncio
async def test_post_profile_without_existing_user_returns_401_and_creates_no_row(
    client: AsyncClient,
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    """Even if auth passed before the row disappeared, POST /profile never creates a bare user."""
    resp = await client.post("/api/v1/profile", json=_VALID_PROFILE)

    assert resp.status_code == 401
    assert resp.json()["detail"] == "User not found"
    assert resp.headers.get("www-authenticate") == "Bearer"

    async with session_factory() as session:
        assert await session.get(User, TEST_USER_ID) is None
        intake_count = (
            await session.execute(
                select(func.count())
                .select_from(IntakeData)
                .where(IntakeData.user_id == TEST_USER_ID)
            )
        ).scalar_one()
        assert intake_count == 0


@pytest.mark.asyncio
async def test_post_profile_does_not_log_profile_pii(
    client: AsyncClient,
    session_factory: async_sessionmaker[AsyncSession],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Intake fields are PII — no code path on this route may log them."""
    await _seed_registered_user(session_factory)

    with caplog.at_level("DEBUG", logger="alchymine"):
        resp = await client.post("/api/v1/profile", json=_FULL_PROFILE)

    assert resp.status_code == 200
    assert "Maria Elena Vasquez" not in caplog.text
    assert "Mexico City" not in caplog.text
    assert "1992-03-15" not in caplog.text


# ─── GET /api/v1/profile/{user_id} — Read ─────────────────────────────


@pytest.mark.asyncio
async def test_get_profile_found(registered_client: AsyncClient) -> None:
    """GET returns the saved profile."""
    create_resp = await registered_client.post("/api/v1/profile", json=_VALID_PROFILE)
    assert create_resp.status_code == 200
    user_id = create_resp.json()["id"]

    resp = await registered_client.get(f"/api/v1/profile/{user_id}")
    assert resp.status_code == 200
    data = resp.json()
    assert data["id"] == user_id
    assert data["intake"]["full_name"] == "Maria Elena Vasquez"


@pytest.mark.asyncio
async def test_get_profile_not_found(client: AsyncClient) -> None:
    """GET for the authenticated user's ID when no profile exists returns 404."""
    resp = await client.get(f"/api/v1/profile/{TEST_USER_ID}")
    assert resp.status_code == 404
    assert "not found" in resp.json()["detail"].lower()


@pytest.mark.asyncio
async def test_get_profile_other_user_returns_403(client: AsyncClient) -> None:
    """GET for another user's profile ID returns 403 (IDOR protection)."""
    resp = await client.get(f"/api/v1/profile/{OTHER_USER_ID}")
    assert resp.status_code == 403
    assert resp.json()["detail"] == "Access denied"


# ─── GET /api/v1/profiles — List (admin only) ─────────────────────────


@pytest.mark.asyncio
async def test_list_profiles_non_admin_returns_403(client: AsyncClient) -> None:
    """GET /profiles by a non-admin user returns 403 (via get_current_admin)."""
    resp = await client.get("/api/v1/profiles")
    # get_current_admin looks up the user in DB — test user isn't admin,
    # so returns 401 (user not found) or 403 (not admin).
    assert resp.status_code in (401, 403)


@pytest.mark.asyncio
async def test_list_profiles_empty(admin_client: AsyncClient) -> None:
    """GET /profiles returns empty list when no profiles exist."""
    resp = await admin_client.get("/api/v1/profiles")
    assert resp.status_code == 200
    data = resp.json()
    assert data["profiles"] == []
    assert data["count"] == 0


@pytest.mark.asyncio
async def test_list_profiles_populated(
    admin_client: AsyncClient,
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    """GET /profiles returns all profiles (seeded directly to avoid PK conflicts)."""
    from datetime import date

    async with session_factory() as session:
        for i in range(3):
            await repository.create_profile(
                session,
                full_name=f"User {i}",
                birth_date=date(2000, 1, 1),
                intention="career",
                user_id=f"seed-user-{i}",
            )
        await session.commit()

    resp = await admin_client.get("/api/v1/profiles")
    assert resp.status_code == 200
    data = resp.json()
    assert data["count"] == 3
    assert len(data["profiles"]) == 3


@pytest.mark.asyncio
async def test_list_profiles_pagination(
    admin_client: AsyncClient,
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    """GET /profiles with offset and limit paginates correctly."""
    from datetime import date

    async with session_factory() as session:
        for i in range(5):
            await repository.create_profile(
                session,
                full_name=f"User {i}",
                birth_date=date(2000, 1, 1),
                intention="career",
                user_id=f"page-user-{i}",
            )
        await session.commit()

    resp = await admin_client.get("/api/v1/profiles?offset=2&limit=2")
    assert resp.status_code == 200
    data = resp.json()
    assert data["count"] == 2
    assert data["offset"] == 2
    assert data["limit"] == 2


# ─── PUT /api/v1/profile/{user_id}/{layer} — Update Layer ─────────────


@pytest.mark.asyncio
async def test_update_layer_identity(registered_client: AsyncClient) -> None:
    """PUT creates an identity layer on an existing profile."""
    create_resp = await registered_client.post("/api/v1/profile", json=_VALID_PROFILE)
    assert create_resp.status_code == 200
    user_id = create_resp.json()["id"]

    resp = await registered_client.put(
        f"/api/v1/profile/{user_id}/identity",
        json={
            "data": {
                "numerology": {"life_path": 7, "expression": 3},
                "astrology": {"sun_sign": "Pisces"},
            }
        },
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["identity"] is not None
    assert data["identity"]["numerology"]["life_path"] == 7
    assert data["identity"]["astrology"]["sun_sign"] == "Pisces"


@pytest.mark.asyncio
async def test_update_layer_healing(registered_client: AsyncClient) -> None:
    """PUT creates a healing layer on an existing profile."""
    create_resp = await registered_client.post("/api/v1/profile", json=_VALID_PROFILE)
    assert create_resp.status_code == 200
    user_id = create_resp.json()["id"]

    resp = await registered_client.put(
        f"/api/v1/profile/{user_id}/healing",
        json={
            "data": {
                "selected_modalities": [{"modality": "breathwork"}],
                "max_difficulty": "developing",
            }
        },
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["healing"] is not None
    assert data["healing"]["max_difficulty"] == "developing"


@pytest.mark.asyncio
async def test_update_layer_invalid_layer_name(registered_client: AsyncClient) -> None:
    """PUT with unknown layer name returns 422."""
    create_resp = await registered_client.post("/api/v1/profile", json=_VALID_PROFILE)
    assert create_resp.status_code == 200
    user_id = create_resp.json()["id"]

    resp = await registered_client.put(
        f"/api/v1/profile/{user_id}/nonexistent",
        json={"data": {"foo": "bar"}},
    )
    assert resp.status_code == 422
    assert "Unknown layer" in resp.json()["detail"]


@pytest.mark.asyncio
async def test_update_layer_other_user_returns_403(client: AsyncClient) -> None:
    """PUT for another user's profile returns 403 (IDOR protection)."""
    resp = await client.put(
        f"/api/v1/profile/{OTHER_USER_ID}/identity",
        json={"data": {"numerology": {"life_path": 1}}},
    )
    assert resp.status_code == 403
    assert resp.json()["detail"] == "Access denied"


@pytest.mark.asyncio
async def test_update_layer_user_not_found(client: AsyncClient) -> None:
    """PUT for the authenticated user's own ID when no profile exists returns 404."""
    resp = await client.put(
        f"/api/v1/profile/{TEST_USER_ID}/identity",
        json={"data": {"numerology": {"life_path": 1}}},
    )
    assert resp.status_code == 404
    assert "No user" in resp.json()["detail"]


# ─── DELETE /api/v1/profile/{user_id} — Delete ────────────────────────


@pytest.mark.asyncio
async def test_delete_profile_success(
    registered_client: AsyncClient,
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    """DELETE removes the profile and invalidates further token use (real auth)."""
    create_resp = await registered_client.post("/api/v1/profile", json=_VALID_PROFILE)
    assert create_resp.status_code == 200
    user_id = create_resp.json()["id"]

    resp = await registered_client.delete(f"/api/v1/profile/{user_id}")
    assert resp.status_code == 200
    assert resp.json()["detail"] == "Profile deleted"

    # With real get_current_user, the deleted account's token is now rejected (401).
    get_resp = await registered_client.get(f"/api/v1/profile/{user_id}")
    assert get_resp.status_code == 401

    async with session_factory() as session:
        assert await session.get(User, user_id) is None


@pytest.mark.asyncio
async def test_delete_profile_not_found(client: AsyncClient) -> None:
    """DELETE for the authenticated user's own ID when no profile exists returns 404."""
    resp = await client.delete(f"/api/v1/profile/{TEST_USER_ID}")
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_delete_profile_other_user_returns_403(client: AsyncClient) -> None:
    """DELETE for another user's profile returns 403 (IDOR protection)."""
    resp = await client.delete(f"/api/v1/profile/{OTHER_USER_ID}")
    assert resp.status_code == 403
    assert resp.json()["detail"] == "Access denied"


# ─── Full lifecycle ───────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_full_crud_lifecycle(
    registered_client: AsyncClient,
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    """End-to-end with real auth: save intake, read, update layers, delete."""
    # 1. Save intake on registered account
    create_resp = await registered_client.post("/api/v1/profile", json=_FULL_PROFILE)
    assert create_resp.status_code == 200
    user_id = create_resp.json()["id"]

    # 2. Read
    get_resp = await registered_client.get(f"/api/v1/profile/{user_id}")
    assert get_resp.status_code == 200
    assert get_resp.json()["intake"]["full_name"] == "Maria Elena Vasquez"

    # 3. Update identity layer
    put_resp = await registered_client.put(
        f"/api/v1/profile/{user_id}/identity",
        json={
            "data": {
                "numerology": {"life_path": 3, "expression": 6},
                "astrology": {"sun_sign": "Pisces", "moon_sign": "Scorpio"},
            }
        },
    )
    assert put_resp.status_code == 200
    assert put_resp.json()["identity"]["numerology"]["life_path"] == 3

    # 4. Update healing layer
    put_resp2 = await registered_client.put(
        f"/api/v1/profile/{user_id}/healing",
        json={
            "data": {
                "selected_modalities": [{"modality": "breathwork"}],
                "max_difficulty": "developing",
            }
        },
    )
    assert put_resp2.status_code == 200

    # 5. Delete
    del_resp = await registered_client.delete(f"/api/v1/profile/{user_id}")
    assert del_resp.status_code == 200

    # 6. Verify deleted and non-resurrectable with the same live token
    get_deleted = await registered_client.get(f"/api/v1/profile/{user_id}")
    assert get_deleted.status_code == 401
    post_deleted = await registered_client.post("/api/v1/profile", json=_VALID_PROFILE)
    assert post_deleted.status_code == 401

    async with session_factory() as session:
        assert await session.get(User, user_id) is None


# ─── Reports endpoint still works with DB ─────────────────────────────


@pytest.mark.asyncio
async def test_reports_post_with_db(client: AsyncClient, session_factory) -> None:
    """POST /reports creates a report in the database."""
    from alchymine.db.models import User

    async with session_factory() as session:
        session.add(User(id="user-1", email="registered@example.com", is_active=True))
        await session.commit()
    resp = await client.post(
        "/api/v1/reports",
        json={
            "intake": {
                "full_name": "Maria Elena Vasquez",
                "birth_date": "1992-03-15",
                "intention": "family",
            },
        },
    )
    assert resp.status_code == 202
    data = resp.json()
    assert data["status"] == "pending"
    assert "id" in data


@pytest.mark.asyncio
async def test_reports_get_not_found_with_db(client: AsyncClient) -> None:
    """GET /reports/{id} for non-existent ID returns 404."""
    resp = await client.get("/api/v1/reports/nonexistent-id")
    assert resp.status_code == 404


# ─── Account integrity with real auth (issue #319) ────────────────────


@pytest.mark.asyncio
@pytest.mark.parametrize("transport_mode", ["bearer", "cookie"])
async def test_delete_then_post_with_live_token_does_not_resurrect_user(
    client: AsyncClient,
    session_factory: async_sessionmaker[AsyncSession],
    transport_mode: str,
) -> None:
    """With real get_current_user, DELETE then POST with a live token returns 401 (#319)."""
    from alchymine.api.main import app

    await _seed_registered_user(session_factory, user_id=TEST_USER_ID)
    token = create_access_token({"sub": TEST_USER_ID, "email": f"{TEST_USER_ID}@example.com"})
    headers = {"Authorization": f"Bearer {token}"} if transport_mode == "bearer" else {}
    if transport_mode == "cookie":
        client.cookies.set("access_token", token)

    original = app.dependency_overrides.pop(get_current_user, None)
    try:
        save_resp = await client.post("/api/v1/profile", json=_VALID_PROFILE, headers=headers)
        assert save_resp.status_code == 200

        del_resp = await client.delete(f"/api/v1/profile/{TEST_USER_ID}", headers=headers)
        assert del_resp.status_code == 200

        # Still-live token must fail POST /profile and never recreate the users row.
        resurrect_resp = await client.post("/api/v1/profile", json=_VALID_PROFILE, headers=headers)
        assert resurrect_resp.status_code == 401

        get_resp = await client.get(f"/api/v1/profile/{TEST_USER_ID}", headers=headers)
        assert get_resp.status_code == 401
    finally:
        client.cookies.clear()
        if original is not None:
            app.dependency_overrides[get_current_user] = original

    async with session_factory() as session:
        assert await session.get(User, TEST_USER_ID) is None


@pytest.mark.asyncio
async def test_disabled_account_rejected_on_profile_routes(
    client: AsyncClient,
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    """With real get_current_user, a disabled account gets 403 on profile endpoints."""
    from alchymine.api.main import app

    async with session_factory() as session:
        session.add(
            User(
                id="disabled-user-319",
                email="disabled@example.com",
                is_active=False,
            )
        )
        await session.commit()

    token = create_access_token({"sub": "disabled-user-319", "email": "disabled@example.com"})
    headers = {"Authorization": f"Bearer {token}"}

    original = app.dependency_overrides.pop(get_current_user, None)
    try:
        assert (
            await client.post("/api/v1/profile", json=_VALID_PROFILE, headers=headers)
        ).status_code == 403
        assert (
            await client.get("/api/v1/profile/disabled-user-319", headers=headers)
        ).status_code == 403
        assert (
            await client.put(
                "/api/v1/profile/disabled-user-319/intake",
                json={"data": {"intention": "focus"}},
                headers=headers,
            )
        ).status_code == 403
        assert (
            await client.delete("/api/v1/profile/disabled-user-319", headers=headers)
        ).status_code == 403
    finally:
        if original is not None:
            app.dependency_overrides[get_current_user] = original


# ─── Real-auth concurrent POST/POST (#318) and DELETE/POST (#319) ─────


def _auth_kwargs(client: AsyncClient, token: str, transport_mode: str) -> dict[str, str]:
    """Attach a real access token as Bearer header or httpOnly cookie."""
    if transport_mode == "bearer":
        return {"Authorization": f"Bearer {token}"}
    client.cookies.set("access_token", token)
    return {}


@pytest.mark.asyncio
@pytest.mark.parametrize("transport_mode", ["bearer", "cookie"])
async def test_concurrent_first_time_post_profile_with_real_auth_succeeds(
    file_backed_real_auth_client: tuple[AsyncClient, async_sessionmaker[AsyncSession]],
    monkeypatch: pytest.MonkeyPatch,
    transport_mode: str,
) -> None:
    """Two overlapping first-time POST /profile calls from the same account both return 200 (#318)."""
    client, factory = file_backed_real_auth_client
    await _seed_registered_user(factory, user_id=TEST_USER_ID)
    token = create_access_token({"sub": TEST_USER_ID, "email": f"{TEST_USER_ID}@example.com"})
    headers = _auth_kwargs(client, token, transport_mode)

    orig_create = repository.create_or_update_profile
    interleaved = False
    second_status: int | None = None

    async def _racing_create(session: AsyncSession, *args: Any, **kwargs: Any) -> Any:
        nonlocal interleaved, second_status
        if not interleaved:
            orig_execute = session.execute

            async def _interleave_before_upsert(statement: Any, *a: Any, **kw: Any) -> Any:
                nonlocal interleaved, second_status
                if not interleaved and "ON CONFLICT (user_id) DO UPDATE" in str(statement):
                    interleaved = True
                    # Fire a second real HTTP POST /profile through production auth
                    # after request 1 already missed SELECT IntakeData.
                    second_resp = await client.post(
                        "/api/v1/profile",
                        json=_FULL_PROFILE,
                        headers=headers,
                    )
                    second_status = second_resp.status_code
                return await orig_execute(statement, *a, **kw)

            session.execute = _interleave_before_upsert  # type: ignore[method-assign]
        return await orig_create(session, *args, **kwargs)

    monkeypatch.setattr(repository, "create_or_update_profile", _racing_create)
    try:
        first_resp = await client.post("/api/v1/profile", json=_VALID_PROFILE, headers=headers)
    finally:
        client.cookies.clear()

    assert interleaved is True
    assert second_status == 200
    assert first_resp.status_code == 200
    body = first_resp.json()
    assert body["id"] == TEST_USER_ID
    assert body["intake"]["full_name"] == "Maria Elena Vasquez"
    # Request 1 finished second with minimal payload, so optional fields were cleared cleanly.
    assert body["intake"]["birth_city"] is None
    assert body["intake"]["birth_time"] is None

    async with factory() as verify_session:
        user_count = (
            await verify_session.execute(
                select(func.count()).select_from(User).where(User.id == TEST_USER_ID)
            )
        ).scalar_one()
        intake_count = (
            await verify_session.execute(
                select(func.count())
                .select_from(IntakeData)
                .where(IntakeData.user_id == TEST_USER_ID)
            )
        ).scalar_one()
        assert user_count == 1
        assert intake_count == 1

        stored = await verify_session.get(User, TEST_USER_ID)
        assert stored is not None
        assert stored.email == f"{TEST_USER_ID}@example.com"
        assert stored.plan == "beta"
        assert stored.invite_code_used == "BETA-INVITE"

        raw_name = (
            await verify_session.execute(
                text("SELECT full_name FROM intake_data WHERE user_id = :uid"),
                {"uid": TEST_USER_ID},
            )
        ).scalar_one()
        assert raw_name != "Maria Elena Vasquez"
        assert "Maria Elena Vasquez" not in raw_name


@pytest.mark.asyncio
@pytest.mark.parametrize("transport_mode", ["bearer", "cookie"])
async def test_concurrent_delete_after_token_validation_does_not_resurrect_user(
    file_backed_real_auth_client: tuple[AsyncClient, async_sessionmaker[AsyncSession]],
    monkeypatch: pytest.MonkeyPatch,
    transport_mode: str,
) -> None:
    """Real POST passes get_current_user, then DELETE commits before write -> 401, no bare row (#319)."""
    client, factory = file_backed_real_auth_client
    await _seed_registered_user(factory, user_id=TEST_USER_ID)
    token = create_access_token({"sub": TEST_USER_ID, "email": f"{TEST_USER_ID}@example.com"})
    headers = _auth_kwargs(client, token, transport_mode)

    orig_create = repository.create_or_update_profile
    deleted_after_auth = False
    delete_status: int | None = None

    async def _delete_after_auth(session: AsyncSession, *args: Any, **kwargs: Any) -> Any:
        nonlocal deleted_after_auth, delete_status
        if not deleted_after_auth:
            deleted_after_auth = True
            # At this point real get_current_user has ALREADY validated the token
            # and confirmed User.is_active in DB. Now a concurrent DELETE commits.
            del_resp = await client.delete(f"/api/v1/profile/{TEST_USER_ID}", headers=headers)
            delete_status = del_resp.status_code
        return await orig_create(session, *args, **kwargs)

    monkeypatch.setattr(repository, "create_or_update_profile", _delete_after_auth)
    try:
        post_resp = await client.post("/api/v1/profile", json=_VALID_PROFILE, headers=headers)
    finally:
        client.cookies.clear()

    assert deleted_after_auth is True
    assert delete_status == 200
    assert post_resp.status_code == 401
    assert post_resp.json()["detail"] == "User not found"
    assert post_resp.headers.get("www-authenticate") == "Bearer"

    async with factory() as verify_session:
        assert await verify_session.get(User, TEST_USER_ID) is None
        intake_count = (
            await verify_session.execute(
                select(func.count())
                .select_from(IntakeData)
                .where(IntakeData.user_id == TEST_USER_ID)
            )
        ).scalar_one()
        assert intake_count == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("transport_mode", ["bearer", "cookie"])
async def test_concurrent_delete_mid_intake_write_does_not_resurrect_user(
    file_backed_real_auth_client: tuple[AsyncClient, async_sessionmaker[AsyncSession]],
    monkeypatch: pytest.MonkeyPatch,
    transport_mode: str,
) -> None:
    """Real POST passes auth + user check, then DELETE commits before IntakeData upsert -> 401 (#319)."""
    client, factory = file_backed_real_auth_client
    await _seed_registered_user(factory, user_id=TEST_USER_ID)
    token = create_access_token({"sub": TEST_USER_ID, "email": f"{TEST_USER_ID}@example.com"})
    headers = _auth_kwargs(client, token, transport_mode)

    orig_create = repository.create_or_update_profile
    deleted_before_upsert = False
    delete_status: int | None = None

    async def _delete_before_upsert(session: AsyncSession, *args: Any, **kwargs: Any) -> Any:
        nonlocal deleted_before_upsert, delete_status
        if not deleted_before_upsert:
            orig_execute = session.execute

            async def _interleave(statement: Any, *a: Any, **kw: Any) -> Any:
                nonlocal deleted_before_upsert, delete_status
                if not deleted_before_upsert and "ON CONFLICT (user_id) DO UPDATE" in str(
                    statement
                ):
                    deleted_before_upsert = True
                    del_resp = await client.delete(
                        f"/api/v1/profile/{TEST_USER_ID}",
                        headers=headers,
                    )
                    delete_status = del_resp.status_code
                return await orig_execute(statement, *a, **kw)

            session.execute = _interleave  # type: ignore[method-assign]
        return await orig_create(session, *args, **kwargs)

    monkeypatch.setattr(repository, "create_or_update_profile", _delete_before_upsert)
    try:
        post_resp = await client.post("/api/v1/profile", json=_VALID_PROFILE, headers=headers)
    finally:
        client.cookies.clear()

    assert deleted_before_upsert is True
    assert delete_status == 200
    assert post_resp.status_code == 401
    assert post_resp.json()["detail"] == "User not found"

    async with factory() as verify_session:
        assert await verify_session.get(User, TEST_USER_ID) is None
        intake_count = (
            await verify_session.execute(
                select(func.count())
                .select_from(IntakeData)
                .where(IntakeData.user_id == TEST_USER_ID)
            )
        ).scalar_one()
        assert intake_count == 0
