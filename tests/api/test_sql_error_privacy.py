"""Regression tests for the SQL error privacy boundary (#274, #339, waitlist).

Verifies defense-in-depth across:
- ErrorHandlerMiddleware (both standalone and mounted on ``alchymine.api.main.app``)
- Central logging (``SQLSafeLogFilter`` and ``_JSONFormatter``)
- Real encrypted Purpose Path (#339) and Waitlist endpoints under synthetic DB/bind faults
- Pre-encryption bind errors, DBAPI/Postgres DETAIL errors, wrapped causes,
  ``__context__`` chains, ``ExceptionGroup``, and ``PendingRollbackError``
- Preservation of request IDs, error identifiers, safe diagnostics, and ordinary
  tracebacks for unrelated faults
"""

from __future__ import annotations

import asyncio
import io
import json
import logging
import uuid
from collections.abc import AsyncGenerator, Iterator
from contextlib import contextmanager
from typing import Any
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError, OperationalError, PendingRollbackError, StatementError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

import alchymine.db.models  # noqa: F401
from alchymine.api.deps import get_db_session
from alchymine.api.main import _JSONFormatter, app
from alchymine.api.middleware import (
    ErrorHandlerMiddleware,
    RequestIdMiddleware,
    SQLSafeLogFilter,
)
from alchymine.api.routers import auth as auth_module
from alchymine.config import get_settings
from alchymine.db.base import Base
from alchymine.db.encryption import _ENV_KEY

from .conftest import TEST_USER_ID

PURPOSE_URL = "/api/v1/purpose"
WAITLIST_URL = "/api/v1/auth/waitlist"


class _FakePgUniqueViolation(Exception):
    """Synthetic asyncpg-like unique violation carrying a SQLSTATE and DETAIL row values."""

    sqlstate = "23505"


def _purpose_payload(secret_note: str) -> dict[str, Any]:
    return {
        "user_id": TEST_USER_ID,
        "revision": None,
        "path": {
            "experiments": [
                {
                    "value": "Care",
                    "strength": "Listening",
                    "audience": "My family",
                    "moment": f"Moment: {secret_note}",
                    "direction": f"Direction: {secret_note}",
                    "action": "Ask one gentle question",
                    "cue": "After dinner",
                    "fallback": "Write one honest sentence",
                    "signal": "Feels calmer",
                    "minutes": 5,
                    "start_day": "2026-12-01",
                    "review_day": "2026-12-14",
                    "checkins": [
                        {
                            "day": "2026-12-02",
                            "outcome": "tried",
                            "energy": "more",
                            "note": secret_note,
                        }
                    ],
                    "review": None,
                }
            ]
        },
    }


@contextmanager
def _capture_json_logs(logger_name: str = "") -> Iterator[io.StringIO]:
    """Attach a real StreamHandler with SQLSafeLogFilter + _JSONFormatter."""
    stream = io.StringIO()
    handler = logging.StreamHandler(stream)
    handler.addFilter(SQLSafeLogFilter())
    handler.setFormatter(_JSONFormatter())
    target = logging.getLogger(logger_name)
    prev_level = target.level
    target.addHandler(handler)
    if target.level == logging.NOTSET or target.level > logging.INFO:
        target.setLevel(logging.INFO)
    try:
        yield stream
    finally:
        target.removeHandler(handler)
        target.setLevel(prev_level)


def _assert_not_in_records(canary: str, caplog: pytest.LogCaptureFixture, json_output: str) -> None:
    """Assert *canary* never appears in caplog text, raw LogRecord fields, or JSON output."""
    assert canary not in caplog.text
    assert canary not in json_output
    for record in caplog.records:
        assert canary not in record.getMessage()
        assert canary not in str(record.msg)
        if record.args:
            assert canary not in str(record.args)
        if record.exc_text:
            assert canary not in record.exc_text
        if record.exc_info and record.exc_info[1] is not None:
            assert canary not in str(record.exc_info[1])


def _parse_json_lines(raw: str) -> list[dict[str, Any]]:
    lines = [line for line in raw.splitlines() if line.strip()]
    return [json.loads(line) for line in lines]


def _make_purpose_session_override(
    tmp_path,
    *,
    hide_parameters: bool,
    create_tables: bool = True,
):
    engine = create_async_engine(
        f"sqlite+aiosqlite:///{tmp_path / f'purpose_{hide_parameters}_{create_tables}.db'}",
        connect_args={"timeout": 15},
        hide_parameters=hide_parameters,
    )
    loop = asyncio.new_event_loop()
    if create_tables:

        async def _create() -> None:
            async with engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)

        loop.run_until_complete(_create())

    factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

    async def _override() -> AsyncGenerator[AsyncSession, None]:
        async with factory() as session:
            try:
                yield session
                await session.commit()
            except Exception:
                await session.rollback()
                raise

    def _cleanup() -> None:
        loop.run_until_complete(engine.dispose())
        loop.close()

    return _override, _cleanup


# ═══════════════════════════════════════════════════════════════════════════
# 1. Purpose Path (#339) — real route + middleware + log captures
# ═══════════════════════════════════════════════════════════════════════════


class TestPurposePathPrivacyBoundary:
    """End-to-end privacy checks for PUT /api/v1/purpose under SQL/bind failures."""

    @pytest.mark.parametrize("hide_parameters", [False, True])
    def test_pre_encryption_key_error_scrubbed_from_logs_and_response(
        self,
        tmp_path,
        monkeypatch: pytest.MonkeyPatch,
        caplog: pytest.LogCaptureFixture,
        hide_parameters: bool,
    ) -> None:
        canary = "PURPOSE_PRIVATE_REFLECTION_CANARY_101"
        req_id = str(uuid.uuid4())
        override, cleanup = _make_purpose_session_override(
            tmp_path, hide_parameters=hide_parameters
        )
        app.dependency_overrides[get_db_session] = override
        monkeypatch.setattr(get_settings(), "alchymine_encryption_key", "")
        monkeypatch.delenv(_ENV_KEY, raising=False)

        try:
            with (
                caplog.at_level(logging.INFO, logger="alchymine.api"),
                _capture_json_logs("alchymine.api") as json_stream,
            ):
                client = TestClient(app, raise_server_exceptions=False)
                response = client.put(
                    PURPOSE_URL,
                    json=_purpose_payload(canary),
                    headers={"X-Request-ID": req_id},
                )
        finally:
            app.dependency_overrides.pop(get_db_session, None)
            cleanup()

        assert response.status_code == 500
        assert response.headers.get("x-request-id") == req_id
        assert response.headers.get("cache-control") == "no-store"
        assert response.json() == {
            "detail": "An unexpected error occurred. Please try again later.",
            "status_code": 500,
        }
        assert canary not in response.text

        json_output = json_stream.getvalue()
        _assert_not_in_records(canary, caplog, json_output)
        assert "[parameters:" not in json_output

        entries = _parse_json_lines(json_output)
        error_entries = [e for e in entries if e["level"] == "ERROR"]
        assert len(error_entries) == 1
        err_msg = error_entries[0]["message"]
        assert req_id in err_msg
        assert "PUT /api/v1/purpose" in err_msg
        assert "sqlalchemy.exc.StatementError" in err_msg
        assert "alchymine.db.encryption.EncryptionKeyError" in err_msg
        assert "sql_op=INSERT purpose_paths" in err_msg
        assert "write_purpose_path" in err_msg
        assert "process_bind_param" in err_msg

    def test_pre_encryption_cause_echoing_input_is_never_logged(
        self,
        tmp_path,
        caplog: pytest.LogCaptureFixture,
    ) -> None:
        """Even if a bind processor raises an exception whose message repeats plaintext, logs stay clean."""
        canary = "PURPOSE_CAUSE_ECHO_CANARY_202"
        req_id = str(uuid.uuid4())
        override, cleanup = _make_purpose_session_override(tmp_path, hide_parameters=False)
        app.dependency_overrides[get_db_session] = override

        try:
            with (
                patch(
                    "alchymine.db.encryption.encrypt_value",
                    side_effect=ValueError(f"cannot encrypt user text: {canary}"),
                ),
                caplog.at_level(logging.ERROR, logger="alchymine.api"),
                _capture_json_logs("alchymine.api") as json_stream,
            ):
                client = TestClient(app, raise_server_exceptions=False)
                response = client.put(
                    PURPOSE_URL,
                    json=_purpose_payload(canary),
                    headers={"X-Request-ID": req_id},
                )
        finally:
            app.dependency_overrides.pop(get_db_session, None)
            cleanup()

        assert response.status_code == 500
        assert canary not in response.text
        json_output = json_stream.getvalue()
        _assert_not_in_records(canary, caplog, json_output)
        assert req_id in json_output
        assert "builtins.ValueError" in json_output
        assert "sqlalchemy.exc.StatementError" in json_output

    def test_post_bind_operational_error_hides_revision_and_ciphertext(
        self,
        tmp_path,
        caplog: pytest.LogCaptureFixture,
    ) -> None:
        """DB error after encryption must not log bind params (ciphertext or revision)."""
        canary = "PURPOSE_POST_BIND_CANARY_303"
        req_id = str(uuid.uuid4())
        # Table intentionally absent -> OperationalError after encryption runs.
        override, cleanup = _make_purpose_session_override(
            tmp_path, hide_parameters=False, create_tables=False
        )
        app.dependency_overrides[get_db_session] = override

        try:
            with (
                caplog.at_level(logging.ERROR, logger="alchymine.api"),
                _capture_json_logs("alchymine.api") as json_stream,
            ):
                client = TestClient(app, raise_server_exceptions=False)
                response = client.put(
                    PURPOSE_URL,
                    json=_purpose_payload(canary),
                    headers={"X-Request-ID": req_id},
                )
        finally:
            app.dependency_overrides.pop(get_db_session, None)
            cleanup()

        assert response.status_code == 500
        assert canary not in response.text
        json_output = json_stream.getvalue()
        _assert_not_in_records(canary, caplog, json_output)
        assert "gAAAAAB" not in json_output
        assert "[parameters:" not in json_output
        assert "sqlalchemy.exc.OperationalError" in json_output
        assert "sql_op=INSERT purpose_paths" in json_output
        assert req_id in json_output


# ═══════════════════════════════════════════════════════════════════════════
# 2. Waitlist — real route + Postgres DETAIL & SQLite DB failure captures
# ═══════════════════════════════════════════════════════════════════════════


class TestWaitlistPrivacyBoundary:
    """Waitlist signup DB failures must never log subscriber email or Postgres DETAIL values."""

    def test_waitlist_postgres_unique_violation_detail_never_leaks_email(
        self,
        caplog: pytest.LogCaptureFixture,
    ) -> None:
        email_canary = "waitlist-unique-canary@private.example"
        req_id = str(uuid.uuid4())

        class _FailingWaitlistSession:
            async def execute(self, *_args: Any, **_kwargs: Any) -> Any:
                orig = _FakePgUniqueViolation(
                    'duplicate key value violates unique constraint "ix_waitlist_entries_email"\n'
                    f"DETAIL:  Key (email)=({email_canary}) already exists."
                )
                raise IntegrityError(
                    "INSERT INTO waitlist_entries (email, status) VALUES ($1, $2)",
                    (email_canary, "pending"),
                    orig,
                    hide_parameters=False,
                ) from orig

        async def _override_auth_db() -> AsyncGenerator[Any, None]:
            yield _FailingWaitlistSession()

        app.dependency_overrides[auth_module.get_db] = _override_auth_db
        try:
            with (
                caplog.at_level(logging.ERROR, logger="alchymine.api"),
                _capture_json_logs("alchymine.api") as json_stream,
            ):
                client = TestClient(app, raise_server_exceptions=False)
                response = client.post(
                    WAITLIST_URL,
                    json={"email": email_canary},
                    headers={"X-Request-ID": req_id},
                )
        finally:
            app.dependency_overrides.pop(auth_module.get_db, None)

        assert response.status_code == 500
        assert response.headers.get("x-request-id") == req_id
        assert email_canary not in response.text
        assert response.json() == {
            "detail": "An unexpected error occurred. Please try again later.",
            "status_code": 500,
        }

        json_output = json_stream.getvalue()
        _assert_not_in_records(email_canary, caplog, json_output)
        assert "DETAIL:" not in json_output
        assert "[parameters:" not in json_output
        assert req_id in json_output
        assert "POST /api/v1/auth/waitlist" in json_output
        assert "sqlalchemy.exc.IntegrityError" in json_output
        assert "sqlstate=23505" in json_output
        assert "sql_op=INSERT waitlist_entries" in json_output

    def test_waitlist_operational_error_never_leaks_email(
        self,
        tmp_path,
        caplog: pytest.LogCaptureFixture,
    ) -> None:
        email_canary = "waitlist-operr-canary@private.example"
        req_id = str(uuid.uuid4())
        # Empty DB with no waitlist_entries table triggers real SQLAlchemy OperationalError.
        override, cleanup = _make_purpose_session_override(
            tmp_path, hide_parameters=False, create_tables=False
        )
        app.dependency_overrides[auth_module.get_db] = override

        try:
            with (
                caplog.at_level(logging.ERROR, logger="alchymine.api"),
                _capture_json_logs("alchymine.api") as json_stream,
            ):
                client = TestClient(app, raise_server_exceptions=False)
                response = client.post(
                    WAITLIST_URL,
                    json={"email": email_canary},
                    headers={"X-Request-ID": req_id},
                )
        finally:
            app.dependency_overrides.pop(auth_module.get_db, None)
            cleanup()

        assert response.status_code == 500
        assert email_canary not in response.text
        json_output = json_stream.getvalue()
        _assert_not_in_records(email_canary, caplog, json_output)
        assert "sqlalchemy.exc.OperationalError" in json_output
        assert "sql_op=SELECT" in json_output
        assert req_id in json_output


# ═══════════════════════════════════════════════════════════════════════════
# 3. Wrapped causes, __context__, ExceptionGroup, PendingRollbackError,
#    and unrelated faults in ErrorHandlerMiddleware
# ═══════════════════════════════════════════════════════════════════════════


def _make_isolated_error_app(canary: str) -> FastAPI:
    isolated = FastAPI()
    isolated.add_middleware(ErrorHandlerMiddleware)
    isolated.add_middleware(RequestIdMiddleware)

    def _raw_stmt_error() -> StatementError:
        orig = ValueError(f"bind rejected value: {canary}")
        return StatementError(
            f"(builtins.ValueError) bind rejected value: {canary}",
            "INSERT INTO journal_entries (content) VALUES (?)",
            {"content": canary},
            orig,
            hide_parameters=False,
        )

    @isolated.get("/wrapped-cause")
    async def wrapped_cause() -> None:
        try:
            err = _raw_stmt_error()
            raise err from err.orig
        except StatementError as exc:
            raise RuntimeError(f"persist failed: {exc}") from exc

    @isolated.get("/wrapped-context")
    async def wrapped_context() -> None:
        try:
            err = _raw_stmt_error()
            raise err from err.orig
        except StatementError:
            raise ConnectionError(f"rollback failed while handling {canary}")  # noqa: B904

    @isolated.get("/exception-group")
    async def exception_group() -> None:
        err = _raw_stmt_error()
        raise ExceptionGroup(f"group failure {canary}", [err])

    @isolated.get("/pending-rollback")
    async def pending_rollback() -> None:
        raise PendingRollbackError(
            "This Session's transaction has been rolled back due to a previous exception. "  # noqa: S608
            f"Original exception was: (ValueError) {canary}\n"
            f"[SQL: INSERT INTO purpose_paths VALUES (?)]\n[parameters: ('{canary}',)]",
            code="7s2a",
        )

    @isolated.get("/inline-sql-literal")
    async def inline_sql_literal() -> None:
        orig = RuntimeError(f"syntax failure near {canary}")
        raise OperationalError(
            f"SELECT '{canary}' FROM users WHERE secret = '{canary}'",  # noqa: S608
            (canary,),
            orig,
            hide_parameters=False,
        ) from orig

    @isolated.get("/ordinary-fault")
    async def ordinary_fault() -> None:
        raise RuntimeError("ordinary diagnostic detail: widget_count=42")

    return isolated


class TestMiddlewareExceptionChainsAndOrdinaryFaults:
    """Verify chained/grouped SQL faults never leak and ordinary faults keep tracebacks."""

    @pytest.mark.parametrize(
        ("path", "expected_type"),
        [
            ("/wrapped-cause", "builtins.RuntimeError"),
            ("/wrapped-context", "builtins.ConnectionError"),
            ("/exception-group", "builtins.ExceptionGroup"),
            ("/pending-rollback", "sqlalchemy.exc.PendingRollbackError"),
            ("/inline-sql-literal", "sqlalchemy.exc.OperationalError"),
        ],
    )
    def test_sql_error_variants_never_leak_canary(
        self,
        caplog: pytest.LogCaptureFixture,
        path: str,
        expected_type: str,
    ) -> None:
        canary = "CHAINED_SECRET_CANARY_404"
        req_id = str(uuid.uuid4())
        client = TestClient(_make_isolated_error_app(canary), raise_server_exceptions=False)

        with (
            caplog.at_level(logging.ERROR, logger="alchymine.api"),
            _capture_json_logs("alchymine.api") as json_stream,
        ):
            response = client.get(path, headers={"X-Request-ID": req_id})

        assert response.status_code == 500
        assert response.headers.get("x-request-id") == req_id
        assert canary not in response.text
        assert response.json() == {
            "detail": "An unexpected error occurred. Please try again later.",
            "status_code": 500,
        }

        json_output = json_stream.getvalue()
        _assert_not_in_records(canary, caplog, json_output)
        assert req_id in json_output
        assert path in json_output
        assert expected_type in json_output
        assert "SQL details redacted" in json_output

    def test_ordinary_unrelated_fault_keeps_full_traceback_and_request_id(
        self,
        caplog: pytest.LogCaptureFixture,
    ) -> None:
        req_id = str(uuid.uuid4())
        client = TestClient(
            _make_isolated_error_app("UNUSED_CANARY"),
            raise_server_exceptions=False,
        )

        with (
            caplog.at_level(logging.ERROR, logger="alchymine.api"),
            _capture_json_logs("alchymine.api") as json_stream,
        ):
            response = client.get("/ordinary-fault", headers={"X-Request-ID": req_id})

        assert response.status_code == 500
        assert response.headers.get("x-request-id") == req_id
        assert "widget_count=42" not in response.text

        entries = _parse_json_lines(json_stream.getvalue())
        error_entries = [e for e in entries if e["level"] == "ERROR"]
        assert len(error_entries) == 1
        assert req_id in error_entries[0]["message"]
        assert "/ordinary-fault" in error_entries[0]["message"]
        assert "Traceback (most recent call last):" in error_entries[0]["exception"]
        assert "ordinary_fault" in error_entries[0]["exception"]
        assert (
            "RuntimeError: ordinary diagnostic detail: widget_count=42"
            in (error_entries[0]["exception"])
        )


# ═══════════════════════════════════════════════════════════════════════════
# 4. Central Log Filtering (SQLSafeLogFilter + _JSONFormatter)
# ═══════════════════════════════════════════════════════════════════════════


class TestCentralLogFiltering:
    """Verify central log filtering protects direct logger.exception calls outside middleware."""

    def test_root_logger_installs_sql_safe_filter_and_json_formatter(self) -> None:
        root = logging.getLogger()
        assert any(
            isinstance(flt, SQLSafeLogFilter)
            for handler in root.handlers
            for flt in handler.filters
        )
        assert any(isinstance(handler.formatter, _JSONFormatter) for handler in root.handlers)

    def test_direct_logger_exception_and_args_are_scrubbed_to_json(self) -> None:
        canary_exc = "DIRECT_LOGGER_EXC_CANARY_501"
        canary_arg = "DIRECT_LOGGER_ARG_CANARY_502"
        canary_pg = "pg-detail-canary (paren)@private.example"
        canary_row = "failing-row-canary@private.example"
        logger_name = f"alchymine.test.privacy.{uuid.uuid4().hex}"
        test_logger = logging.getLogger(logger_name)
        test_logger.propagate = False

        with _capture_json_logs(logger_name) as json_stream:
            # 1. logger.exception on StatementError (like routers/chat.py or deps.py)
            try:
                orig = ValueError(f"bad value {canary_exc}")
                raise StatementError(
                    f"(builtins.ValueError) bad value {canary_exc}",
                    "INSERT INTO chat_messages (content) VALUES (?)",
                    {"content": canary_exc},
                    orig,
                    hide_parameters=False,
                ) from orig
            except StatementError:
                test_logger.exception("Chat reply for user %s did not persist", "user-42")

            # 2. logger.exception with StatementError passed as %s arg (like workers/tasks.py)
            try:
                orig2 = _FakePgUniqueViolation(
                    f"DETAIL:  Key (email)=({canary_arg}) already exists."
                )
                raise IntegrityError(
                    "INSERT INTO waitlist_entries (email) VALUES ($1)",
                    (canary_arg,),
                    orig2,
                    hide_parameters=False,
                ) from orig2
            except IntegrityError as exc:
                test_logger.exception("Task %s failed: %s", "task-99", exc)

            # 3. Direct exception object passed as msg: logger.error(stmt_err)
            orig3 = ValueError(f"direct msg {canary_exc}")
            direct_err = StatementError(
                f"(builtins.ValueError) direct msg {canary_exc}",
                "UPDATE purpose_paths SET path=? WHERE user_id=?",
                {"path": canary_exc},
                orig3,
                hide_parameters=False,
            )
            test_logger.error(direct_err)

            # 4. Pre-formatted f-string containing raw SQLAlchemy/Postgres leak lines
            test_logger.error(
                "Pre-formatted DB error:\n"  # noqa: S608
                "[SQL: INSERT INTO waitlist_entries (email) VALUES (?)]\n"
                f"[parameters: ('{canary_pg}',)]\n"
                f"DETAIL:  Key (email)=({canary_pg}) already exists.\n"
                f"DETAIL:  Failing row contains (1, {canary_row}, pending)."
            )

            # 5. Ordinary unrelated exception keeps full traceback and message
            try:
                raise KeyError("expected_config_key")
            except KeyError:
                test_logger.exception("Ordinary lookup failed for request %s", "req-ordinary")

        raw_output = json_stream.getvalue()
        for secret in (canary_exc, canary_arg, canary_pg, canary_row):
            assert secret not in raw_output

        entries = _parse_json_lines(raw_output)
        assert len(entries) == 5

        # Entry 1: sanitized traceback + safe metadata
        assert "user-42" in entries[0]["message"]
        assert "sqlalchemy.exc.StatementError" in entries[0]["exception"]
        assert "sql_op=INSERT chat_messages" in entries[0]["exception"]
        assert "builtins.ValueError" in entries[0]["exception"]

        # Entry 2: both %s arg and exception field sanitized, task id + sqlstate kept
        assert "task-99" in entries[1]["message"]
        assert "sqlalchemy.exc.IntegrityError" in entries[1]["message"]
        assert "sqlstate=23505" in entries[1]["message"]
        assert "sql_op=INSERT waitlist_entries" in entries[1]["exception"]

        # Entry 3: direct exception message sanitized
        assert "sql_op=UPDATE purpose_paths" in entries[2]["message"]

        # Entry 4: pre-formatted text scrubbed while keeping structure
        assert "[SQL parameters redacted]" in entries[3]["message"]
        assert "DETAIL:  Key (email)=([REDACTED])" in entries[3]["message"]
        assert "DETAIL:  Failing row contains ([REDACTED])" in entries[3]["message"]

        # Entry 5: ordinary fault untouched
        assert "req-ordinary" in entries[4]["message"]
        assert "Traceback (most recent call last):" in entries[4]["exception"]
        assert "KeyError: 'expected_config_key'" in entries[4]["exception"]

    def test_sql_safe_filter_leaves_plain_text_and_real_sqlite_query_logs_intact(self) -> None:
        """Non-SQL operational logs pass through completely unmodified."""
        logger_name = f"alchymine.test.plain.{uuid.uuid4().hex}"
        test_logger = logging.getLogger(logger_name)
        test_logger.propagate = False

        with _capture_json_logs(logger_name) as json_stream:
            test_logger.info("GET /health 200 1.4ms [req-123]")
            test_logger.warning("Cache miss for item %s (retries=%d)", "abc", 2)

        entries = _parse_json_lines(json_stream.getvalue())
        assert entries[0]["message"] == "GET /health 200 1.4ms [req-123]"
        assert entries[1]["message"] == "Cache miss for item abc (retries=2)"

    async def test_real_text_query_error_with_hide_parameters_false_is_scrubbed(self) -> None:
        """Real SQLAlchemy StatementError raised from a live in-memory SQLite engine."""
        canary = "REAL_SQLITE_BIND_CANARY_606"
        engine = create_async_engine("sqlite+aiosqlite://", hide_parameters=False)
        logger_name = f"alchymine.test.sqlite.{uuid.uuid4().hex}"
        test_logger = logging.getLogger(logger_name)
        test_logger.propagate = False

        try:
            with _capture_json_logs(logger_name) as json_stream:
                async with engine.connect() as conn:
                    try:
                        await conn.execute(
                            text("INSERT INTO nonexistent_table (secret) VALUES (:secret)"),
                            {"secret": canary},
                        )
                    except OperationalError:
                        test_logger.exception("Direct SQLite query failed")
        finally:
            await engine.dispose()

        raw_output = json_stream.getvalue()
        assert canary not in raw_output
        assert "[parameters:" not in raw_output
        entries = _parse_json_lines(raw_output)
        assert len(entries) == 1
        assert "sqlalchemy.exc.OperationalError" in entries[0]["exception"]
        assert "sql_op=INSERT nonexistent_table" in entries[0]["exception"]
