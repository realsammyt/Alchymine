"""Purpose path storage: one encrypted document per account, compare-and-set writes.

Every write names the revision it expects and is a single conditional
statement, so the check and the write cannot be split by a concurrent
request: a create is ``INSERT ... ON CONFLICT DO NOTHING``, a replace is
``UPDATE ... WHERE revision = :expected``, a delete is ``DELETE ... WHERE
revision = :expected``. Zero rows touched means somebody else got there
first, and the caller answers 409.

The caller always passes the authenticated user id. Nothing here takes
an owner from a request body.
"""

from __future__ import annotations

import secrets
from typing import Any, cast

from sqlalchemy import CursorResult, delete, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncSession

from alchymine.db.models import PurposePath


def _new_revision() -> str:
    # Random, not a counter: a path deleted and recreated must never
    # hand an old tab's revision back to it.
    return secrets.token_urlsafe(18)


async def _rows_touched(session: AsyncSession, statement: Any) -> int:
    result = cast("CursorResult[Any]", await session.execute(statement))
    return result.rowcount


async def get_purpose_path(session: AsyncSession, user_id: str) -> PurposePath | None:
    result = await session.execute(select(PurposePath).where(PurposePath.user_id == user_id))
    return result.scalar_one_or_none()


async def write_purpose_path(
    session: AsyncSession, user_id: str, expected: str | None, path: dict[str, Any]
) -> str | None:
    """Store *path* if the stored revision is still *expected*.

    ``expected=None`` is a create and succeeds only while no path exists.
    Returns the fresh revision, or ``None`` when the stored state did not
    match (nothing is written then).
    """
    revision = _new_revision()
    statement: Any
    if expected is None:
        dialect = session.bind.dialect.name  # type: ignore[union-attr]
        insert = pg_insert if dialect == "postgresql" else sqlite_insert
        statement = (
            insert(PurposePath)
            .values(user_id=user_id, revision=revision, path=path)
            .on_conflict_do_nothing(index_elements=["user_id"])
        )
    else:
        statement = (
            update(PurposePath)
            .where(PurposePath.user_id == user_id, PurposePath.revision == expected)
            .values(revision=revision, path=path)
            .execution_options(synchronize_session=False)
        )
    return revision if await _rows_touched(session, statement) == 1 else None


async def delete_purpose_path(session: AsyncSession, user_id: str, expected: str) -> bool:
    """Delete the path if the stored revision is still *expected*."""
    statement = (
        delete(PurposePath)
        .where(PurposePath.user_id == user_id, PurposePath.revision == expected)
        .execution_options(synchronize_session=False)
    )
    return await _rows_touched(session, statement) == 1
