"""Report input and bodies are encrypted at rest; rows written before that still read (#342).

Real SQLite through the shared ``engine``/``session`` fixtures. Old rows are
written with raw SQL so they hold exactly what the previous code stored.
"""

from __future__ import annotations

import json

import pytest
from cryptography.fernet import Fernet, InvalidToken
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from alchymine.db import encryption
from alchymine.db.models import Report
from alchymine.db.repository import get_report, list_reports_by_user

_SELECT_RAW = text("SELECT user_input, result, html_content, pdf_data FROM reports WHERE id = :id")


@pytest.mark.asyncio
async def test_new_rows_are_ciphertext_at_rest(session: AsyncSession) -> None:
    session.add(
        Report(
            id="new",
            status="complete",
            user_input="Ada asks about her path",
            result={"name": "Ada"},
            html_content="<p>Ada</p>",
            pdf_data=b"%PDF-1.4 Ada",
        )
    )
    await session.commit()

    raw = (await session.execute(_SELECT_RAW, {"id": "new"})).one()
    for value in raw:
        stored = value if isinstance(value, bytes) else value.encode()
        assert b"Ada" not in stored
        assert b"gAAAAA" in stored  # a Fernet token, inside the unchanged column type

    session.expunge_all()
    report = await get_report(session, "new")
    assert report is not None
    assert report.user_input == "Ada asks about her path"
    assert report.result == {"name": "Ada"}
    assert await report.awaitable_attrs.html_content == "<p>Ada</p>"
    assert await report.awaitable_attrs.pdf_data == b"%PDF-1.4 Ada"


@pytest.mark.asyncio
async def test_rows_written_before_encryption_read_unchanged(session: AsyncSession) -> None:
    await session.execute(
        text(
            "INSERT INTO reports (id, report_type, status, user_input, result, html_content,"
            " pdf_data) VALUES ('old', 'full', 'complete', :ui, :res, :html, :pdf)"
        ),
        {
            "ui": "an old question",
            "res": json.dumps({"request_id": "legacy"}),
            "html": "<p>old</p>",
            "pdf": b"%PDF-1.4 old",
        },
    )
    await session.commit()

    report = await get_report(session, "old")
    assert report is not None
    assert report.user_input == "an old question"
    assert report.result == {"request_id": "legacy"}
    assert await report.awaitable_attrs.html_content == "<p>old</p>"
    assert await report.awaitable_attrs.pdf_data == b"%PDF-1.4 old"


@pytest.mark.asyncio
async def test_status_and_list_queries_never_load_the_bodies(session: AsyncSession) -> None:
    session.add(
        Report(id="body", status="complete", user_id=None, created_by_sub="u", pdf_data=b"x")
    )
    await session.commit()
    session.expunge_all()

    by_id = await get_report(session, "body")
    session.expunge_all()
    listed = await list_reports_by_user(session, "u")
    for report in (by_id, *listed):
        assert "pdf_data" not in report.__dict__
        assert "html_content" not in report.__dict__


@pytest.mark.asyncio
async def test_unreadable_ciphertext_raises_instead_of_reaching_a_caller(
    session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    session.add(Report(id="rotated", status="complete", user_input="q", result={"a": 1}))
    await session.commit()
    session.expunge_all()

    wrong_key = Fernet(Fernet.generate_key())
    monkeypatch.setattr(encryption, "_get_fernet", lambda: wrong_key)
    with pytest.raises(InvalidToken):
        await get_report(session, "rotated")
