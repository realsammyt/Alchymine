"""Add purpose_paths: a member's private, encrypted purpose path.

Revision ID: 0020
Revises: 0019
Create Date: 2026-12-13

One row per account. ``user_id`` is the primary key and the foreign key
(CASCADE), so one-path-per-user is a schema fact and deleting the account
deletes the path. ``path`` holds the whole document as Fernet ciphertext
through ``EncryptedJSON``, hence ``Text``. ``revision`` is an opaque
random token the API compares and replaces on every write.

Additive: a new table, nothing else touched. ``downgrade()`` drops it,
which destroys every saved path, so treat a merged 0020 as forward-only
in production. Guarded on the inspected table list, matching 0018, so a
replay after a partial deploy completes instead of raising.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy import inspect

revision: str = "0020"
down_revision: str | None = "0019"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    if "purpose_paths" in set(inspect(op.get_bind()).get_table_names()):
        return
    op.create_table(
        "purpose_paths",
        sa.Column(
            "user_id",
            sa.String(36),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "revision",
            sa.String(64),
            nullable=False,
            comment="opaque, fresh random token on every write",
        ),
        sa.Column("path", sa.Text(), nullable=False, comment="SENSITIVE — encrypted"),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
    )


def downgrade() -> None:
    if "purpose_paths" in set(inspect(op.get_bind()).get_table_names()):
        op.drop_table("purpose_paths")
