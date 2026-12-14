"""bootstrap_admin CLI (issue #340): promotion and --initialize, on synthetic file SQLite.

A file (not :memory:) so two engines can race on the same database, the way
two operator shells would.
"""

from __future__ import annotations

import asyncio
import builtins
import getpass
import warnings
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker, create_async_engine

from alchymine.api.auth import hash_password, verify_password
from alchymine.api.routers.auth import LoginRequest
from alchymine.cli import bootstrap_admin
from alchymine.db.base import Base
from alchymine.db.encryption import EncryptionKeyError
from alchymine.db.models import User

PASSWORD = "synthetic-pass-123"  # noqa: S105 - 18 chars, fake


@pytest.fixture
def db_url(tmp_path: Path) -> str:
    return f"sqlite+aiosqlite:///{(tmp_path / 'bootstrap.db').as_posix()}"


@pytest.fixture
async def db(db_url: str) -> AsyncIterator[AsyncEngine]:
    eng = create_async_engine(db_url)
    async with eng.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield eng
    await eng.dispose()


async def _add_user(engine: AsyncEngine, **fields: Any) -> None:
    async with async_sessionmaker(engine)() as session:
        session.add(User(**fields))
        await session.commit()


async def _users(engine: AsyncEngine) -> list[User]:
    async with async_sessionmaker(engine)() as session:
        return list((await session.execute(select(User))).scalars())


def _no_prompt(*_: Any) -> str:
    raise AssertionError("prompted when it should have refused first")


def _terminal(
    monkeypatch: pytest.MonkeyPatch,
    answers: list[str],
    passwords: list[str] | Callable[[str], str],
) -> None:
    """Pretend to be an operator at a TTY typing *answers* then *passwords*."""
    monkeypatch.setattr(bootstrap_admin, "_is_interactive", lambda: True)
    monkeypatch.setattr(builtins, "input", lambda _prompt="": answers.pop(0))
    hidden = passwords if callable(passwords) else (lambda _prompt="": passwords.pop(0))
    monkeypatch.setattr(getpass, "getpass", hidden)


async def _refused(coro: Any, capsys: pytest.CaptureFixture[str]) -> str:
    with pytest.raises(SystemExit) as excinfo:
        await coro
    assert excinfo.value.code == 1
    return capsys.readouterr().out


# ─── --initialize ───────────────────────────────────────────────────────


async def test_initialize_creates_a_free_admin_that_login_finds(
    db: AsyncEngine, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    typed = "First.Admin@Example.COM"
    _terminal(monkeypatch, [typed, "yes"], [PASSWORD, PASSWORD])

    await bootstrap_admin.initialize(db)

    assert "SUCCESS" in capsys.readouterr().out
    [user] = await _users(db)
    assert (user.is_admin, user.is_active, user.plan, user.plan_status) == (
        True,
        True,
        "free",
        "active",
    )
    assert user.invite_code_used is None
    assert user.stripe_customer_id is None and user.trial_ends_at is None
    assert user.password_hash != PASSWORD

    # What POST /auth/login does: normalise via LoginRequest, match exactly, check bcrypt.
    login = LoginRequest(email=typed, password=PASSWORD)
    async with async_sessionmaker(db)() as session:
        found = (await session.execute(select(User).where(User.email == login.email))).scalar_one()
    assert found.id == user.id
    assert verify_password(login.password, found.password_hash or "")


async def test_initialize_needs_a_terminal(
    db: AsyncEngine, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    # pytest's captured stdin is not a TTY, so the real check runs.
    monkeypatch.setattr(builtins, "input", _no_prompt)
    monkeypatch.setattr(getpass, "getpass", _no_prompt)

    out = await _refused(bootstrap_admin.initialize(db), capsys)

    assert "interactive terminal" in out
    assert await _users(db) == []


async def test_initialize_checks_the_encryption_key_first(
    db: AsyncEngine, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def bad_key() -> None:
        raise EncryptionKeyError("synthetic key problem")

    _terminal(monkeypatch, [], _no_prompt)
    monkeypatch.setattr(builtins, "input", _no_prompt)
    monkeypatch.setattr(bootstrap_admin, "verify_encryption_key", bad_key)

    assert "synthetic key problem" in await _refused(bootstrap_admin.initialize(db), capsys)
    assert await _users(db) == []


@pytest.mark.parametrize(
    "existing",
    [
        {"email": "off@example.com", "password_hash": "x", "is_active": False},
        {},  # an email-less row (anonymous profile) still counts
    ],
    ids=["disabled-account", "anonymous-row"],
)
async def test_initialize_refuses_any_existing_row_before_prompting(
    db: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    existing: dict[str, Any],
) -> None:
    await _add_user(db, **existing)
    _terminal(monkeypatch, [], _no_prompt)
    monkeypatch.setattr(builtins, "input", _no_prompt)

    assert "already has an account" in await _refused(bootstrap_admin.initialize(db), capsys)
    [only] = await _users(db)
    assert only.is_admin is False


@pytest.mark.parametrize(
    ("answers", "passwords", "reason"),
    [
        (["not-an-email"], [], "not a valid email"),
        (["admin@example.com", "no"], [], "not confirmed"),
        (["admin@example.com", "yes"], ["short-pass"], "at least 12"),
        (["admin@example.com", "yes"], ["é" * 37], "at most 72 bytes"),  # 37 chars, 74 bytes
        (["admin@example.com", "yes"], [PASSWORD, PASSWORD + "x"], "do not match"),
    ],
    ids=["bad-email", "unconfirmed", "too-short", "over-bcrypt-limit", "mismatch"],
)
async def test_initialize_rejects_bad_input_without_writing(
    db: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    answers: list[str],
    passwords: list[str],
    reason: str,
) -> None:
    _terminal(monkeypatch, answers, passwords)

    assert reason in await _refused(bootstrap_admin.initialize(db), capsys)
    assert await _users(db) == []
    assert passwords == []  # each case stops right after the input it rejects


async def test_initialize_refuses_when_getpass_would_echo(
    db: AsyncEngine, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def echoing_getpass(_prompt: str = "") -> str:
        warnings.warn("Can not control echo on the terminal.", getpass.GetPassWarning, stacklevel=2)
        return PASSWORD

    _terminal(monkeypatch, ["admin@example.com", "yes"], echoing_getpass)

    assert "cannot hide input" in await _refused(bootstrap_admin.initialize(db), capsys)
    assert await _users(db) == []


async def test_concurrent_initializations_create_exactly_one_admin(
    db: AsyncEngine, db_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    real_exists = bootstrap_admin._users_exist

    async def slow_exists(session: Any) -> bool:
        found = await real_exists(session)
        # Widen the check-then-insert window. Without _lock_users both runs
        # count zero here and two admins are created (checked by hand).
        await asyncio.sleep(0.3)
        return found

    monkeypatch.setattr(bootstrap_admin, "_users_exist", slow_exists)
    second = create_async_engine(db_url)
    hashed = hash_password(PASSWORD)
    try:
        results = await asyncio.gather(
            bootstrap_admin._create_first_admin(db, "a@example.com", hashed),
            bootstrap_admin._create_first_admin(second, "b@example.com", hashed),
            return_exceptions=True,
        )
    finally:
        await second.dispose()

    # The loser waited for the lock and refused cleanly, not with a DB error.
    assert sorted(type(r).__name__ for r in results) == ["Refused", "str"]
    async with async_sessionmaker(db)() as session:
        assert await session.scalar(select(func.count()).select_from(User)) == 1


def test_cli_rejects_unknown_arguments(capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit) as excinfo:
        bootstrap_admin.main(["--initialize", "--password", "nope"])
    assert excinfo.value.code == 2


# ─── Promotion (no arguments) ───────────────────────────────────────────

EMAIL = "member@example.com"


async def test_promote_grants_admin_without_printing_the_email(
    db: AsyncEngine, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    await _add_user(db, email=EMAIL)
    monkeypatch.setenv("ADMIN_EMAIL", EMAIL)

    await bootstrap_admin.bootstrap(db)

    out = capsys.readouterr().out
    assert "SUCCESS" in out and EMAIL not in out
    [user] = await _users(db)
    assert user.is_admin is True


async def test_promote_reports_an_existing_admin(
    db: AsyncEngine, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    await _add_user(db, email=EMAIL, is_admin=True)
    monkeypatch.setenv("ADMIN_EMAIL", EMAIL)

    await bootstrap_admin.bootstrap(db)

    out = capsys.readouterr().out
    assert "already an admin" in out and EMAIL not in out


@pytest.mark.parametrize(
    ("stored", "reason"),
    [(None, "No account matches"), (False, "disabled")],
    ids=["missing", "disabled"],
)
async def test_promote_refuses_missing_or_disabled_accounts(
    db: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    stored: bool | None,
    reason: str,
) -> None:
    if stored is not None:
        await _add_user(db, email=EMAIL, is_active=stored)
    monkeypatch.setenv("ADMIN_EMAIL", EMAIL)

    out = await _refused(bootstrap_admin.bootstrap(db), capsys)

    assert reason in out and EMAIL not in out
    assert all(not u.is_admin for u in await _users(db))
