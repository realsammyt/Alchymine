"""Alchymine API middleware — error handling, request logging, rate limiting.

Three middleware classes:
- ErrorHandlerMiddleware: Catches unhandled exceptions, returns structured JSON errors.
- RequestLoggingMiddleware: Logs method, path, status code, and request duration.
- RateLimitMiddleware: Redis-backed fixed-window rate limiter per client IP.
"""

from __future__ import annotations

import ipaddress
import logging
import math
import os
import re
import time
import traceback
import uuid
from collections import OrderedDict
from collections.abc import Callable, Iterator, Mapping
from typing import Any

from sqlalchemy.exc import PendingRollbackError, StatementError
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse, Response

logger = logging.getLogger("alchymine.api")

_UUID_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
    re.IGNORECASE,
)


def _get_redis_url() -> str:
    """Resolve the Redis URL from settings or environment.

    Attempts to import ``get_settings`` from the shared config module (being
    developed concurrently).  Falls back to the ``REDIS_URL`` environment
    variable, then to a sensible default.
    """
    try:
        from alchymine.config import get_settings  # type: ignore[import-untyped]

        return str(get_settings().redis_url)
    except Exception:  # noqa: BLE001
        return os.environ.get("REDIS_URL", "redis://localhost:6379/0")


# ═══════════════════════════════════════════════════════════════════════════
# Request ID Middleware
# ═══════════════════════════════════════════════════════════════════════════


class RequestIdMiddleware(BaseHTTPMiddleware):
    """Add a unique request ID to each request for log correlation.

    Sets X-Request-ID header on responses. If the incoming request
    already has X-Request-ID, it is preserved.
    """

    async def dispatch(self, request: Request, call_next: Callable) -> Response:
        incoming = request.headers.get("x-request-id", "")
        request_id = incoming if _UUID_RE.match(incoming) else str(uuid.uuid4())
        # Store on request state for access by other middleware/handlers
        request.state.request_id = request_id

        response = await call_next(request)
        response.headers["X-Request-ID"] = request_id
        # Includes validation errors, rate limits and unauthenticated requests
        # that return before a route has the chance to set its response headers.
        if request.url.path.startswith("/api/v1/"):
            # Covers every private surface, including report downloads and
            # profile and practice reads. Preserve explicit stream policies.
            response.headers.setdefault("Cache-Control", "no-store")
        return response


# ═══════════════════════════════════════════════════════════════════════════
# SQL Error Privacy Boundary — Redaction & Log Filtering (#274)
# ═══════════════════════════════════════════════════════════════════════════

_SENSITIVE_SQL_ERRORS: tuple[type[BaseException], ...] = (StatementError, PendingRollbackError)
_SA_CODE_RE = re.compile(r"^[a-z0-9_]{2,16}$")
_SQLSTATE_RE = re.compile(r"^[0-9A-Za-z]{5}$")
_SQL_DML_TABLE_RE = re.compile(
    r"^\s*(?:(INSERT)\s+INTO|(UPDATE)|(DELETE)\s+FROM)\s+"
    r'((?:"?[A-Za-z_][A-Za-z0-9_]*"?\.)?"?[A-Za-z_][A-Za-z0-9_]*"?)',
    re.IGNORECASE,
)
_SQL_LEADING_VERB_RE = re.compile(
    r"^\s*(SELECT|WITH|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|BEGIN|COMMIT|ROLLBACK)\b",
    re.IGNORECASE,
)
_SQL_PARAMS_LINE_RE = re.compile(r"(?m)^\[parameters: [^\n]*")
_SQL_INLINE_PARAMS_RE = re.compile(
    r"(\[SQL:[^\n]*?\])\s*\[parameters: .*?(?=\s*\(Background on this error at:|\n|\Z)"
)
_PG_KEY_DETAIL_RE = re.compile(r"(?i)(DETAIL:\s+Key\s+\([^)\n]+\)=)\([^\n]*")
_PG_ROW_DETAIL_RE = re.compile(r"(?i)(DETAIL:\s+Failing row contains\s+)\([^\n]*")


def _qualname(exc: BaseException) -> str:
    cls = type(exc)
    return f"{cls.__module__}.{cls.__qualname__}"


def _iter_exception_chain(exc: BaseException) -> Iterator[BaseException]:
    """Yield *exc* and every linked cause, context, ``orig``, or group member once."""
    seen: set[int] = set()
    stack: list[BaseException] = [exc]
    while stack:
        current = stack.pop()
        obj_id = id(current)
        if obj_id in seen:
            continue
        seen.add(obj_id)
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


def has_sql_statement_error(exc: BaseException | None) -> bool:
    """Return True if *exc* or any linked cause/context is a SQL statement/bind error."""
    if exc is None:
        return False
    return any(isinstance(item, _SENSITIVE_SQL_ERRORS) for item in _iter_exception_chain(exc))


def _extract_safe_sql_op(statement: Any) -> str | None:
    """Return only the SQL verb (and DML target table identifier), never literals or params."""
    if not isinstance(statement, str) or not statement.strip():
        return None
    dml_match = _SQL_DML_TABLE_RE.match(statement)
    if dml_match:
        verb = (dml_match.group(1) or dml_match.group(2) or dml_match.group(3) or "").upper()
        table = dml_match.group(4).replace('"', "")
        if verb and table and len(table) <= 64:
            return f"{verb} {table}"
    verb_match = _SQL_LEADING_VERB_RE.match(statement)
    if verb_match:
        return verb_match.group(1).upper()
    return None


def _extract_safe_sqlstate(exc: BaseException) -> str | None:
    """Extract a validated 5-character SQLSTATE/pgcode if present."""
    for attr in ("sqlstate", "pgcode"):
        val = getattr(exc, attr, None)
        if isinstance(val, str) and _SQLSTATE_RE.fullmatch(val):
            return val
    return None


def summarize_sql_exception(exc: BaseException) -> str:
    """Return a safe one-line diagnostic summary for a SQL statement/bind failure.

    Includes only exception class names, validated SQLAlchemy/SQLSTATE codes,
    and the safe SQL verb/table — never parameter values, raw SQL text, or
    raw exception/cause messages.
    """
    chain = list(_iter_exception_chain(exc))
    outer_type = _qualname(exc)
    cause_types = [_qualname(item) for item in chain[1:]]

    sa_code: str | None = None
    sqlstate: str | None = None
    sql_op: str | None = None

    for item in chain:
        if sa_code is None and isinstance(item, _SENSITIVE_SQL_ERRORS):
            code = getattr(item, "code", None)
            if isinstance(code, str) and _SA_CODE_RE.fullmatch(code):
                sa_code = code
        if sql_op is None and isinstance(item, StatementError):
            sql_op = _extract_safe_sql_op(item.statement)
        if sqlstate is None:
            sqlstate = _extract_safe_sqlstate(item)

    parts: list[str] = []
    if cause_types:
        parts.append("cause=" + " <- ".join(cause_types))
    if sa_code:
        parts.append(f"code={sa_code}")
    if sqlstate:
        parts.append(f"sqlstate={sqlstate}")
    if sql_op:
        parts.append(f"sql_op={sql_op}")
    parts.append("SQL details redacted")
    return f"{outer_type} ({', '.join(parts)})"


def format_sanitized_sql_exception(exc: BaseException) -> str:
    """Format sanitized stack locations and safe summary for a SQL statement/bind failure.

    Emits file, line, and function frames with ``lookup_lines=False`` and
    qualified exception class names only. Never formats ``str(exc)``,
    ``str(orig)``, SQL bind parameters, or raw exception causes.
    """
    lines: list[str] = ["Traceback (most recent call last, SQL details redacted):"]
    for index, item in enumerate(_iter_exception_chain(exc)):
        if item.__traceback__ is None:
            continue
        if index > 0:
            lines.append(f"Caused by {_qualname(item)}:")
        summary = traceback.StackSummary.extract(
            traceback.walk_tb(item.__traceback__),
            lookup_lines=False,
        )
        for frame_line in summary.format():
            lines.append(frame_line.rstrip("\n"))
    lines.append(summarize_sql_exception(exc))
    return "\n".join(lines)


def scrub_sql_log_text(text: str) -> str:
    """Scrub raw SQLAlchemy parameter lines and Postgres DETAIL row/key values."""
    if "[parameters:" not in text and "detail:" not in text.lower():
        return text
    scrubbed = _SQL_INLINE_PARAMS_RE.sub(r"\1 [SQL parameters redacted]", text)
    scrubbed = _SQL_PARAMS_LINE_RE.sub("[SQL parameters redacted]", scrubbed)
    scrubbed = _PG_KEY_DETAIL_RE.sub(r"\1([REDACTED])", scrubbed)
    scrubbed = _PG_ROW_DETAIL_RE.sub(r"\1([REDACTED])", scrubbed)
    return scrubbed


def _sanitize_arg(arg: Any) -> Any:
    if isinstance(arg, BaseException) and has_sql_statement_error(arg):
        return summarize_sql_exception(arg)
    if isinstance(arg, str):
        return scrub_sql_log_text(arg)
    return arg


def sanitize_sql_log_record(record: logging.LogRecord) -> None:
    """Scrub SQL statement/bind error details from *record* in place.

    Leaves ordinary log records and unrelated exception tracebacks untouched.
    """
    if isinstance(record.msg, BaseException) and has_sql_statement_error(record.msg):
        record.msg = summarize_sql_exception(record.msg)
    elif isinstance(record.msg, str) and not record.args:
        record.msg = scrub_sql_log_text(record.msg)

    if record.args:
        if isinstance(record.args, tuple):
            record.args = tuple(_sanitize_arg(arg) for arg in record.args)
        elif isinstance(record.args, Mapping):
            record.args = {str(key): _sanitize_arg(val) for key, val in record.args.items()}

    if record.exc_info and record.exc_info[1] is not None:
        exc_val = record.exc_info[1]
        if has_sql_statement_error(exc_val):
            record.exc_text = format_sanitized_sql_exception(exc_val)
            record.exc_info = None
            return

    if isinstance(record.exc_text, str):
        record.exc_text = scrub_sql_log_text(record.exc_text)


class SQLSafeLogFilter(logging.Filter):
    """Central logging filter that scrubs SQL statement/bind failures from log records."""

    def filter(self, record: logging.LogRecord) -> bool:
        sanitize_sql_log_record(record)
        return True


# ═══════════════════════════════════════════════════════════════════════════
# Error Handler Middleware
# ═══════════════════════════════════════════════════════════════════════════


def _route_template(request: Request) -> str:
    """Use the router's static template so identifiers stay out of diagnostics."""
    template = getattr(request.scope.get("route"), "path", None)
    if not isinstance(template, str):
        return "<unmatched>"
    # FastAPI can expose either the registered path or the inner router's
    # template. Only restore our constant mount, never a user-provided prefix.
    if request.url.path.startswith("/api/v1/") and not template.startswith("/api/v1/"):
        return "/api/v1" + template
    return template


class ErrorHandlerMiddleware(BaseHTTPMiddleware):
    """Catch unhandled exceptions and return structured JSON error responses.

    Any exception that is not already an HTTPException will be caught and
    converted to a 500 JSON response with ``{"detail": "...", "status_code": 500}``.
    SQL statement/bind failures (including pre-encryption ``process_bind_param``
    errors and wrapped causes) are logged without parameter values or raw
    exception/cause messages (#274); unrelated faults keep ordinary tracebacks.
    """

    async def dispatch(self, request: Request, call_next: Callable) -> Response:
        try:
            response = await call_next(request)
            return response
        except Exception as exc:
            request_id = getattr(request.state, "request_id", "-")
            if has_sql_statement_error(exc):
                logger.error(
                    "Unhandled database error on %s %s [%s]\n%s",
                    request.method,
                    _route_template(request),
                    request_id,
                    format_sanitized_sql_exception(exc),
                )
            else:
                logger.exception(
                    "Unhandled exception on %s %s [%s]",
                    request.method,
                    _route_template(request),
                    request_id,
                )
            return JSONResponse(
                status_code=500,
                content={
                    "detail": "An unexpected error occurred. Please try again later.",
                    "status_code": 500,
                },
                headers={"Cache-Control": "no-store"},
            )


# ═══════════════════════════════════════════════════════════════════════════
# Request Logging Middleware
# ═══════════════════════════════════════════════════════════════════════════


class RequestLoggingMiddleware(BaseHTTPMiddleware):
    """Log every request with method, path, status code, and duration (ms).

    Uses stdlib logging at INFO level on the ``alchymine.api`` logger.
    """

    async def dispatch(self, request: Request, call_next: Callable) -> Response:
        start = time.monotonic()
        response = await call_next(request)
        duration_ms = (time.monotonic() - start) * 1000

        request_id = getattr(request.state, "request_id", "-")
        logger.info(
            "%s %s %d %.1fms [%s]",
            request.method,
            _route_template(request),
            response.status_code,
            duration_ms,
            request_id,
        )
        return response


# ═══════════════════════════════════════════════════════════════════════════
# Rate Limit Middleware — Redis-backed sliding window
# ═══════════════════════════════════════════════════════════════════════════

# Networks whose X-Forwarded-For headers are trusted (internal proxies only)
TRUSTED_PROXY_NETWORKS: list[ipaddress.IPv4Network | ipaddress.IPv6Network] = [
    ipaddress.ip_network("172.16.0.0/12"),  # Docker internal
    ipaddress.ip_network("10.0.0.0/8"),  # Private networks
    ipaddress.ip_network("127.0.0.0/8"),  # Loopback
]

# Exact (method, path) limits evaluated before prefix rules.
# Keeps the read-only session bootstrap in its own bounded bucket without
# relaxing login, waitlist, refresh, non-GET methods, or child paths.
DEFAULT_EXACT_ROUTE_LIMITS: dict[tuple[str, str], tuple[int, int]] = {
    ("GET", "/api/v1/auth/refresh/session"): (60, 60),
}

# Default per-prefix limits: (max_requests, window_seconds)
# Order matters — first match wins.
DEFAULT_ROUTE_LIMITS: dict[str, tuple[int, int]] = {
    "/api/v1/auth/waitlist": (6, 60),
    "/api/v1/feedback": (6, 60),
    "/api/v1/auth/": (20, 60),
    "/api/v1/admin/": (30, 60),
    "/api/v1/growth/": (30, 60),  # Anonymous beacon: its own bucket, a few events per page
    "/api/v1/reports/": (200, 60),  # Higher limit for report status polling
    "/api/v1/": (100, 60),
}


class RateLimitMiddleware(BaseHTTPMiddleware):
    """Redis-backed fixed-window rate limiter.

    Limits requests per client IP within a configurable time window.
    Supports per-route-prefix limits via ``route_limits``.

    Uses Redis ``INCR`` + ``EXPIRE`` for atomic, multi-process-safe counting.
    If Redis is unavailable, each process uses its own bounded counter
    until shared storage recovers.

    Parameters
    ----------
    app : ASGIApp
        The ASGI application.
    max_requests : int
        Default maximum requests allowed per window (default: 100).
    window_seconds : int
        Default length of the window in seconds (default: 60).
    redis_url : str | None
        Redis connection URL.  If ``None``, resolved from settings / env var.
    route_limits : dict[str, tuple[int, int]] | None
        Mapping of route prefix to ``(max_requests, window_seconds)``.
        The first matching prefix wins (checked in insertion order).
        If ``None``, uses :data:`DEFAULT_ROUTE_LIMITS`.
    """

    def __init__(  # type: ignore[no-untyped-def]
        self,
        app,
        max_requests: int = 100,
        window_seconds: int = 60,
        redis_url: str | None = None,
        route_limits: dict[str, tuple[int, int]] | None = None,
        exact_route_limits: dict[tuple[str, str], tuple[int, int]] | None = None,
        **kwargs,
    ) -> None:
        super().__init__(app, **kwargs)
        self.max_requests = max_requests
        self.window_seconds = window_seconds
        self._redis_url = redis_url
        self.route_limits = route_limits if route_limits is not None else DEFAULT_ROUTE_LIMITS
        if exact_route_limits is not None:
            self.exact_route_limits = exact_route_limits
        elif route_limits is None or route_limits is DEFAULT_ROUTE_LIMITS:
            self.exact_route_limits = DEFAULT_EXACT_ROUTE_LIMITS
        else:
            self.exact_route_limits = {}
        self._redis: Any = None
        self._retry_redis_at = 0.0
        self._local_counts: OrderedDict[str, tuple[int, float]] = OrderedDict()
        self._max_local_entries = 10_000

    async def _get_redis(self) -> Any:
        """Lazily connect to Redis.  Returns ``None`` if unavailable."""
        if time.monotonic() < self._retry_redis_at:
            return None
        if self._redis is not None:
            return self._redis
        try:
            import redis.asyncio as aioredis

            url = self._redis_url or _get_redis_url()
            # The first pipeline operation opens the connection. Reuse the
            # same pool after an outage instead of leaking abandoned pools.
            self._redis = aioredis.from_url(
                url, decode_responses=True, socket_connect_timeout=1, socket_timeout=1
            )
            return self._redis
        except Exception:  # noqa: BLE001
            self._fall_back()
            return None

    def _fall_back(self) -> None:
        now = time.monotonic()
        if now >= self._retry_redis_at:
            logger.warning("Redis unavailable for rate limiting. Using per-process limits.")
            self._retry_redis_at = now + 30

    def _local_hit(self, key: str, window: int) -> tuple[int, int]:
        now = time.monotonic()
        count, expires = self._local_counts.pop(key, (0, now + window))
        if now >= expires:
            count, expires = 0, now + window
        if len(self._local_counts) >= self._max_local_entries:
            self._local_counts.popitem(last=False)
        self._local_counts[key] = (count + 1, expires)
        return count + 1, max(1, math.ceil(expires - now))

    def _get_client_ip(self, request: Request) -> str:
        """Extract the real client IP, trusting X-Forwarded-For only from known proxy networks."""
        peer_ip = request.client.host if request.client else None
        if peer_ip:
            try:
                addr = ipaddress.ip_address(peer_ip)
                if any(addr in net for net in TRUSTED_PROXY_NETWORKS):
                    forwarded = request.headers.get("x-forwarded-for")
                    if forwarded:
                        # Our single trusted edge replaces this header. During
                        # a rolling upgrade the older proxy appends its peer.
                        candidate = forwarded.rsplit(",", 1)[-1].strip()
                        if "%" not in candidate:
                            return str(ipaddress.ip_address(candidate))
            except ValueError:
                pass
        return peer_ip or "unknown"

    def _resolve_bucket_and_limits(self, path: str, method: str = "GET") -> tuple[str, int, int]:
        """Return ``(bucket, max_requests, window_seconds)`` for a request.

        Checks exact ``(METHOD, path)`` limits first, then ``route_limits``
        prefixes in order, and finally falls back to the instance defaults.
        """
        upper_method = method.upper()
        exact = self.exact_route_limits.get((upper_method, path))
        if exact is not None:
            bucket = f"{upper_method.lower()}_{path.replace('/', '_').strip('_')}"
            return (bucket, exact[0], exact[1])
        for prefix, limits in self.route_limits.items():
            if path.startswith(prefix):
                bucket = prefix.replace("/", "_").strip("_")
                return (bucket, limits[0], limits[1])
        return ("default", self.max_requests, self.window_seconds)

    def _resolve_limits(self, path: str, method: str = "GET") -> tuple[int, int]:
        """Return ``(max_requests, window_seconds)`` for a given request path.

        Checks exact ``(METHOD, path)`` limits first, then ``route_limits``
        prefixes in order; falls back to the instance defaults.
        """
        _, max_req, window = self._resolve_bucket_and_limits(path, method)
        return (max_req, window)

    async def dispatch(self, request: Request, call_next: Callable) -> Response:
        path = request.url.path
        if path == "/health":
            # Liveness probes (docker, deploy script) must never see a 429.
            return await call_next(request)
        client_ip = self._get_client_ip(request)
        bucket, max_req, window = self._resolve_bucket_and_limits(path, request.method)

        key = f"rate_limit:{client_ip}:{bucket}:{window}"
        redis_conn = await self._get_redis()
        retry_after = window
        if redis_conn is None:
            count, retry_after = self._local_hit(key, window)
        else:
            try:
                # One MULTI prevents an orphaned key if the caller disconnects
                # between increment and expiry. NX also heals missing TTLs.
                pipe = redis_conn.pipeline(transaction=True)
                pipe.incr(key)
                pipe.expire(key, window, nx=True)
                count = (await pipe.execute())[0]
            except Exception:
                self._fall_back()
                count, retry_after = self._local_hit(key, window)
            else:
                if count > max_req:
                    # A failed timing hint must never undo a known denial.
                    try:
                        ttl = await redis_conn.ttl(key)
                        if ttl > 0:
                            retry_after = ttl
                    except Exception:
                        logger.warning("Could not read rate limit expiry. Using the full window.")

        if count > max_req:
            logger.warning("Rate limit exceeded in %s (%d/%d)", bucket, count, max_req)
            return JSONResponse(
                status_code=429,
                content={
                    "detail": "Rate limit exceeded. Please try again later.",
                    "status_code": 429,
                },
                headers={"Retry-After": str(retry_after)},
            )

        return await call_next(request)
