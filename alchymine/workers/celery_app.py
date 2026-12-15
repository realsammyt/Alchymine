"""Celery application configuration for Alchymine workers.

The Celery app uses Redis as both broker and result backend.
Configuration is loaded from environment variables:

- ``REDIS_URL``: Redis connection URL (default ``redis://localhost:6379/0``)
- ``CELERY_ALWAYS_EAGER``: When ``"true"``, tasks execute synchronously
  in the calling process — useful for testing without a running broker.
"""

from __future__ import annotations

import logging

from celery import Celery
from celery.signals import (
    after_setup_logger,
    after_setup_task_logger,
    worker_init,
    worker_ready,
)

from alchymine.config import get_settings

# ── Settings ─────────────────────────────────────────────────────────────

_settings = get_settings()

# ── Celery app ───────────────────────────────────────────────────────────

celery_app = Celery(
    "alchymine",
    broker=_settings.celery_broker_url,
    backend=_settings.celery_result_backend,
)

celery_app.conf.update(
    # Serialisation
    task_serializer="json",
    accept_content=["json"],
    result_serializer="json",
    # Timezone
    timezone="UTC",
    enable_utc=True,
    # Task routing
    task_routes={
        "alchymine.workers.tasks.generate_report": {"queue": "reports"},
        "alchymine.workers.tasks.generate_pdf_report": {"queue": "reports"},
    },
    # Task defaults
    task_track_started=True,
    task_acks_late=True,
    worker_prefetch_multiplier=1,
)

# ── Eager mode for testing ───────────────────────────────────────────────

if _settings.celery_always_eager:
    celery_app.conf.update(
        task_always_eager=True,
        task_eager_propagates=True,
        result_backend="disabled",
    )

# ── Auto-discover tasks ─────────────────────────────────────────────────

celery_app.autodiscover_tasks(["alchymine.workers"])


# ── Startup checks and announcements ────────────────────────────────────


@worker_init.connect
def _verify_encryption_key(**_kwargs: object) -> None:
    """Stop the worker before it accepts a task it cannot decrypt.

    Report generation reads encrypted report input/profile columns and writes
    encrypted report/PDF bodies, so a worker without a usable key fails every
    job it picks up instead of doing useful work.

    ``SystemExit`` rather than a plain raise: Celery's ``Signal.send``
    catches ``Exception`` from every receiver and only logs it (see
    ``celery/utils/dispatch/signal.py``), which would leave the worker
    running. ``SystemExit`` is a ``BaseException``, so it passes through and
    aborts startup with a non-zero exit code.
    """
    from alchymine.db.encryption import EncryptionKeyError, verify_encryption_key

    try:
        verify_encryption_key()
    except EncryptionKeyError as exc:
        raise SystemExit(str(exc)) from exc


def _attach_sql_safe_filter(target: logging.Logger | None) -> None:
    """Attach ``SQLSafeLogFilter`` idempotently to *target* and its handlers.

    Attaching to handlers (as well as the logger itself) is what protects
    records propagated from child loggers such as ``alchymine.workers.tasks``,
    ``alchymine.llm.ledger``, ``sqlalchemy.engine``, and ``celery.app.trace``
    (#274).
    """
    if target is None:
        return

    from alchymine.api.middleware import SQLSafeLogFilter

    if not any(isinstance(flt, SQLSafeLogFilter) for flt in target.filters):
        target.addFilter(SQLSafeLogFilter())
    for handler in target.handlers:
        if not any(isinstance(flt, SQLSafeLogFilter) for flt in handler.filters):
            handler.addFilter(SQLSafeLogFilter())


@after_setup_logger.connect
def _install_worker_log_filter(
    logger: logging.Logger | None = None,
    **_kwargs: object,
) -> None:
    """Scrub SQL statement/bind parameters from Celery worker logs (#274)."""
    _attach_sql_safe_filter(logger)
    _attach_sql_safe_filter(logging.getLogger())


@after_setup_task_logger.connect
def _install_task_log_filter(
    logger: logging.Logger | None = None,
    **_kwargs: object,
) -> None:
    """Scrub SQL statement/bind parameters from Celery task logs (#274)."""
    _attach_sql_safe_filter(logger)
    _attach_sql_safe_filter(logging.getLogger())


@worker_ready.connect
def _announce_ledger_status(**_kwargs: object) -> None:
    """Say on the worker log whether paid calls are being recorded.

    Report generation is the biggest single spender in the app, and a
    worker running with the ledger switched off would otherwise burn
    through it leaving no trace at all.
    """
    from alchymine.llm.ledger import log_ledger_status

    log_ledger_status("celery-worker")
