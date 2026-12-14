"""Bootstrap the first admin user.

Operator-only, run from a trusted shell against the app database.

Promote an existing account (the documented default)::

    ADMIN_EMAIL=<email> python -m alchymine.cli.bootstrap_admin

Create the first account on an empty installation (issue #340)::

    python -m alchymine.cli.bootstrap_admin --initialize

``--initialize`` exists because public registration needs an invitation code
and only an admin can make one. It needs an interactive terminal, asks for the
email and a confirmation, and reads the password twice through ``getpass``
(never from arguments or the environment, and never echoed). It refuses unless
the ``users`` table is completely empty, disabled and email-less rows included,
and it checks that again in the same transaction as the insert while holding a
table lock, so two concurrent runs cannot both create an admin. The account is
an ordinary ``free`` account with ``is_admin`` set: no invitation, no email
sent, no paid access.

Neither mode prints the email address it acts on.
"""

from __future__ import annotations

import argparse
import asyncio
import getpass
import os
import sys
import warnings
from typing import NoReturn

from pydantic import EmailStr, TypeAdapter, ValidationError
from sqlalchemy import func, select, text, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from alchymine.api.auth import hash_password
from alchymine.db.base import get_async_engine, get_async_session_factory
from alchymine.db.encryption import EncryptionKeyError, verify_encryption_key
from alchymine.db.models import User

MIN_PASSWORD_CHARS = 12
MAX_PASSWORD_BYTES = 72  # bcrypt only reads 72 bytes; bcrypt>=5 raises past that

# The same validation RegisterRequest.email and LoginRequest.email apply, so the
# stored address is exactly what the login query will look up.
_EMAIL = TypeAdapter(EmailStr)


class Refused(Exception):
    """A safe, operator-readable reason nothing was written."""


def _fail(message: str) -> NoReturn:
    print(f"ERROR: {message}")
    sys.exit(1)


def _require_encryption_key() -> None:
    # The User row carries encrypted columns, so a bad key would surface as a
    # Fernet traceback halfway through instead of as a message the operator
    # can act on.
    try:
        verify_encryption_key()
    except EncryptionKeyError as exc:
        _fail(str(exc))


# ─── Promote an existing account (no arguments) ─────────────────────────


async def bootstrap(engine: AsyncEngine | None = None) -> None:
    """Grant admin to the active account whose email is ``ADMIN_EMAIL``."""
    _require_encryption_key()

    email = os.environ.get("ADMIN_EMAIL", "")
    if not email:
        _fail("ADMIN_EMAIL environment variable is not set.")

    bound = engine or get_async_engine()
    try:
        async with get_async_session_factory(bound)() as session, session.begin():
            row = (
                await session.execute(
                    select(User.id, User.is_active, User.is_admin).where(User.email == email)
                )
            ).one_or_none()
            if row is None:
                _fail("No account matches ADMIN_EMAIL.")
            if not row.is_active:
                _fail("The ADMIN_EMAIL account is disabled; it was not promoted.")
            if row.is_admin:
                print("The ADMIN_EMAIL account is already an admin.")
                return
            result = await session.execute(
                update(User)
                .where(User.id == row.id, User.is_active.is_(True))
                .values(is_admin=True)
            )
            if getattr(result, "rowcount", 0) != 1:
                _fail("The account changed while this ran; it was not promoted.")
        print(f"SUCCESS: The ADMIN_EMAIL account (id {row.id}) is now an admin.")
    except SQLAlchemyError as exc:
        # The type only: a database error's text can carry the bound address.
        _fail(f"database error ({type(exc).__name__}); nothing was changed.")
    finally:
        if engine is None:
            await bound.dispose()


# ─── Create the first account (--initialize) ────────────────────────────


def _is_interactive() -> bool:
    return sys.stdin.isatty() and sys.stdout.isatty()


def _hidden(prompt: str) -> str:
    # getpass falls back to an echoing read when it cannot control the
    # terminal; it warns first, so turning the warning into an error refuses
    # before a single character is read.
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        try:
            return getpass.getpass(prompt)
        except getpass.GetPassWarning:
            raise Refused("the terminal cannot hide input; nothing was read") from None


def _validate_password(password: str) -> None:
    if len(password) < MIN_PASSWORD_CHARS:
        raise Refused(f"the password must be at least {MIN_PASSWORD_CHARS} characters")
    if len(password.encode("utf-8")) > MAX_PASSWORD_BYTES:
        raise Refused(f"the password must be at most {MAX_PASSWORD_BYTES} bytes (UTF-8)")


def _prompt_credentials() -> tuple[str, str]:
    """Read and validate email, confirmation and password. Raises :class:`Refused`."""
    try:
        email = _EMAIL.validate_python(input("Email for the first admin: ").strip())
    except ValidationError:
        raise Refused("that is not a valid email address") from None
    print(f"This creates the first admin account, {email}, on this installation.")
    if input("Type 'yes' to continue: ").strip().lower() != "yes":
        raise Refused("not confirmed")
    password = _hidden(f"Password ({MIN_PASSWORD_CHARS}+ characters, not shown): ")
    _validate_password(password)
    if _hidden("Repeat the password: ") != password:
        raise Refused("the passwords do not match")
    return email, password


async def _lock_users(session: AsyncSession) -> None:
    """Serialise writers to ``users`` until this transaction ends."""
    dialect = session.get_bind().dialect.name
    if dialect == "postgresql":
        # Conflicts with itself and with the ROW EXCLUSIVE lock any INSERT
        # takes, so a second run (or a registration) waits for our commit.
        await session.execute(text("LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE"))
    elif dialect == "sqlite":
        # Must be the transaction's first statement: takes the database write
        # lock now instead of at the INSERT, so a second run waits, then sees
        # our row.
        await session.execute(text("BEGIN IMMEDIATE"))
    else:
        raise Refused(f"unsupported database dialect {dialect!r}")


async def _users_exist(session: AsyncSession) -> bool:
    return bool(await session.scalar(select(func.count()).select_from(User)))


async def _create_first_admin(engine: AsyncEngine, email: str, password_hash: str) -> str:
    """Insert the first admin in one locked transaction. Returns its id."""
    async with get_async_session_factory(engine)() as session, session.begin():
        await _lock_users(session)
        if await _users_exist(session):
            raise Refused("the installation already has an account; nothing was written")
        user = User(email=email, password_hash=password_hash, is_admin=True)
        session.add(user)
        await session.flush()
        return user.id


async def initialize(engine: AsyncEngine | None = None) -> None:
    """Create the first admin on an empty installation, interactively."""
    if not _is_interactive():
        _fail("--initialize needs an interactive terminal (for Docker: exec without -T).")
    _require_encryption_key()

    bound = engine or get_async_engine()
    try:
        # Early, read-only: don't ask for a password the run would discard.
        async with get_async_session_factory(bound)() as session:
            if await _users_exist(session):
                raise Refused("the installation already has an account; nothing was written")
        email, password = _prompt_credentials()
        password_hash = hash_password(password)  # before the lock: bcrypt is slow
        user_id = await _create_first_admin(bound, email, password_hash)
        print(f"SUCCESS: First admin created (id {user_id}). Sign in with that email.")
    except Refused as exc:
        _fail(f"Refused: {exc}.")
    except (EOFError, KeyboardInterrupt):
        print()
        _fail("Cancelled; nothing was written.")
    except SQLAlchemyError as exc:
        # The type only: a database error's text can carry the bound address.
        # On SQLite, OperationalError here usually means another run held the
        # write lock past the busy timeout.
        _fail(f"database error ({type(exc).__name__}); nothing was written. Retry once.")
    finally:
        if engine is None:
            await bound.dispose()


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(
        prog="python -m alchymine.cli.bootstrap_admin",
        description=(
            "Without arguments, grant admin to the active account named by ADMIN_EMAIL. "
            "With --initialize, create the first admin on an empty installation."
        ),
    )
    parser.add_argument(
        "--initialize",
        action="store_true",
        help="create the first admin interactively; refuses if any account exists",
    )
    args = parser.parse_args(argv)
    asyncio.run(initialize() if args.initialize else bootstrap())


if __name__ == "__main__":
    main()
