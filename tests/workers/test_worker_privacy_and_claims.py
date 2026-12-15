"""Focused tests for encrypted report worker privacy, atomic claims, and recovery (#342, #274).

Covers real SQLite persistence (including file-backed concurrent connections),
retry and redelivery paths, failed-dispatch and deleted-owner protection, PDF
error return-value safety, and Celery worker SQL log filtering.
"""

from __future__ import annotations

import io
import logging
import os
import threading
import time
from collections.abc import AsyncGenerator
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, patch

os.environ["CELERY_ALWAYS_EAGER"] = "true"

import pytest  # noqa: E402
import pytest_asyncio  # noqa: E402
from celery.app.trace import build_tracer  # noqa: E402
from celery.backends.base import KeyValueStoreBackend  # noqa: E402
from celery.exceptions import Retry, SoftTimeLimitExceeded  # noqa: E402
from celery.signals import after_setup_logger, after_setup_task_logger  # noqa: E402
from cryptography.fernet import Fernet  # noqa: E402
from sqlalchemy import delete, text  # noqa: E402
from sqlalchemy.exc import IntegrityError, StatementError  # noqa: E402
from sqlalchemy.ext.asyncio import (  # noqa: E402
    AsyncEngine,
    create_async_engine,
)

import alchymine.db.models  # noqa: F401,E402
import alchymine.workers.celery_app as celery_app_mod  # noqa: E402
from alchymine.api.middleware import SQLSafeLogFilter  # noqa: E402
from alchymine.config import get_settings  # noqa: E402
from alchymine.db.base import Base, get_async_session_factory  # noqa: E402
from alchymine.db.encryption import _ENV_KEY  # noqa: E402
from alchymine.db.models import Report, User  # noqa: E402
from alchymine.db.repository import create_report, get_report  # noqa: E402
from alchymine.engine.reports.pdf_renderer import PlaywrightNotAvailableError  # noqa: E402
from alchymine.workers.celery_app import celery_app  # noqa: E402
from alchymine.workers.tasks import (  # noqa: E402
    _GENERATION_FAILED,
    _PDF_ENCRYPTION_FAILED,
    _PDF_GENERATION_FAILED,
    _PDF_GENERATION_TIMED_OUT,
    _PDF_RENDERER_UNAVAILABLE,
    _PDF_STORAGE_FAILED,
    _STALE_GENERATING_SECONDS,
    _db_set_failed,
    _run_async,
    _set_task_engine,
    generate_pdf_report,
    generate_report,
)

# ── Helpers & Fixtures ───────────────────────────────────────────────────


class _FakePgUniqueViolation(Exception):
    """Synthetic asyncpg-like unique violation carrying SQLSTATE and DETAIL."""

    sqlstate = "23505"


@dataclass
class _FakeIntentResult:
    intent: str = "intelligence"
    confidence: float = 0.9
    secondary_intents: list[str] = field(default_factory=list)
    detected_keywords: list[str] = field(default_factory=lambda: ["numerology"])


@dataclass
class _FakeCoordinatorResult:
    system: str = "intelligence"
    status: str = "success"
    data: dict[str, Any] = field(default_factory=lambda: {"numerology": {"life_path": 3}})
    errors: list[str] = field(default_factory=list)
    quality_passed: bool = True


@dataclass
class _FakeOrchestratorResult:
    request_id: str = "worker-test-req"
    intent: _FakeIntentResult = field(default_factory=_FakeIntentResult)
    coordinator_results: list[_FakeCoordinatorResult] = field(
        default_factory=lambda: [_FakeCoordinatorResult()]
    )
    synthesis: dict[str, Any] | None = None
    quality_passed: bool = True


class _RecordingBackend(KeyValueStoreBackend):
    """In-memory Celery result backend to verify nothing leaks into result storage."""

    def __init__(self, app: Any) -> None:
        super().__init__(app=app)
        self.data: dict[str, Any] = {}

    def get(self, key: str) -> Any:
        return self.data.get(key)

    def mget(self, keys: list[str]) -> list[Any]:
        return [self.data.get(k) for k in keys]

    def set(self, key: str, value: Any) -> None:
        self.data[key] = value

    def delete(self, key: str) -> None:
        self.data.pop(key, None)


def _assert_canary_absent_from_logs(canary: str, caplog: pytest.LogCaptureFixture) -> None:
    """Assert *canary* never appears in caplog text or any raw LogRecord field."""
    assert canary not in caplog.text
    for record in caplog.records:
        assert canary not in record.getMessage()
        assert canary not in str(record.msg)
        if record.args:
            assert canary not in str(record.args)
        if record.exc_text:
            assert canary not in record.exc_text
        if record.exc_info and record.exc_info[1] is not None:
            assert canary not in str(record.exc_info[1])


@pytest_asyncio.fixture
async def sqlite_engine(tmp_path: Path) -> AsyncGenerator[AsyncEngine, None]:
    """File-backed SQLite engine supporting real concurrent connections."""
    db_path = tmp_path / "worker_test.db"
    eng = create_async_engine(
        f"sqlite+aiosqlite:///{db_path}",
        connect_args={"check_same_thread": False, "timeout": 15},
        echo=False,
    )
    async with eng.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    _set_task_engine(eng)
    try:
        yield eng
    finally:
        _set_task_engine(None)
        await eng.dispose()


@pytest_asyncio.fixture
async def exposed_params_engine(tmp_path: Path) -> AsyncGenerator[AsyncEngine, None]:
    """SQLite engine with hide_parameters=False to prove worker-level defense in depth."""
    db_path = tmp_path / "exposed_params.db"
    eng = create_async_engine(
        f"sqlite+aiosqlite:///{db_path}",
        connect_args={"check_same_thread": False, "timeout": 15},
        hide_parameters=False,
    )
    async with eng.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    _set_task_engine(eng)
    try:
        yield eng
    finally:
        _set_task_engine(None)
        await eng.dispose()


def _seed_user(engine: AsyncEngine, user_id: str, *, is_active: bool = True) -> None:
    async def _go() -> None:
        async with get_async_session_factory(engine)() as sess:
            sess.add(User(id=user_id, email=f"{user_id}@example.com", is_active=is_active))
            await sess.commit()

    _run_async(_go())


def _delete_user(engine: AsyncEngine, user_id: str) -> None:
    async def _go() -> None:
        async with get_async_session_factory(engine)() as sess:
            await sess.execute(delete(User).where(User.id == user_id))
            await sess.commit()

    _run_async(_go())


def _delete_report(engine: AsyncEngine, report_id: str) -> None:
    async def _go() -> None:
        async with get_async_session_factory(engine)() as sess:
            await sess.execute(delete(Report).where(Report.id == report_id))
            await sess.commit()

    _run_async(_go())


def _seed_report_row(
    engine: AsyncEngine,
    report_id: str,
    *,
    status: str = "pending",
    user_id: str | None = None,
    created_by_sub: str | None = None,
    user_input: str = "What is my path?",
    user_profile: dict[str, Any] | None = None,
    result: dict[str, Any] | None = None,
    error: str | None = None,
    updated_at: datetime | None = None,
) -> None:
    async def _go() -> None:
        async with get_async_session_factory(engine)() as sess:
            row = await create_report(
                sess,
                report_id=report_id,
                status=status,
                user_id=user_id,
                created_by_sub=created_by_sub,
                user_input=user_input,
                user_profile=user_profile
                if user_profile is not None
                else {
                    "full_name": "Ada Lovelace",
                    "intention": "career",
                    "intentions": ["career", "money"],
                },
            )
            if result is not None:
                row.result = result
            if error is not None:
                row.error = error
            if updated_at is not None:
                row.updated_at = updated_at
            await sess.commit()

    _run_async(_go())


def _fetch_report(engine: AsyncEngine, report_id: str) -> Report | None:
    async def _go() -> Report | None:
        async with get_async_session_factory(engine)() as sess:
            row = await get_report(sess, report_id)
            if row is not None:
                await sess.refresh(row)
            return row

    return _run_async(_go())


def _fetch_raw_status_error(engine: AsyncEngine, report_id: str) -> tuple[str, str | None] | None:
    async def _go() -> tuple[str, str | None] | None:
        async with get_async_session_factory(engine)() as sess:
            row = (
                await sess.execute(
                    text("SELECT status, error FROM reports WHERE id = :id"),
                    {"id": report_id},
                )
            ).one_or_none()
            return (row[0], row[1]) if row is not None else None

    return _run_async(_go())


def _trace_task(
    task_name: str,
    args: list[Any],
    *,
    retries: int = 0,
    delivery_info: dict[str, Any] | None = None,
    headers: dict[str, Any] | None = None,
) -> tuple[dict[str, Any], Any]:
    """Run a task through Celery's real non-eager tracer against an in-memory backend."""
    task = celery_app.tasks[task_name]
    backend = _RecordingBackend(celery_app)
    task.backend = backend
    request: dict[str, Any] = {"id": f"trace-{args[0]}", "retries": retries}
    if delivery_info is not None:
        request["delivery_info"] = delivery_info
    if headers is not None:
        request["headers"] = headers
    try:
        trace = build_tracer(task.name, task, app=celery_app, eager=False, propagate=False)
        retval, _info, _runtime, _state = trace(request["id"], args, {}, request)
    finally:
        task.backend = None
    return backend.data, retval


# ═══════════════════════════════════════════════════════════════════════════
# 1. Privacy: Task Logs & PDF Return Values (#342, #274)
# ═══════════════════════════════════════════════════════════════════════════


class TestWorkerLogAndReturnPrivacy:
    """User content and raw SQL/driver text must never leak via logs or return values."""

    def test_orchestrator_exception_scrubs_user_content_but_keeps_category(
        self, sqlite_engine: AsyncEngine, caplog: pytest.LogCaptureFixture
    ) -> None:
        canary = "PRIVATE_USER_QUESTION_CANARY_901"
        _seed_report_row(sqlite_engine, "priv-orch", user_input=canary)

        with (
            patch("alchymine.workers.tasks.MasterOrchestrator") as mock_orch,
            caplog.at_level(logging.INFO, logger="alchymine.workers.tasks"),
        ):
            mock_orch.return_value.process_request = AsyncMock(
                side_effect=ValueError(f"parser rejected user input: {canary}")
            )
            result = generate_report.apply(args=["priv-orch"]).get()

        assert result == {
            "error": _GENERATION_FAILED,
            "report_id": "priv-orch",
            "status": "failed",
        }
        _assert_canary_absent_from_logs(canary, caplog)
        assert "stage=orchestrator" in caplog.text
        assert "category=unexpected" in caplog.text
        assert "builtins.ValueError" in caplog.text

        row = _fetch_report(sqlite_engine, "priv-orch")
        assert row is not None
        assert row.status == "failed"
        assert row.error == _GENERATION_FAILED

    def test_pre_encryption_statement_error_never_leaks_plaintext_even_with_hide_params_false(
        self,
        exposed_params_engine: AsyncEngine,
        monkeypatch: pytest.MonkeyPatch,
        caplog: pytest.LogCaptureFixture,
    ) -> None:
        """Real SQLAlchemy StatementError during encrypted write stays redacted."""
        canary = "PRE_ENCRYPT_REPORT_CANARY_902"
        _seed_report_row(exposed_params_engine, "priv-stmt", user_input="seed")

        with (
            patch("alchymine.workers.tasks.MasterOrchestrator") as mock_orch,
            patch(
                "alchymine.db.encryption.encrypt_value",
                side_effect=ValueError(f"encrypt exploded on {canary}"),
            ),
            caplog.at_level(logging.INFO, logger="alchymine.workers.tasks"),
        ):
            fake_res = _FakeOrchestratorResult(
                coordinator_results=[
                    _FakeCoordinatorResult(data={"secret_note": canary}),
                ]
            )
            mock_orch.return_value.process_request = AsyncMock(return_value=fake_res)
            with patch("alchymine.llm.narrative.NarrativeGenerator") as mock_ng:
                mock_ng.return_value.generate_all = AsyncMock(return_value={})
                result = generate_report.apply(args=["priv-stmt"]).get()

        assert result["status"] == "failed"
        assert result["error"] == _GENERATION_FAILED
        assert canary not in str(result)
        _assert_canary_absent_from_logs(canary, caplog)
        assert "[parameters:" not in caplog.text
        assert "sqlalchemy.exc.StatementError" in caplog.text
        assert "SQL details redacted" in caplog.text

        raw = _fetch_raw_status_error(exposed_params_engine, "priv-stmt")
        assert raw == ("failed", _GENERATION_FAILED)

    def test_unreadable_ciphertext_marks_failed_without_stranding_or_leaking(
        self,
        sqlite_engine: AsyncEngine,
        monkeypatch: pytest.MonkeyPatch,
        caplog: pytest.LogCaptureFixture,
    ) -> None:
        """Wrong-key ciphertext triggers InvalidToken on load, yet Core UPDATE marks failed."""
        canary = "ROTATED_KEY_SECRET_CANARY_903"
        _seed_report_row(sqlite_engine, "priv-rotated", user_input=canary)

        # Rotate key so reading encrypted columns raises InvalidToken.
        monkeypatch.setenv(_ENV_KEY, Fernet.generate_key().decode())
        get_settings.cache_clear()

        with (
            patch("alchymine.workers.tasks.MasterOrchestrator") as mock_orch,
            caplog.at_level(logging.INFO, logger="alchymine.workers.tasks"),
        ):
            result = generate_report.apply(args=["priv-rotated"]).get()

        mock_orch.assert_not_called()
        assert result == {
            "error": _GENERATION_FAILED,
            "report_id": "priv-rotated",
            "status": "failed",
        }
        _assert_canary_absent_from_logs(canary, caplog)
        assert "stage=load_report" in caplog.text
        assert "category=encryption" in caplog.text
        assert "cryptography.fernet.InvalidToken" in caplog.text

        # Row must be cleanly failed (never stranded in pending/generating).
        assert _fetch_raw_status_error(sqlite_engine, "priv-rotated") == (
            "failed",
            _GENERATION_FAILED,
        )

    def test_transient_retry_and_exhaustion_never_leak_broker_or_user_text(
        self, sqlite_engine: AsyncEngine, caplog: pytest.LogCaptureFixture
    ) -> None:
        dsn_canary = "hunter2_redis_canary_904"
        user_canary = "USER_TRANSIENT_CANARY_904"
        _seed_report_row(sqlite_engine, "priv-trans", user_input=user_canary)

        with (
            patch("alchymine.workers.tasks.MasterOrchestrator") as mock_orch,
            caplog.at_level(logging.INFO),
        ):
            mock_orch.return_value.process_request = AsyncMock(
                side_effect=ConnectionError(
                    f"redis://:{dsn_canary}@redis:6379 failed for {user_canary}"
                )
            )
            with pytest.raises(Retry) as retry_exc:
                generate_report.apply(args=["priv-trans"]).get()

            assert dsn_canary not in str(retry_exc.value)
            assert user_canary not in str(retry_exc.value)
            assert _fetch_raw_status_error(sqlite_engine, "priv-trans") == ("generating", None)

            # Final attempt through non-eager Celery tracer (exercises celery.app.trace logs).
            backend_data, _ = _trace_task(generate_report.name, ["priv-trans"], retries=3)
            assert backend_data == {}

        _assert_canary_absent_from_logs(dsn_canary, caplog)
        _assert_canary_absent_from_logs(user_canary, caplog)
        assert "category=transient_io" in caplog.text
        assert "builtins.ConnectionError" in caplog.text
        assert _fetch_raw_status_error(sqlite_engine, "priv-trans") == (
            "failed",
            _GENERATION_FAILED,
        )

    def test_non_fatal_substep_errors_never_leak_postgres_detail_or_broker_url(
        self, sqlite_engine: AsyncEngine, caplog: pytest.LogCaptureFixture
    ) -> None:
        _seed_user(sqlite_engine, "u-nonfatal")
        _seed_report_row(
            sqlite_engine,
            "priv-nonfatal",
            user_id="u-nonfatal",
            created_by_sub="u-nonfatal",
        )
        canaries = [
            "PROFILE_SUMMARY_CANARY_905",
            "NARRATIVE_PROMPT_CANARY_906",
            "FILTER_TEXT_CANARY_907",
            "PG_WEALTH_DETAIL_CANARY_908",
            "REDIS_PDF_SECRET_CANARY_909",
        ]
        pg_orig = _FakePgUniqueViolation(f"DETAIL:  Key (wealth)=({canaries[3]}) already exists.")
        pg_err = IntegrityError(
            "INSERT INTO wealth_profiles (wealth_archetype) VALUES ($1)",
            (canaries[3],),
            pg_orig,
            hide_parameters=False,
        )

        with (
            patch("alchymine.workers.tasks.MasterOrchestrator") as mock_orch,
            patch(
                "alchymine.agents.orchestrator.synthesis.transform_to_profile_summary",
                side_effect=ValueError(f"bad profile: {canaries[0]}"),
            ),
            patch("alchymine.llm.narrative.NarrativeGenerator") as mock_ng,
            patch(
                "alchymine.workers.tasks._filter_narratives",
                side_effect=RuntimeError(f"filter saw {canaries[2]}"),
            ),
            patch(
                "alchymine.workers.tasks.repository.update_layer",
                new_callable=AsyncMock,
                side_effect=pg_err,
            ),
            patch.object(
                generate_pdf_report,
                "delay",
                side_effect=RuntimeError(f"redis://:{canaries[4]}@redis:6379 refused"),
            ),
            caplog.at_level(logging.WARNING, logger="alchymine.workers.tasks"),
        ):
            mock_orch.return_value.process_request = AsyncMock(
                return_value=_FakeOrchestratorResult()
            )
            mock_ng.return_value.generate_all = AsyncMock(
                side_effect=RuntimeError(f"LLM failed on {canaries[1]}")
            )
            result = generate_report.apply(args=["priv-nonfatal"]).get()

        assert result == {"report_id": "priv-nonfatal", "status": "complete"}
        for canary in canaries:
            _assert_canary_absent_from_logs(canary, caplog)
        assert "DETAIL:" not in caplog.text
        assert "sqlstate=23505" in caplog.text
        assert "sqlalchemy.exc.IntegrityError" in caplog.text

    def test_pdf_error_return_values_and_logs_never_leak_html_or_sql(
        self, sqlite_engine: AsyncEngine, caplog: pytest.LogCaptureFixture
    ) -> None:
        html_canary = "SECRET_RENDERED_HTML_CANARY_910"
        path_canary = "/private/path/SECRET_PW_CANARY_911"
        sql_canary = "SECRET_PDF_SQL_CANARY_912"
        dsn_canary = "SECRET_PDF_DSN_CANARY_913"

        _seed_report_row(
            sqlite_engine,
            "pdf-priv",
            status="complete",
            result={"request_id": "r-pdf", "coordinator_results": []},
        )

        with caplog.at_level(logging.INFO):
            # 1. Generic Playwright crash quoting rendered HTML -> safe message + clean trace log
            with patch("alchymine.engine.reports.pdf_renderer.PDFRenderer") as mock_pdf:
                mock_pdf.return_value.render_pdf = AsyncMock(
                    side_effect=RuntimeError(f"Chromium failed on <h1>{html_canary}</h1>")
                )
                backend_data, retval = _trace_task(generate_pdf_report.name, ["pdf-priv"])
            assert backend_data == {}
            assert retval == {
                "report_id": "pdf-priv",
                "status": "failed",
                "error": _PDF_GENERATION_FAILED,
            }

            # 2. PlaywrightNotAvailableError -> fixed "not installed" category, never raw message
            with patch("alchymine.engine.reports.pdf_renderer.PDFRenderer") as mock_pdf:
                mock_pdf.return_value.render_pdf = AsyncMock(
                    side_effect=PlaywrightNotAvailableError(f"missing browser at {path_canary}")
                )
                _, retval = _trace_task(generate_pdf_report.name, ["pdf-priv"])
            assert retval == {
                "report_id": "pdf-priv",
                "status": "failed",
                "error": _PDF_RENDERER_UNAVAILABLE,
            }
            assert "not installed" in retval["error"].lower()

            # 3. SQLAlchemy StatementError during _db_store_pdf -> safe database category
            stmt_orig = ValueError(f"bind error {sql_canary}")
            stmt_err = StatementError(
                f"(builtins.ValueError) {sql_canary}",
                "UPDATE reports SET pdf_data = ? WHERE id = ?",
                {"pdf_data": sql_canary},
                stmt_orig,
                hide_parameters=False,
            )
            with (
                patch("alchymine.engine.reports.pdf_renderer.PDFRenderer") as mock_pdf,
                patch(
                    "alchymine.workers.tasks._db_store_pdf",
                    new_callable=AsyncMock,
                    side_effect=stmt_err,
                ),
            ):
                mock_pdf.return_value.render_pdf = AsyncMock(return_value=b"%PDF-1.4 ok")
                _, retval = _trace_task(generate_pdf_report.name, ["pdf-priv"])
            assert retval == {
                "report_id": "pdf-priv",
                "status": "failed",
                "error": _PDF_STORAGE_FAILED,
            }

            # 4. SoftTimeLimitExceeded -> safe timeout category
            with patch("alchymine.engine.reports.pdf_renderer.PDFRenderer") as mock_pdf:
                mock_pdf.return_value.render_pdf = AsyncMock(
                    side_effect=SoftTimeLimitExceeded(html_canary)
                )
                _, retval = _trace_task(generate_pdf_report.name, ["pdf-priv"])
            assert retval == {
                "report_id": "pdf-priv",
                "status": "failed",
                "error": _PDF_GENERATION_TIMED_OUT,
            }

            # 5. Transient ConnectionError -> sanitized Retry with no DSN secret
            with patch("alchymine.engine.reports.pdf_renderer.PDFRenderer") as mock_pdf:
                mock_pdf.return_value.render_pdf = AsyncMock(
                    side_effect=ConnectionError(f"redis://:{dsn_canary}@redis:6379")
                )
                with pytest.raises(Retry) as pdf_retry:
                    generate_pdf_report.apply(args=["pdf-priv"]).get()
            assert dsn_canary not in str(pdf_retry.value)

        for secret in (html_canary, path_canary, sql_canary, dsn_canary):
            _assert_canary_absent_from_logs(secret, caplog)
        assert "[parameters:" not in caplog.text
        assert "category=pdf_unavailable" in caplog.text
        assert "category=database" in caplog.text
        assert "category=timeout" in caplog.text
        assert "category=transient_io" in caplog.text

    def test_pdf_load_decryption_error_is_caught_and_sanitized(
        self,
        sqlite_engine: AsyncEngine,
        monkeypatch: pytest.MonkeyPatch,
        caplog: pytest.LogCaptureFixture,
    ) -> None:
        _seed_report_row(
            sqlite_engine,
            "pdf-enc",
            status="complete",
            result={"request_id": "r-enc", "secret": "PDF_DECRYPT_CANARY_914"},
        )
        monkeypatch.setenv(_ENV_KEY, Fernet.generate_key().decode())
        get_settings.cache_clear()

        with caplog.at_level(logging.INFO, logger="alchymine.workers.tasks"):
            res = generate_pdf_report.apply(args=["pdf-enc"]).get()

        assert res == {
            "report_id": "pdf-enc",
            "status": "failed",
            "error": _PDF_ENCRYPTION_FAILED,
        }
        _assert_canary_absent_from_logs("PDF_DECRYPT_CANARY_914", caplog)
        assert "category=encryption" in caplog.text

    def test_pdf_task_persists_encrypted_bytes_on_real_sqlite(
        self, sqlite_engine: AsyncEngine
    ) -> None:
        pdf_payload = b"%PDF-1.4 PRIVATE_PDF_BODY_915"
        _seed_report_row(
            sqlite_engine,
            "pdf-real-store",
            status="complete",
            result={"request_id": "r-store", "coordinator_results": []},
        )
        with patch("alchymine.engine.reports.pdf_renderer.PDFRenderer") as mock_pdf:
            mock_pdf.return_value.render_pdf = AsyncMock(return_value=pdf_payload)
            res = generate_pdf_report.apply(args=["pdf-real-store"]).get()

        assert res == {
            "report_id": "pdf-real-store",
            "status": "complete",
            "size_bytes": len(pdf_payload),
        }

        async def _verify_raw_and_orm() -> None:
            async with get_async_session_factory(sqlite_engine)() as sess:
                raw_pdf = (
                    await sess.execute(
                        text("SELECT pdf_data FROM reports WHERE id = :id"),
                        {"id": "pdf-real-store"},
                    )
                ).scalar_one()
                assert isinstance(raw_pdf, bytes)
                assert b"PRIVATE_PDF_BODY_915" not in raw_pdf
                assert raw_pdf.startswith(b"gAAAAA")

                row = await get_report(sess, "pdf-real-store")
                assert row is not None
                assert await row.awaitable_attrs.pdf_data == pdf_payload

        _run_async(_verify_raw_and_orm())

    def test_celery_worker_log_signals_install_sql_safe_filter_idempotently(self) -> None:
        """Celery worker/task logger setup scrubs SQL errors propagated from child loggers."""
        assert celery_app_mod._install_worker_log_filter is not None
        canary = "CELERY_WORKER_FILTER_CANARY_916"
        stream = io.StringIO()
        parent_name = "alchymine.test.celery_worker_parent"
        child_name = f"{parent_name}.child"

        parent_logger = logging.getLogger(parent_name)
        parent_logger.propagate = False
        parent_logger.setLevel(logging.INFO)
        handler = logging.StreamHandler(stream)
        parent_logger.addHandler(handler)
        child_logger = logging.getLogger(child_name)
        child_logger.setLevel(logging.INFO)

        try:
            # Fire both signals twice to verify idempotency (no duplicate filters).
            after_setup_logger.send(sender=None, logger=parent_logger)
            after_setup_task_logger.send(sender=None, logger=parent_logger)
            after_setup_logger.send(sender=None, logger=parent_logger)

            handler_sql_filters = [f for f in handler.filters if isinstance(f, SQLSafeLogFilter)]
            assert len(handler_sql_filters) == 1

            try:
                orig = _FakePgUniqueViolation(f"DETAIL:  Key (note)=({canary}) already exists.")
                raise StatementError(
                    f"(ValueError) {canary}",
                    "UPDATE reports SET user_input = ? WHERE id = ?",
                    {"user_input": canary},
                    orig,
                    hide_parameters=False,
                ) from orig
            except StatementError:
                child_logger.exception("Direct SQL failure from worker child logger")
        finally:
            parent_logger.removeHandler(handler)
            parent_logger.filters.clear()

        output = stream.getvalue()
        assert canary not in output
        assert "[parameters:" not in output
        assert "DETAIL:" not in output
        assert "sqlalchemy.exc.StatementError" in output
        assert "sql_op=UPDATE reports" in output


# ═══════════════════════════════════════════════════════════════════════════
# 2. Atomic Claim, Concurrency, Retries, Crash Redelivery, Failed & Owner
# ═══════════════════════════════════════════════════════════════════════════


class TestIdOnlyAtomicClaimAndLifecycle:
    """Atomic pending->generating claim prevents duplicate paid work without stranding."""

    def test_concurrent_deliveries_of_one_id_only_job_execute_paid_work_once(
        self, sqlite_engine: AsyncEngine
    ) -> None:
        _seed_user(sqlite_engine, "u-race")
        _seed_report_row(
            sqlite_engine,
            "race-1",
            status="pending",
            user_id="u-race",
            created_by_sub="u-race",
            user_input="PRIVATE_RACE_CANARY_920",
        )

        barrier = threading.Barrier(2, timeout=5)
        orch_calls = 0
        narr_calls = 0
        lock = threading.Lock()
        results: list[dict[str, Any]] = []
        errors: list[BaseException] = []

        async def _slow_process(*_args: Any, **_kwargs: Any) -> _FakeOrchestratorResult:
            nonlocal orch_calls
            with lock:
                orch_calls += 1
            time.sleep(0.15)
            return _FakeOrchestratorResult()

        class _CountingGenerator:
            async def generate_all(self, systems: list[str], engine_data: dict[str, Any]) -> dict:
                nonlocal narr_calls
                with lock:
                    narr_calls += 1
                return {}

        def _worker() -> None:
            try:
                barrier.wait()
                res = generate_report.apply(args=["race-1"]).get()
                with lock:
                    results.append(res)
            except BaseException as exc:  # pragma: no cover - surfaced below
                with lock:
                    errors.append(exc)

        with (
            patch("alchymine.workers.tasks.MasterOrchestrator") as mock_orch,
            patch("alchymine.llm.narrative.NarrativeGenerator", _CountingGenerator),
            patch.object(generate_pdf_report, "delay") as mock_pdf,
        ):
            mock_orch.return_value.process_request = AsyncMock(side_effect=_slow_process)
            t1 = threading.Thread(target=_worker)
            t2 = threading.Thread(target=_worker)
            t1.start()
            t2.start()
            t1.join(timeout=10)
            t2.join(timeout=10)

        assert not errors
        assert len(results) == 2
        assert orch_calls == 1
        assert narr_calls == 1
        mock_pdf.assert_called_once_with("race-1")
        statuses = sorted(r["status"] for r in results)
        assert statuses in (["complete", "generating"], ["complete", "complete"])

        # Final row is complete and encrypted at rest.
        final_row = _fetch_report(sqlite_engine, "race-1")
        assert final_row is not None
        assert final_row.status == "complete"
        assert final_row.result is not None
        assert final_row.result["request_id"] == "worker-test-req"

        async def _check_encrypted_result() -> None:
            async with get_async_session_factory(sqlite_engine)() as sess:
                raw_res = (
                    await sess.execute(
                        text("SELECT result FROM reports WHERE id = :id"), {"id": "race-1"}
                    )
                ).scalar_one()
                assert "worker-test-req" not in str(raw_res)
                assert "gAAAAA" in str(raw_res)

        _run_async(_check_encrypted_result())

    def test_duplicate_fresh_delivery_while_generating_skips_without_paid_work(
        self, sqlite_engine: AsyncEngine
    ) -> None:
        _seed_user(sqlite_engine, "u-dup")
        _seed_report_row(
            sqlite_engine,
            "dup-gen",
            status="generating",
            user_id="u-dup",
            created_by_sub="u-dup",
            updated_at=datetime.now(UTC),
        )

        with (
            patch("alchymine.workers.tasks.MasterOrchestrator") as mock_orch,
            patch("alchymine.llm.narrative.NarrativeGenerator") as mock_ng,
        ):
            res = generate_report.apply(args=["dup-gen"]).get()

        mock_orch.assert_not_called()
        mock_ng.assert_not_called()
        assert res == {"report_id": "dup-gen", "status": "generating"}
        assert _fetch_raw_status_error(sqlite_engine, "dup-gen") == ("generating", None)

    @pytest.mark.parametrize(
        ("retries", "delivery_info"),
        [
            (0, None),
            (1, None),
            (0, {"redelivered": True}),
        ],
    )
    def test_already_failed_dispatch_never_runs_or_overwrites_error(
        self,
        sqlite_engine: AsyncEngine,
        retries: int,
        delivery_info: dict[str, Any] | None,
    ) -> None:
        dispatch_err = "Report generation could not be started. Please try again in a moment."
        _seed_user(sqlite_engine, "u-failed")
        _seed_report_row(
            sqlite_engine,
            "failed-dispatch",
            status="failed",
            user_id="u-failed",
            created_by_sub="u-failed",
            error=dispatch_err,
        )

        with (
            patch("alchymine.workers.tasks.MasterOrchestrator") as mock_orch,
            patch("alchymine.llm.narrative.NarrativeGenerator") as mock_ng,
        ):
            _, retval = _trace_task(
                generate_report.name,
                ["failed-dispatch"],
                retries=retries,
                delivery_info=delivery_info,
            )

        mock_orch.assert_not_called()
        mock_ng.assert_not_called()
        assert retval == {"report_id": "failed-dispatch", "status": "failed"}
        assert _fetch_raw_status_error(sqlite_engine, "failed-dispatch") == (
            "failed",
            dispatch_err,
        )

    def test_id_only_transient_retry_resumes_generating_and_completes(
        self, sqlite_engine: AsyncEngine
    ) -> None:
        _seed_user(sqlite_engine, "u-retry")
        _seed_report_row(
            sqlite_engine,
            "id-retry-ok",
            status="pending",
            user_id="u-retry",
            created_by_sub="u-retry",
        )

        with (
            patch("alchymine.workers.tasks.MasterOrchestrator") as mock_orch,
            patch("alchymine.llm.narrative.NarrativeGenerator") as mock_ng,
            patch.object(generate_pdf_report, "delay") as mock_pdf,
        ):
            mock_ng.return_value.generate_all = AsyncMock(return_value={})

            # Attempt 0: claims pending->generating, then hits transient ConnectionError
            mock_orch.return_value.process_request = AsyncMock(
                side_effect=ConnectionError("upstream blip")
            )
            with pytest.raises(Retry):
                generate_report.apply(args=["id-retry-ok"]).get()
            assert _fetch_raw_status_error(sqlite_engine, "id-retry-ok") == ("generating", None)

            # Attempt 1 (retries=1): resumes generating and completes
            mock_orch.return_value.process_request = AsyncMock(
                return_value=_FakeOrchestratorResult()
            )
            res = generate_report.apply(args=["id-retry-ok"], retries=1).get()

        assert res == {"report_id": "id-retry-ok", "status": "complete"}
        assert _fetch_raw_status_error(sqlite_engine, "id-retry-ok") == ("complete", None)
        mock_ng.return_value.generate_all.assert_awaited_once()
        mock_pdf.assert_called_once_with("id-retry-ok")

    def test_id_only_retry_exhaustion_marks_pending_or_generating_failed(
        self, sqlite_engine: AsyncEngine
    ) -> None:
        _seed_report_row(sqlite_engine, "id-retry-exhausted", status="generating")
        with patch("alchymine.workers.tasks.MasterOrchestrator") as mock_orch:
            mock_orch.return_value.process_request = AsyncMock(
                side_effect=TimeoutError("still timed out")
            )
            with pytest.raises(TimeoutError):
                generate_report.apply(args=["id-retry-exhausted"], retries=3).get()

        assert _fetch_raw_status_error(sqlite_engine, "id-retry-exhausted") == (
            "failed",
            _GENERATION_FAILED,
        )

    @pytest.mark.parametrize("use_header", [False, True])
    def test_crash_broker_redelivery_recovers_fresh_generating_row(
        self, sqlite_engine: AsyncEngine, use_header: bool
    ) -> None:
        """Worker crash/shutdown restores message with redelivered=True; row recovers."""
        report_id = f"crash-redeliver-{int(use_header)}"
        _seed_user(sqlite_engine, f"u-redel-{int(use_header)}")
        # Simulate default server_default timestamp (no microseconds in SQLite) as worst case.
        _seed_report_row(
            sqlite_engine,
            report_id,
            status="generating",
            user_id=f"u-redel-{int(use_header)}",
            created_by_sub=f"u-redel-{int(use_header)}",
        )

        with (
            patch("alchymine.workers.tasks.MasterOrchestrator") as mock_orch,
            patch("alchymine.llm.narrative.NarrativeGenerator") as mock_ng,
            patch.object(generate_pdf_report, "delay"),
        ):
            mock_orch.return_value.process_request = AsyncMock(
                return_value=_FakeOrchestratorResult()
            )
            mock_ng.return_value.generate_all = AsyncMock(return_value={})
            _, retval = _trace_task(
                generate_report.name,
                [report_id],
                retries=0,
                delivery_info=None if use_header else {"redelivered": True},
                headers={"redelivered": True} if use_header else None,
            )

        assert retval == {"report_id": report_id, "status": "complete"}
        assert _fetch_raw_status_error(sqlite_engine, report_id) == ("complete", None)

    def test_concurrent_stale_generating_reclaims_only_execute_paid_work_once(
        self, sqlite_engine: AsyncEngine
    ) -> None:
        """Two concurrent deliveries racing to reclaim one stale generating row execute once."""
        _seed_user(sqlite_engine, "u-stale-race")
        _seed_report_row(
            sqlite_engine,
            "stale-race-1",
            status="generating",
            user_id="u-stale-race",
            created_by_sub="u-stale-race",
            updated_at=datetime.now(UTC) - timedelta(seconds=_STALE_GENERATING_SECONDS + 30),
        )

        barrier = threading.Barrier(2, timeout=5)
        orch_calls = 0
        narr_calls = 0
        lock = threading.Lock()
        retvals: list[Any] = []
        errors: list[BaseException] = []

        async def _slow_process(*_args: Any, **_kwargs: Any) -> _FakeOrchestratorResult:
            nonlocal orch_calls
            with lock:
                orch_calls += 1
            time.sleep(0.15)
            return _FakeOrchestratorResult()

        class _CountingGenerator:
            async def generate_all(self, systems: list[str], engine_data: dict[str, Any]) -> dict:
                nonlocal narr_calls
                with lock:
                    narr_calls += 1
                return {}

        def _worker() -> None:
            try:
                barrier.wait()
                rv = generate_report.apply(args=["stale-race-1"]).get()
                with lock:
                    retvals.append(rv)
            except BaseException as exc:  # pragma: no cover - surfaced below
                with lock:
                    errors.append(exc)

        with (
            patch("alchymine.workers.tasks.MasterOrchestrator") as mock_orch,
            patch("alchymine.llm.narrative.NarrativeGenerator", _CountingGenerator),
            patch.object(generate_pdf_report, "delay") as mock_pdf,
        ):
            mock_orch.return_value.process_request = AsyncMock(side_effect=_slow_process)
            t1 = threading.Thread(target=_worker)
            t2 = threading.Thread(target=_worker)
            t1.start()
            t2.start()
            t1.join(timeout=10)
            t2.join(timeout=10)

        assert not errors
        assert len(retvals) == 2
        assert orch_calls == 1
        assert narr_calls == 1
        mock_pdf.assert_called_once_with("stale-race-1")
        assert _fetch_raw_status_error(sqlite_engine, "stale-race-1") == ("complete", None)

    def test_stale_generating_row_reclaims_without_redelivery_flag(
        self, sqlite_engine: AsyncEngine
    ) -> None:
        _seed_user(sqlite_engine, "u-stale")
        stale_ts = datetime.now(UTC) - timedelta(seconds=_STALE_GENERATING_SECONDS + 30)
        _seed_report_row(
            sqlite_engine,
            "stale-gen",
            status="generating",
            user_id="u-stale",
            created_by_sub="u-stale",
            updated_at=stale_ts,
        )

        with (
            patch("alchymine.workers.tasks.MasterOrchestrator") as mock_orch,
            patch("alchymine.llm.narrative.NarrativeGenerator") as mock_ng,
            patch.object(generate_pdf_report, "delay"),
        ):
            mock_orch.return_value.process_request = AsyncMock(
                return_value=_FakeOrchestratorResult()
            )
            mock_ng.return_value.generate_all = AsyncMock(return_value={})
            res = generate_report.apply(args=["stale-gen"]).get()

        assert res == {"report_id": "stale-gen", "status": "complete"}
        assert _fetch_raw_status_error(sqlite_engine, "stale-gen") == ("complete", None)

    def test_deleted_owner_postgres_set_null_shape_makes_zero_paid_calls(
        self, sqlite_engine: AsyncEngine
    ) -> None:
        """Postgres ON DELETE SET NULL clears user_id while keeping created_by_sub."""
        _seed_report_row(
            sqlite_engine,
            "deleted-owner-pg",
            status="pending",
            user_id=None,
            created_by_sub="ghost-owner-pg",
        )

        with (
            patch("alchymine.workers.tasks.MasterOrchestrator") as mock_orch,
            patch("alchymine.llm.narrative.NarrativeGenerator") as mock_ng,
            patch.object(generate_pdf_report, "delay") as mock_pdf,
        ):
            mock_orch.return_value.process_request = AsyncMock(
                return_value=_FakeOrchestratorResult()
            )
            res = generate_report.apply(args=["deleted-owner-pg"]).get()

        mock_ng.assert_not_called()
        mock_pdf.assert_not_called()
        # Not stranded in pending/generating; deterministic result stored cleanly.
        assert res == {"report_id": "deleted-owner-pg", "status": "complete"}
        assert _fetch_raw_status_error(sqlite_engine, "deleted-owner-pg") == ("complete", None)

    def test_deleted_owner_sqlite_dangling_user_id_makes_zero_paid_calls(
        self, sqlite_engine: AsyncEngine
    ) -> None:
        """SQLite without FK cascade leaves user_id populated after deleting users row."""
        _seed_user(sqlite_engine, "u-gone")
        _seed_report_row(
            sqlite_engine,
            "deleted-owner-sqlite",
            status="pending",
            user_id="u-gone",
            created_by_sub="u-gone",
        )
        _delete_user(sqlite_engine, "u-gone")

        with (
            patch("alchymine.workers.tasks.MasterOrchestrator") as mock_orch,
            patch("alchymine.llm.narrative.NarrativeGenerator") as mock_ng,
            patch("alchymine.workers.tasks._db_populate_profiles") as mock_pop,
            patch.object(generate_pdf_report, "delay") as mock_pdf,
        ):
            mock_orch.return_value.process_request = AsyncMock(
                return_value=_FakeOrchestratorResult()
            )
            res = generate_report.apply(args=["deleted-owner-sqlite"]).get()

        mock_ng.assert_not_called()
        mock_pop.assert_not_called()
        mock_pdf.assert_not_called()
        assert res == {"report_id": "deleted-owner-sqlite", "status": "complete"}

    def test_disabled_owner_makes_zero_paid_calls(self, sqlite_engine: AsyncEngine) -> None:
        _seed_user(sqlite_engine, "u-disabled", is_active=False)
        _seed_report_row(
            sqlite_engine,
            "disabled-owner",
            status="pending",
            user_id="u-disabled",
            created_by_sub="u-disabled",
        )

        with (
            patch("alchymine.workers.tasks.MasterOrchestrator") as mock_orch,
            patch("alchymine.llm.narrative.NarrativeGenerator") as mock_ng,
            patch.object(generate_pdf_report, "delay") as mock_pdf,
        ):
            mock_orch.return_value.process_request = AsyncMock(
                return_value=_FakeOrchestratorResult()
            )
            res = generate_report.apply(args=["disabled-owner"]).get()

        mock_ng.assert_not_called()
        mock_pdf.assert_not_called()
        assert res == {"report_id": "disabled-owner", "status": "complete"}

    def test_owner_deleted_mid_orchestrator_makes_zero_paid_calls(
        self, sqlite_engine: AsyncEngine
    ) -> None:
        _seed_user(sqlite_engine, "u-midflight")
        _seed_report_row(
            sqlite_engine,
            "midflight-owner-del",
            status="pending",
            user_id="u-midflight",
            created_by_sub="u-midflight",
        )

        async def _orch_while_owner_deleted(*_args: Any, **_kwargs: Any) -> _FakeOrchestratorResult:
            _delete_user(sqlite_engine, "u-midflight")
            return _FakeOrchestratorResult()

        with (
            patch("alchymine.workers.tasks.MasterOrchestrator") as mock_orch,
            patch("alchymine.llm.narrative.NarrativeGenerator") as mock_ng,
            patch.object(generate_pdf_report, "delay") as mock_pdf,
        ):
            mock_orch.return_value.process_request = AsyncMock(
                side_effect=_orch_while_owner_deleted
            )
            res = generate_report.apply(args=["midflight-owner-del"]).get()

        mock_ng.assert_not_called()
        mock_pdf.assert_not_called()
        assert res == {"report_id": "midflight-owner-del", "status": "complete"}

    def test_report_deleted_mid_orchestrator_aborts_before_paid_calls(
        self, sqlite_engine: AsyncEngine
    ) -> None:
        _seed_user(sqlite_engine, "u-rptdel")
        _seed_report_row(
            sqlite_engine,
            "midflight-rpt-del",
            status="pending",
            user_id="u-rptdel",
            created_by_sub="u-rptdel",
        )

        async def _orch_while_report_deleted(
            *_args: Any, **_kwargs: Any
        ) -> _FakeOrchestratorResult:
            _delete_report(sqlite_engine, "midflight-rpt-del")
            return _FakeOrchestratorResult()

        with (
            patch("alchymine.workers.tasks.MasterOrchestrator") as mock_orch,
            patch("alchymine.llm.narrative.NarrativeGenerator") as mock_ng,
            patch.object(generate_pdf_report, "delay") as mock_pdf,
        ):
            mock_orch.return_value.process_request = AsyncMock(
                side_effect=_orch_while_report_deleted
            )
            res = generate_report.apply(args=["midflight-rpt-del"]).get()

        mock_ng.assert_not_called()
        mock_pdf.assert_not_called()
        assert res["status"] == "failed"
        assert _fetch_raw_status_error(sqlite_engine, "midflight-rpt-del") is None

    def test_soft_time_limit_marks_failed_and_db_set_failed_never_clobbers_complete(
        self, sqlite_engine: AsyncEngine, caplog: pytest.LogCaptureFixture
    ) -> None:
        _seed_report_row(sqlite_engine, "timeout-rpt", status="pending")
        with (
            patch("alchymine.workers.tasks.MasterOrchestrator") as mock_orch,
            caplog.at_level(logging.INFO, logger="alchymine.workers.tasks"),
        ):
            mock_orch.return_value.process_request = AsyncMock(side_effect=SoftTimeLimitExceeded())
            res = generate_report.apply(args=["timeout-rpt"]).get()

        assert res == {
            "error": _GENERATION_FAILED,
            "report_id": "timeout-rpt",
            "status": "failed",
        }
        assert "category=timeout" in caplog.text
        assert _fetch_raw_status_error(sqlite_engine, "timeout-rpt") == (
            "failed",
            _GENERATION_FAILED,
        )

        # Guard: _db_set_failed must never overwrite an already-complete row.
        _seed_report_row(sqlite_engine, "already-done", status="complete")
        _run_async(_db_set_failed("already-done", _GENERATION_FAILED))
        assert _fetch_raw_status_error(sqlite_engine, "already-done") == ("complete", None)

    def test_legacy_full_arg_job_skips_already_failed_row(self, sqlite_engine: AsyncEngine) -> None:
        _seed_report_row(
            sqlite_engine,
            "legacy-failed",
            status="failed",
            error="existing error",
        )
        with patch("alchymine.workers.tasks.MasterOrchestrator") as mock_orch:
            res = generate_report.apply(args=["legacy-failed", "legacy input"]).get()

        mock_orch.assert_not_called()
        assert res == {"report_id": "legacy-failed", "status": "failed"}
        assert _fetch_raw_status_error(sqlite_engine, "legacy-failed") == (
            "failed",
            "existing error",
        )
