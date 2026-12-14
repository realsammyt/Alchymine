"""Celery task definitions for Alchymine report generation.

Tasks
~~~~~
- ``generate_report`` — Runs the MasterOrchestrator pipeline for a
  given report_id and stores the encrypted result in PostgreSQL.
- ``generate_pdf_report`` — Renders a completed report to PDF via
  Playwright and stores the encrypted bytes.

Storage
~~~~~~~
Results are persisted to the ``reports`` table via the async database
layer.  The ``_run_async`` helper bridges synchronous Celery tasks to
the async database and orchestrator calls.
"""

from __future__ import annotations

import asyncio
import contextvars
import json
import logging
import time as _time
from collections.abc import Iterator
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import asdict, dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, cast

from celery.exceptions import Ignore, Reject, Retry, SoftTimeLimitExceeded, TimeLimitExceeded
from cryptography.fernet import InvalidToken
from sqlalchemy import or_, select, update
from sqlalchemy.engine import CursorResult
from sqlalchemy.exc import SQLAlchemyError

from alchymine.agents.orchestrator.orchestrator import MasterOrchestrator
from alchymine.api.middleware import has_sql_statement_error, summarize_sql_exception
from alchymine.db import repository
from alchymine.db.base import get_async_engine, get_async_session_factory
from alchymine.db.encryption import EncryptionKeyError
from alchymine.db.models import Report, User
from alchymine.db.repository import (
    create_report as db_create_report,
)
from alchymine.db.repository import (
    get_report as db_get_report,
)
from alchymine.llm.attribution import attributed
from alchymine.safety.audit import AuditEventType
from alchymine.safety.audit import log_event as audit_log_event
from alchymine.safety.content_filter import FilterAction, filter_content
from alchymine.workers.celery_app import celery_app

logger = logging.getLogger(__name__)

# What a failed report shows its owner. Worker logs record only safe
# diagnostic categories (stage, exception class, redacted SQL metadata),
# never raw exception text that could carry driver messages or private input.
_GENERATION_FAILED = "Report generation failed. Please try again."

# Fixed, safe diagnostic messages returned by generate_pdf_report (Celery logs
# task return values at INFO, so raw exception strings must never be returned).
_PDF_RENDERER_UNAVAILABLE = "Playwright PDF renderer is not installed."
_PDF_GENERATION_TIMED_OUT = "PDF generation timed out."
_PDF_ENCRYPTION_FAILED = "PDF generation failed due to an encryption error."
_PDF_STORAGE_FAILED = "PDF generation failed due to a database error."
_PDF_GENERATION_FAILED = "PDF generation failed."

_KNOWN_REPORT_STATUSES = frozenset({"pending", "generating", "processing", "complete", "failed"})

# A live generate_report task is hard-killed by Celery at time_limit=600s.
# A 'generating' row older than 660s (time_limit + 60s grace) cannot belong to
# a live worker and may be atomically reclaimed even without redelivery flags.
_STALE_GENERATING_SECONDS = 660

# Celery control-flow predicates and process shutdown signals that must never
# be swallowed or converted into a failed report status.
_PASSTHROUGH_EXCEPTIONS = (Retry, Reject, Ignore, KeyboardInterrupt, SystemExit)


# ── Helpers ──────────────────────────────────────────────────────────────


def _now_iso() -> str:
    """Return the current UTC time as an ISO-8601 string."""
    return datetime.now(UTC).isoformat()


def _as_utc(value: datetime) -> datetime:
    """Normalize a naive (SQLite) or aware (Postgres) datetime to UTC."""
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def _next_claim_timestamp(now: datetime, seen_utc: datetime | None) -> datetime:
    """Return a UTC timestamp strictly greater than *seen_utc* when present.

    Guarantees a monotonic compare-and-swap on ``Report.updated_at`` even when
    two reclaim attempts occur within the same clock tick or when a row's
    initial timestamp came from second-precision ``server_default=func.now()``.
    """
    if seen_utc is None:
        return now
    minimum = seen_utc + timedelta(microseconds=1)
    return now if now >= minimum else minimum


def _qualname(exc: BaseException) -> str:
    cls = type(exc)
    return f"{cls.__module__}.{cls.__qualname__}"


def _iter_exc_chain(exc: BaseException, *, limit: int = 16) -> Iterator[BaseException]:
    """Yield *exc* and linked causes/contexts/orig/group members once, bounded."""
    seen: set[int] = set()
    stack: list[BaseException] = [exc]
    emitted = 0
    while stack and emitted < limit:
        current = stack.pop()
        obj_id = id(current)
        if obj_id in seen:
            continue
        seen.add(obj_id)
        emitted += 1
        yield current

        if isinstance(current, BaseExceptionGroup):
            for child in reversed(current.exceptions):
                stack.append(child)
        orig = getattr(current, "orig", None)
        if isinstance(orig, BaseException):
            stack.append(orig)
        if current.__context__ is not None:
            stack.append(current.__context__)
        if current.__cause__ is not None:
            stack.append(current.__cause__)


def _error_category(exc: BaseException) -> str:
    """Classify *exc* into a safe, bounded diagnostic category."""
    chain = list(_iter_exc_chain(exc))
    if any(type(item).__name__ == "PlaywrightNotAvailableError" for item in chain):
        return "pdf_unavailable"
    if any(isinstance(item, (EncryptionKeyError, InvalidToken)) for item in chain):
        return "encryption"
    if has_sql_statement_error(exc) or any(isinstance(item, SQLAlchemyError) for item in chain):
        return "database"
    if any(
        isinstance(item, (SoftTimeLimitExceeded, TimeLimitExceeded, TimeoutError)) for item in chain
    ):
        return "timeout"
    if any(isinstance(item, (ConnectionError, OSError)) for item in chain):
        return "transient_io"
    return "unexpected"


def _safe_error_summary(exc: BaseException) -> str:
    """Return a safe one-line diagnostic summary with zero user/SQL/driver text.

    Never calls ``str(exc)``, ``repr(exc)``, or formats raw causes/tracebacks,
    so user input, rendered HTML, LLM text, broker credentials, SQL bind
    parameters, and Postgres ``DETAIL:`` rows cannot leak to worker logs.
    """
    category = _error_category(exc)
    if has_sql_statement_error(exc):
        return f"category={category}; {summarize_sql_exception(exc)}"

    chain = list(_iter_exc_chain(exc))
    outer = _qualname(exc)
    causes = [_qualname(item) for item in chain[1:]]

    parts: list[str] = []
    if causes:
        parts.append("cause=" + " <- ".join(causes))

    errno_val: int | None = None
    http_status: int | None = None
    for item in chain:
        if errno_val is None and isinstance(item, OSError) and type(item.errno) is int:
            errno_val = item.errno
        if http_status is None:
            status_val = getattr(item, "status_code", None)
            if type(status_val) is int:
                http_status = status_val

    if errno_val is not None:
        parts.append(f"errno={errno_val}")
    if http_status is not None:
        parts.append(f"http_status={http_status}")

    detail = f"{outer} ({', '.join(parts)})" if parts else outer
    return f"category={category}; {detail}"


def _sanitize_transient_exception(
    exc: ConnectionError | OSError | TimeoutError,
    message: str,
) -> OSError:
    """Build a fresh transient exception carrying only safe diagnostic text.

    Always raise the returned exception with ``from None`` so Celery retry and
    failure logs never serialize the original raw exception or its cause chain.
    """
    if isinstance(exc, TimeoutError):
        return TimeoutError(message)
    if isinstance(exc, ConnectionError):
        return ConnectionError(message)
    return OSError(message)


def _safe_pdf_error_message(category: str) -> str:
    """Map an error category to a fixed, safe return value for PDF tasks."""
    if category == "pdf_unavailable":
        return _PDF_RENDERER_UNAVAILABLE
    if category == "timeout":
        return _PDF_GENERATION_TIMED_OUT
    if category == "encryption":
        return _PDF_ENCRYPTION_FAILED
    if category == "database":
        return _PDF_STORAGE_FAILED
    return _PDF_GENERATION_FAILED


def _run_async(coro: Any) -> Any:
    """Run an async coroutine from synchronous code.

    If no event loop is running, uses ``asyncio.run()``.  If an event
    loop is already active (e.g. Celery eager mode inside a FastAPI
    test), runs the coroutine in a separate thread to avoid the
    ``RuntimeError: asyncio.run() cannot be called from a running
    event loop`` issue.
    """
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        # No running loop — safe to use asyncio.run(), which stays in the
        # calling thread's context and so carries ContextVars with it.
        return asyncio.run(coro)

    # An event loop is already running — execute in a background thread.
    # A new thread starts with a fresh, empty context, so the attribution
    # ContextVars would read their defaults and every paid call made under
    # this path would land in the ledger unattributed. Copying the context
    # across the boundary is what keeps report spend nameable. This is also
    # the CELERY_ALWAYS_EAGER path, which is how the test suite runs.
    ctx = contextvars.copy_context()
    with ThreadPoolExecutor(max_workers=1) as pool:
        future: Future = pool.submit(ctx.run, asyncio.run, coro)
        return future.result(timeout=560)  # Just above Celery soft_time_limit (540s)


def _serialise_orchestrator_result(result: Any) -> dict:
    """Convert an OrchestratorResult dataclass to a JSON-safe dict.

    Parameters
    ----------
    result:
        An ``OrchestratorResult`` instance (or any dataclass).

    Returns
    -------
    dict
        A plain dict representation.
    """
    raw = asdict(result)
    # asdict produces nested dicts/lists — run through json round-trip
    # to ensure everything is serialisable (enums, dates, etc.).
    return json.loads(json.dumps(raw, default=str))


# ── Database helpers (sync wrappers) ─────────────────────────────────────

# Engine used by the Celery worker process.
# May be overridden during tests via ``_set_task_engine``.
_task_engine: Any = None


def _get_task_engine() -> Any:
    """Return the async engine used by task DB helpers.

    Falls back to the default engine from ``get_async_engine()`` when
    no override has been set (production path).
    """
    if _task_engine is not None:
        return _task_engine
    return get_async_engine()


def _set_task_engine(engine: Any) -> None:
    """Override the engine used by task DB helpers (for tests)."""
    global _task_engine
    _task_engine = engine


async def _db_create_report(
    report_id: str,
    user_input: str,
    user_profile: dict[str, Any] | None = None,
) -> None:
    """Create a report row with status ``'pending'``."""
    engine = _get_task_engine()
    factory = get_async_session_factory(engine)
    async with factory() as session:
        await db_create_report(
            session,
            report_id=report_id,
            status="pending",
            user_input=user_input,
            user_profile=user_profile,
        )
        await session.commit()


@dataclass(frozen=True)
class _ClaimOutcome:
    """Result of attempting to claim an id-only report row for execution."""

    claimed: bool
    status: str
    reason: str


@dataclass(frozen=True)
class _PaidWorkCheck:
    """Result of verifying whether paid narrative work may proceed."""

    allowed: bool
    reason: str
    current_status: str | None


async def _db_claim_id_only_report(
    report_id: str,
    *,
    is_retry: bool,
    is_redelivered: bool,
) -> _ClaimOutcome:
    """Atomically claim an id-only report row without reading encrypted columns.

    - Fresh deliveries atomically transition ``pending -> generating`` in one
      conditional ``UPDATE`` so concurrent deliveries of the same ``report_id``
      cannot both execute paid LLM work.
    - Already ``complete`` or ``failed`` rows (including rows marked failed by
      the API after a dispatch error) are never claimed or overwritten.
    - Legitimate Celery retries (``is_retry=True``) resume ``generating`` rows.
    - Crash/shutdown broker redeliveries (``is_redelivered=True``) and stale
      ``generating`` rows (older than ``_STALE_GENERATING_SECONDS``) reclaim
      atomically using a monotonic ``updated_at`` guard so simultaneous
      redeliveries still cannot both win.
    """
    engine = _get_task_engine()
    factory = get_async_session_factory(engine)
    now = datetime.now(UTC)

    async with factory() as session:
        claim_res = cast(
            CursorResult[Any],
            await session.execute(
                update(Report)
                .where(Report.id == report_id, Report.status == "pending")
                .values(status="generating", updated_at=now)
                .execution_options(synchronize_session=False)
            ),
        )
        if claim_res.rowcount == 1:
            await session.commit()
            return _ClaimOutcome(claimed=True, status="generating", reason="claimed_pending")

        # Inspect only unencrypted metadata so skipped rows never trigger decryption.
        row = (
            await session.execute(
                select(Report.status, Report.updated_at).where(Report.id == report_id)
            )
        ).one_or_none()
        if row is None:
            return _ClaimOutcome(claimed=False, status="missing", reason="missing")

        current_status, seen_updated_at = row[0], row[1]

        if current_status == "complete":
            return _ClaimOutcome(claimed=False, status="complete", reason="already_complete")

        if current_status == "failed":
            return _ClaimOutcome(claimed=False, status="failed", reason="already_failed")

        if current_status == "pending":
            retry_claim = cast(
                CursorResult[Any],
                await session.execute(
                    update(Report)
                    .where(Report.id == report_id, Report.status == "pending")
                    .values(status="generating", updated_at=datetime.now(UTC))
                    .execution_options(synchronize_session=False)
                ),
            )
            if retry_claim.rowcount == 1:
                await session.commit()
                return _ClaimOutcome(claimed=True, status="generating", reason="claimed_pending")
            return _ClaimOutcome(claimed=False, status="generating", reason="lost_race")

        if current_status == "generating":
            seen_utc = _as_utc(seen_updated_at) if seen_updated_at is not None else None
            stale_before = now - timedelta(seconds=_STALE_GENERATING_SECONDS)
            is_stale = seen_utc is None or seen_utc <= stale_before

            if is_retry or is_redelivered or is_stale:
                claim_ts = _next_claim_timestamp(now, seen_utc)
                if is_retry or is_redelivered:
                    ts_guard = (
                        Report.updated_at.is_(None)
                        if seen_utc is None
                        else or_(Report.updated_at.is_(None), Report.updated_at <= seen_utc)
                    )
                    reason = "claimed_retry" if is_retry else "claimed_redelivery"
                else:
                    ts_guard = or_(Report.updated_at.is_(None), Report.updated_at <= stale_before)
                    reason = "claimed_stale"

                reclaim = cast(
                    CursorResult[Any],
                    await session.execute(
                        update(Report)
                        .where(Report.id == report_id, Report.status == "generating", ts_guard)
                        .values(status="generating", updated_at=claim_ts)
                        .execution_options(synchronize_session=False)
                    ),
                )
                if reclaim.rowcount == 1:
                    await session.commit()
                    return _ClaimOutcome(claimed=True, status="generating", reason=reason)
                latest = (
                    await session.execute(select(Report.status).where(Report.id == report_id))
                ).scalar_one_or_none()
                return _ClaimOutcome(
                    claimed=False,
                    status=latest if latest in _KNOWN_REPORT_STATUSES else "missing",
                    reason="lost_race",
                )

            return _ClaimOutcome(claimed=False, status="generating", reason="already_generating")

        safe_status = current_status if current_status in _KNOWN_REPORT_STATUSES else "failed"
        return _ClaimOutcome(claimed=False, status=safe_status, reason="unexpected_status")


async def _db_check_paid_work_allowed(
    report_id: str,
    fallback_owner_sub: str | None,
) -> _PaidWorkCheck:
    """Verify the report is still generating and any recorded owner is active.

    Reads only unencrypted columns. Reports that record an owner (``user_id``
    or ``created_by_sub``) must still have an active ``users`` row before paid
    narrative calls, profile updates, or PDF rendering run. Unowned rows
    (both columns ``None``) remain allowed to preserve legacy unattributed
    behavior.
    """
    engine = _get_task_engine()
    factory = get_async_session_factory(engine)
    async with factory() as session:
        row = (
            await session.execute(
                select(Report.status, Report.user_id, Report.created_by_sub).where(
                    Report.id == report_id
                )
            )
        ).one_or_none()
        if row is None:
            return _PaidWorkCheck(allowed=False, reason="report_missing", current_status=None)

        current_status, user_id, created_by_sub = row[0], row[1], row[2]
        if current_status != "generating":
            return _PaidWorkCheck(
                allowed=False,
                reason="status_changed",
                current_status=current_status,
            )

        owner_sub = user_id or created_by_sub or fallback_owner_sub
        if owner_sub is None:
            return _PaidWorkCheck(allowed=True, reason="ok", current_status=current_status)

        is_active = (
            await session.execute(select(User.is_active).where(User.id == owner_sub))
        ).scalar_one_or_none()
        if not is_active:
            return _PaidWorkCheck(
                allowed=False,
                reason="owner_deleted_or_inactive",
                current_status=current_status,
            )

        return _PaidWorkCheck(allowed=True, reason="ok", current_status=current_status)


async def _db_set_generating(report_id: str) -> None:
    """Update an unfinished report's status to ``'generating'``."""
    engine = _get_task_engine()
    factory = get_async_session_factory(engine)
    async with factory() as session:
        await session.execute(
            update(Report)
            .where(Report.id == report_id, Report.status.in_(("pending", "generating")))
            .values(status="generating", updated_at=datetime.now(UTC))
            .execution_options(synchronize_session=False)
        )
        await session.commit()


async def _db_set_complete(report_id: str, result: dict[str, Any]) -> bool:
    """Atomically mark a generating report complete and store encrypted result.

    Returns ``True`` if the row transitioned from ``'generating'`` to
    ``'complete'``, or ``False`` if the row was deleted or already finished.
    """
    engine = _get_task_engine()
    factory = get_async_session_factory(engine)
    async with factory() as session:
        res = cast(
            CursorResult[Any],
            await session.execute(
                update(Report)
                .where(Report.id == report_id, Report.status == "generating")
                .values(
                    status="complete",
                    result=result,
                    error=None,
                    updated_at=datetime.now(UTC),
                )
                .execution_options(synchronize_session=False)
            ),
        )
        await session.commit()
        return res.rowcount == 1


async def _db_set_failed(report_id: str, error_msg: str) -> None:
    """Mark an unfinished report as failed with a generic error message.

    Guarded to ``pending`` / ``generating`` rows so a late failure cannot
    clobber an already ``complete`` report or an API dispatch failure, and uses
    a Core ``UPDATE`` so rows with unreadable ciphertext never strand.
    """
    engine = _get_task_engine()
    factory = get_async_session_factory(engine)
    async with factory() as session:
        await session.execute(
            update(Report)
            .where(Report.id == report_id, Report.status.in_(("pending", "generating")))
            .values(status="failed", error=error_msg, updated_at=datetime.now(UTC))
            .execution_options(synchronize_session=False)
        )
        await session.commit()


async def _db_get_report_status(report_id: str) -> str | None:
    """Fetch only the unencrypted status column for a report."""
    engine = _get_task_engine()
    factory = get_async_session_factory(engine)
    async with factory() as session:
        return (
            await session.execute(select(Report.status).where(Report.id == report_id))
        ).scalar_one_or_none()


async def _db_get_report(report_id: str) -> Any:
    """Fetch a report row by id (returns ORM object or None)."""
    engine = _get_task_engine()
    factory = get_async_session_factory(engine)
    async with factory() as session:
        report = await db_get_report(session, report_id)
        if report is not None:
            # Detach from session so attributes are accessible outside
            await session.refresh(report)
        return report


def _normalize_coordinator_data(system: str, data: dict[str, Any]) -> dict[str, Any]:
    """Normalize coordinator result data to match DB column schemas.

    Coordinator graphs produce data keyed for the report/frontend shape,
    but profile layer tables sometimes use different column names or types.
    This function bridges that gap.
    """
    normalized = dict(data)

    if system == "wealth":
        # wealth_archetype: coordinator returns {name, description} dict
        # but DB column is String(100) — extract just the name.
        wa = normalized.get("wealth_archetype")
        if isinstance(wa, dict):
            normalized["wealth_archetype"] = wa.get("name", "")

    elif system == "healing":
        # Coordinator keys → DB column mapping:
        #   recommended_modalities → selected_modalities
        #   crisis_flag → crisis_protocol_active
        if "recommended_modalities" in normalized:
            normalized["selected_modalities"] = normalized.pop("recommended_modalities")
        if "crisis_flag" in normalized:
            normalized["crisis_protocol_active"] = normalized.pop("crisis_flag")

    return normalized


async def _db_populate_profiles(
    user_id: str | None,
    coordinator_results: list,
) -> None:
    """Persist coordinator results to the 5 profile layer tables."""
    if not user_id:
        return
    engine = _get_task_engine()
    factory = get_async_session_factory(engine)

    layer_map = {
        "intelligence": "identity",
        "healing": "healing",
        "wealth": "wealth",
        "creative": "creative",
        "perspective": "perspective",
    }

    async with factory() as session:
        for cr in coordinator_results:
            system = cr.get("system", "")
            data = cr.get("data", {})
            if not data or cr.get("status") == "error":
                continue

            layer = layer_map.get(system)
            if not layer:
                continue

            try:
                normalized = _normalize_coordinator_data(system, data)
                # Savepoint per layer: a failed flush would otherwise poison the
                # shared session and silently discard every remaining layer.
                async with session.begin_nested():
                    await repository.update_layer(session, user_id, layer, normalized)
            except Exception as exc:
                logger.warning(
                    "Failed to populate %s profile for %s (%s)",
                    layer,
                    user_id,
                    _safe_error_summary(exc),
                )

        await session.commit()


async def _db_store_pdf(report_id: str, pdf_bytes: bytes) -> None:
    """Persist encrypted PDF bytes to the ``pdf_data`` column of a complete report."""
    engine = _get_task_engine()
    factory = get_async_session_factory(engine)
    async with factory() as session:
        await session.execute(
            update(Report)
            .where(Report.id == report_id, Report.status == "complete")
            .values(pdf_data=pdf_bytes, updated_at=datetime.now(UTC))
            .execution_options(synchronize_session=False)
        )
        await session.commit()


# ── Safety: content filter helper ─────────────────────────────────────────


def _filter_narratives(
    serialised: dict[str, Any],
    report_id: str,
    user_id: str | None,
) -> None:
    """Run the content safety filter on all LLM-generated narrative texts.

    Modifies ``serialised["narratives"]`` in place:
    - Replaces narrative text with the PII-redacted version.
    - Removes narratives that were blocked by the content filter.
    - Logs audit events for any safety findings.
    """
    narratives = serialised.get("narratives")
    if not narratives or not isinstance(narratives, dict):
        return

    blocked_systems: list[str] = []

    for system, narrative_data in list(narratives.items()):
        text = narrative_data.get("text", "")
        if not text:
            continue

        result = filter_content(
            text,
            context=system,
            redact_pii=True,
            check_crisis=False,  # narratives are LLM output, not user input
        )

        # Apply PII redaction to narrative text
        if result.filtered_text != text:
            narrative_data["text"] = result.filtered_text

        # Log audit events for safety findings
        if result.pii_matches:
            audit_log_event(
                event_type=AuditEventType.PII_REDACTED,
                system=system,
                summary=f"PII redacted from {system} narrative in report {report_id}",
                user_id=user_id,
                metadata={
                    "report_id": report_id,
                    "pii_count": len(result.pii_matches),
                    "pii_types": list({m.pii_type for m in result.pii_matches}),
                },
            )

        if result.action == FilterAction.BLOCK:
            blocked_systems.append(system)
            audit_log_event(
                event_type=AuditEventType.CONTENT_BLOCKED,
                system=system,
                summary=(
                    f"Narrative blocked for {system} in report {report_id}: {result.blocked_reason}"
                ),
                user_id=user_id,
                metadata={
                    "report_id": report_id,
                    "blocked_reason": result.blocked_reason,
                    "warnings": result.warnings,
                },
            )
        elif result.action == FilterAction.ESCALATE:
            audit_log_event(
                event_type=AuditEventType.CONTENT_ESCALATED,
                system=system,
                summary=f"Content escalated in {system} narrative for report {report_id}",
                user_id=user_id,
                metadata={
                    "report_id": report_id,
                    "warnings": result.warnings,
                },
            )
        elif result.action == FilterAction.WARN:
            logger.info(
                "Content filter warnings for %s narrative in report %s: %s",
                system,
                report_id,
                result.warnings,
            )

    # Remove blocked narratives
    for system in blocked_systems:
        del narratives[system]
        logger.warning(
            "Removed blocked %s narrative from report %s",
            system,
            report_id,
        )


# ── Celery task ──────────────────────────────────────────────────────────


@celery_app.task(
    bind=True,
    name="alchymine.workers.tasks.generate_report",
    max_retries=3,
    default_retry_delay=5,
    autoretry_for=(ConnectionError, OSError, TimeoutError),
    retry_backoff=True,
    retry_backoff_max=60,
    acks_late=True,
    time_limit=600,
    soft_time_limit=540,
    # The result backend is Redis, outside the encrypted database: neither the
    # report body nor a raw failure may be stored there (#342).
    ignore_result=True,
)
def generate_report(
    self: Any,
    report_id: str,
    user_input: str | None = None,
    user_profile: dict[str, Any] | None = None,
    intention: str | None = None,
    intentions: list[str] | None = None,
) -> dict[str, Any]:
    """Generate an Alchymine report via the MasterOrchestrator.

    This Celery task bridges the synchronous Celery worker to the async
    orchestrator and database layer by using ``_run_async()``.

    The API queues only ``report_id``: the request text and profile are read
    from the encrypted report row, so nothing private crosses the broker.
    Jobs queued by an older API carry them as arguments and run as before.

    Parameters
    ----------
    self:
        Celery task instance (``bind=True``).
    report_id:
        Unique identifier for this report.
    user_input:
        Raw text from the user describing their request. ``None`` (an
        id-only job) means read it, and the profile, from the report row.
    user_profile:
        Optional user profile data to forward to the orchestrator.
    intention:
        Optional primary intention string for guided synthesis.
    intentions:
        Optional list of 1-3 intention strings for multi-intention support.

    Returns
    -------
    dict
        ``report_id`` and ``status`` only (plus a generic ``error`` string when
        failed). The report itself stays in the encrypted row; the worker log
        and result backend never see private content.

    Raises
    ------
    ConnectionError, OSError, TimeoutError
        Sanitized transient errors are re-raised so Celery's ``autoretry_for``
        can schedule retries; once retries are exhausted the report is marked
        ``failed`` with a generic message. Non-transient failures are recorded
        in the database and returned as a ``failed`` status dict.
    """
    stage = "claim"
    retries = int(getattr(self.request, "retries", 0) or 0)
    is_retry = retries > 0
    delivery_info = getattr(self.request, "delivery_info", None) or {}
    headers = getattr(self.request, "headers", None) or {}
    is_redelivered = bool(delivery_info.get("redelivered") or headers.get("redelivered"))

    try:
        if user_input is None:
            claim = _run_async(
                _db_claim_id_only_report(
                    report_id,
                    is_retry=is_retry,
                    is_redelivered=is_redelivered,
                )
            )
            if not claim.claimed:
                if claim.status == "missing":
                    logger.error("Report %s not found; nothing to generate", report_id)
                    return {
                        "report_id": report_id,
                        "status": "failed",
                        "error": "Report not found",
                    }
                logger.info(
                    "Report %s skipped (%s; status=%s)",
                    report_id,
                    claim.reason,
                    claim.status,
                )
                return {"report_id": report_id, "status": claim.status}

            stage = "load_report"
            report_row = _run_async(_db_get_report(report_id))
            if report_row is None:
                logger.error("Report %s disappeared after claim; nothing to generate", report_id)
                return {
                    "report_id": report_id,
                    "status": "failed",
                    "error": "Report not found",
                }
            if report_row.status != "generating":
                safe_status = (
                    report_row.status if report_row.status in _KNOWN_REPORT_STATUSES else "failed"
                )
                logger.info(
                    "Report %s changed to %s after claim; skipping",
                    report_id,
                    safe_status,
                )
                return {"report_id": report_id, "status": safe_status}
            user_input = report_row.user_input or ""
            user_profile = report_row.user_profile
            intention = (user_profile or {}).get("intention")
            intentions = (user_profile or {}).get("intentions")
            _owner_id = report_row.user_id
            _owner_sub = report_row.user_id or report_row.created_by_sub
        else:
            stage = "load_report"
            existing = _run_async(_db_get_report(report_id))
            if existing is not None and existing.status == "complete":
                # A redelivered or duplicate job: the report is paid for and stored.
                logger.info("Report %s is already complete; skipping", report_id)
                return {"report_id": report_id, "status": "complete"}
            if existing is not None and existing.status == "failed":
                logger.info("Report %s is already failed; skipping", report_id)
                return {"report_id": report_id, "status": "failed"}
            if existing is None:
                # Legacy job without a pre-seeded row.
                stage = "create_report"
                _run_async(_db_create_report(report_id, user_input, user_profile))
            stage = "set_generating"
            _run_async(_db_set_generating(report_id))
            _owner_id = existing.user_id if existing is not None else None
            _owner_sub = (
                (existing.user_id or existing.created_by_sub) if existing is not None else None
            )

        # Resolve intentions: prefer the list, fall back to the single string
        _resolved_intentions = intentions or ([intention] if intention else None)

        # ── Run the async orchestrator ────────────────────────────────
        stage = "orchestrator"
        logger.info("[task] Report %s: starting orchestrator (deterministic engines)", report_id)
        t0 = _time.monotonic()
        orchestrator = MasterOrchestrator()
        result = _run_async(
            orchestrator.process_request(
                user_input,
                user_profile,
                intention=intention,
                intentions=_resolved_intentions,
            )
        )
        logger.info(
            "[task] Report %s: orchestrator complete in %.1fs", report_id, _time.monotonic() - t0
        )

        serialised = _serialise_orchestrator_result(result)

        # Build profile_summary in the shape the HTML renderer expects
        try:
            from alchymine.agents.orchestrator.synthesis import (
                transform_to_profile_summary,
            )

            serialised["profile_summary"] = transform_to_profile_summary(result.coordinator_results)
        except Exception as exc:
            logger.warning(
                "Failed to build profile_summary for report %s (%s)",
                report_id,
                _safe_error_summary(exc),
            )

        # ── Pre-flight gate before any paid LLM call ──────────────────
        # Re-check row state and recorded owner activity right before spending
        # money: stops paid calls if the report vanished, finished elsewhere,
        # or its owner was deleted/disabled (including Postgres ON DELETE SET
        # NULL rows where user_id became NULL while created_by_sub remains).
        stage = "verify_owner"
        paid_check = _run_async(_db_check_paid_work_allowed(report_id, _owner_sub))
        if paid_check.reason == "report_missing":
            logger.info("Report %s no longer exists; skipping paid work", report_id)
            return {"report_id": report_id, "status": "failed", "error": "Report not found"}
        if paid_check.reason == "status_changed":
            safe_status = (
                paid_check.current_status
                if paid_check.current_status in _KNOWN_REPORT_STATUSES
                else "failed"
            )
            logger.info(
                "Report %s changed to %s before paid work; skipping",
                report_id,
                safe_status,
            )
            return {"report_id": report_id, "status": safe_status}

        owner_active = paid_check.allowed

        # Generate LLM narratives (optional — reports work without them)
        if owner_active:
            try:
                from alchymine.llm.narrative import NarrativeGenerator

                generator = NarrativeGenerator()

                systems = []
                engine_data = {}
                for cr in result.coordinator_results:
                    if cr.status != "error":
                        systems.append(cr.system)
                        engine_data[cr.system] = cr.data

                if systems:
                    logger.info(
                        "[task] Report %s: starting LLM narrative generation for %d systems: %s",
                        report_id,
                        len(systems),
                        systems,
                    )
                    t_narr = _time.monotonic()
                    # Every paid call in generate_all — one per system, fanned
                    # out through asyncio.gather — inherits this attribution.
                    with attributed(user_id=_owner_id, surface="report_narrative"):
                        narratives = _run_async(generator.generate_all(systems, engine_data))
                    logger.info(
                        "[task] Report %s: narrative generation complete in %.1fs",
                        report_id,
                        _time.monotonic() - t_narr,
                    )
                    serialised["narratives"] = {
                        system: {
                            "text": nr.narrative,
                            "disclaimers": nr.disclaimers,
                            "ethics_passed": nr.ethics_passed,
                        }
                        for system, nr in narratives.items()
                        if nr.narrative
                    }
                    logger.info(
                        "[task] Report %s: %d narratives stored (backends: %s)",
                        report_id,
                        len(serialised["narratives"]),
                        {
                            s: nr.llm_response.model if nr.llm_response else "none"
                            for s, nr in narratives.items()
                        },
                    )
                else:
                    logger.warning(
                        "[task] Report %s: no systems available for narrative generation",
                        report_id,
                    )
            except Exception as exc:
                logger.warning(
                    "[task] Report %s: narrative generation failed (non-fatal; %s)",
                    report_id,
                    _safe_error_summary(exc),
                )
        else:
            logger.info(
                "[task] Report %s: owner is deleted or inactive; skipping paid narratives and PDF",
                report_id,
            )

        # ── Safety content filter on LLM-generated narratives ─────────
        try:
            _filter_narratives(serialised, report_id, _owner_id)
        except Exception as exc:
            logger.warning(
                "Content filter failed for report %s (non-fatal; %s)",
                report_id,
                _safe_error_summary(exc),
            )

        # ── Store success ─────────────────────────────────────────────
        # Re-serialize the full dict: profile_summary and narratives were
        # added after _serialise_orchestrator_result, so they may contain
        # date/datetime objects that JSON serialization must normalize.
        stage = "persist_result"
        serialised = json.loads(json.dumps(serialised, default=str))
        completed = _run_async(_db_set_complete(report_id, serialised))
        if not completed:
            latest = _run_async(_db_get_report_status(report_id))
            safe_status = latest if latest in _KNOWN_REPORT_STATUSES else "failed"
            logger.info(
                "Report %s was no longer generating at completion (status=%s); "
                "skipping side effects",
                report_id,
                safe_status,
            )
            return {"report_id": report_id, "status": safe_status}

        # ── Populate profile layer tables from coordinator results ────
        if owner_active and _owner_id:
            try:
                # _owner_id came from the Report row (set at creation by the API).
                # The user_profile dict does NOT contain "id" — it has intake fields.
                _coordinator_results = serialised.get("coordinator_results", [])
                _run_async(_db_populate_profiles(_owner_id, _coordinator_results))
            except Exception as exc:
                logger.warning(
                    "Failed to populate profile tables for report %s (%s)",
                    report_id,
                    _safe_error_summary(exc),
                )

        # ── Trigger PDF generation ────────────────────────────────────
        if owner_active:
            try:
                generate_pdf_report.delay(report_id)
            except Exception as exc:
                logger.warning(
                    "Failed to queue PDF generation for %s (%s)",
                    report_id,
                    _safe_error_summary(exc),
                )

        logger.info("Report %s completed successfully.", report_id)
        # Not the body: Celery logs a task's return value at INFO.
        return {"report_id": report_id, "status": "complete"}

    except _PASSTHROUGH_EXCEPTIONS:
        raise

    except (ConnectionError, OSError, TimeoutError) as exc:
        summary = _safe_error_summary(exc)
        # Transient failures — only mark failed when all retries are exhausted.
        if retries >= self.max_retries:
            logger.error(
                "Report %s failed after retries [stage=%s]: %s",
                report_id,
                stage,
                summary,
            )
            try:
                _run_async(_db_set_failed(report_id, _GENERATION_FAILED))
            except Exception as db_exc:
                logger.error(
                    "Failed to persist error status for %s (%s)",
                    report_id,
                    _safe_error_summary(db_exc),
                )
        else:
            logger.warning(
                "Report %s transient error on retry %d/%d [stage=%s]: %s",
                report_id,
                retries,
                self.max_retries,
                stage,
                summary,
            )
        safe_exc = _sanitize_transient_exception(
            exc, f"Report transient error [stage={stage}] ({summary})"
        )
        raise safe_exc from None

    except BaseException as exc:
        # Catches both Exception and BaseException subclasses (such as older
        # billiard SoftTimeLimitExceeded) while letting process/Celery control
        # signals through above. Without this, failed or timed-out reports
        # could stay "pending" or "generating" forever.
        logger.error(
            "Report %s failed [stage=%s]: %s",
            report_id,
            stage,
            _safe_error_summary(exc),
        )
        try:
            _run_async(_db_set_failed(report_id, _GENERATION_FAILED))
        except Exception as db_exc:
            logger.error(
                "Failed to persist error status for %s (%s)",
                report_id,
                _safe_error_summary(db_exc),
            )
        return {
            "error": _GENERATION_FAILED,
            "report_id": report_id,
            "status": "failed",
        }


# ── PDF generation task ──────────────────────────────────────────────────


@celery_app.task(
    bind=True,
    name="alchymine.workers.tasks.generate_pdf_report",
    max_retries=2,
    default_retry_delay=5,
    acks_late=True,
    time_limit=600,
    soft_time_limit=540,
    # Result backend is Redis (outside encrypted DB); keep task outcomes out (#342).
    ignore_result=True,
)
def generate_pdf_report(self: Any, report_id: str) -> dict[str, Any]:
    """Render a completed report as a PDF via Playwright.

    This Celery task retrieves the report from the database, renders
    its result data to HTML, then to PDF using
    :class:`~alchymine.engine.reports.pdf_renderer.PDFRenderer`,
    and stores the encrypted bytes in the database.

    Parameters
    ----------
    self:
        Celery task instance (``bind=True``).
    report_id:
        Unique identifier for the report to render.

    Returns
    -------
    dict
        ``{"report_id": ..., "status": "complete", "size_bytes": ...}``
        on success, or ``{"report_id": ..., "status": "failed", "error": ...}``
        on failure. ``error`` is always a fixed, safe diagnostic category
        message — never raw exception text, HTML, or SQL/driver details.
    """
    from alchymine.engine.reports.html_renderer import render_report_html
    from alchymine.engine.reports.pdf_renderer import PDFRenderer

    stage = "load_report"
    try:
        # ── Validate report exists and is complete ────────────────────
        report = _run_async(_db_get_report(report_id))
        if report is None:
            logger.error("PDF generation failed: report %s not found", report_id)
            return {
                "report_id": report_id,
                "status": "failed",
                "error": "Report not found",
            }

        if report.status != "complete":
            safe_status = report.status if report.status in _KNOWN_REPORT_STATUSES else "unknown"
            logger.error(
                "PDF generation failed: report %s has status %s",
                report_id,
                safe_status,
            )
            return {
                "report_id": report_id,
                "status": "failed",
                "error": f"Report is not complete (status: {safe_status})",
            }

        # Build a dict compatible with render_report_html
        entry: dict[str, Any] = {
            "report_id": report.id,
            "status": report.status,
            "result": report.result,
            "created_at": report.created_at.isoformat() if report.created_at else "",
        }

        # ── Render HTML ───────────────────────────────────────────────
        stage = "render_html"
        html_content = render_report_html(entry)

        # ── Detect wealth report ──────────────────────────────────────
        result_data = report.result or {}
        coordinator_results = result_data.get("coordinator_results") or []
        is_wealth_report = any(
            cr.get("system", "").lower() == "wealth"
            or cr.get("coordinator", "").lower() == "wealth"
            for cr in coordinator_results
            if isinstance(cr, dict)
        )

        # ── Render PDF ────────────────────────────────────────────────
        stage = "render_pdf"
        renderer = PDFRenderer()
        pdf_bytes = _run_async(
            renderer.render_pdf(
                html_content,
                is_wealth_report=is_wealth_report,
                include_evidence_footer=True,
            )
        )

        # ── Store result ──────────────────────────────────────────────
        stage = "store_pdf"
        _run_async(_db_store_pdf(report_id, pdf_bytes))

        logger.info(
            "PDF for report %s generated successfully (%d bytes).",
            report_id,
            len(pdf_bytes),
        )
        return {
            "report_id": report_id,
            "status": "complete",
            "size_bytes": len(pdf_bytes),
        }

    except _PASSTHROUGH_EXCEPTIONS:
        raise

    except (ConnectionError, OSError, TimeoutError) as exc:
        summary = _safe_error_summary(exc)
        logger.warning(
            "PDF generation for report %s transient error [stage=%s]: %s",
            report_id,
            stage,
            summary,
        )
        safe_exc = _sanitize_transient_exception(
            exc, f"PDF transient error [stage={stage}] ({summary})"
        )
        raise self.retry(exc=safe_exc) from None

    except BaseException as exc:
        summary = _safe_error_summary(exc)
        category = _error_category(exc)
        logger.error(
            "PDF generation for report %s failed [stage=%s]: %s",
            report_id,
            stage,
            summary,
        )
        return {
            "report_id": report_id,
            "status": "failed",
            "error": _safe_pdf_error_message(category),
        }
