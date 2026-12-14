"""Tests for API middleware — error handling, request logging, rate limiting.

Covers:
- ErrorHandlerMiddleware catches unhandled exceptions and returns JSON
- RequestLoggingMiddleware produces log entries with method, path, status, duration
- RateLimitMiddleware (Redis-backed):
  - Rate limiting with mocked Redis
  - Stricter auth route limits
  - Redis-unavailable fallback (logs warning, allows traffic)
  - Sliding window expiry
"""

from __future__ import annotations

import asyncio
import logging
from unittest.mock import AsyncMock, Mock, patch

import fakeredis.aioredis
import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from alchymine.api.middleware import (
    DEFAULT_EXACT_ROUTE_LIMITS,
    DEFAULT_ROUTE_LIMITS,
    ErrorHandlerMiddleware,
    RateLimitMiddleware,
    RequestLoggingMiddleware,
)

# ═══════════════════════════════════════════════════════════════════════════
# Helpers — minimal FastAPI apps for isolated middleware testing
# ═══════════════════════════════════════════════════════════════════════════


def _make_error_app():
    """Create a minimal app with ErrorHandlerMiddleware and a crashing route."""
    app = FastAPI()
    app.add_middleware(ErrorHandlerMiddleware)

    @app.get("/ok")
    async def ok():
        return {"status": "ok"}

    @app.get("/crash")
    async def crash():
        raise RuntimeError("Something went wrong")

    return app


def _make_logging_app():
    """Create a minimal app with RequestLoggingMiddleware."""
    app = FastAPI()
    app.add_middleware(RequestLoggingMiddleware)

    @app.get("/hello")
    async def hello():
        return {"message": "hello"}

    return app


def _make_rate_limit_app(
    max_requests=5,
    window_seconds=60,
    route_limits=None,
):
    """Create a minimal app with RateLimitMiddleware (low limit for testing)."""
    middleware_kwargs = dict(
        max_requests=max_requests,
        window_seconds=window_seconds,
    )
    if route_limits is not None:
        middleware_kwargs["route_limits"] = route_limits

    app = FastAPI()
    app.add_middleware(RateLimitMiddleware, **middleware_kwargs)

    @app.get("/ping")
    async def ping():
        return {"pong": True}

    @app.get("/api/v1/auth/login")
    async def auth_login():
        return {"token": "fake"}

    @app.get("/api/v1/items")
    async def items():
        return {"items": []}

    return app


def _get_fake_redis():
    """Create a fresh fakeredis async instance."""
    return fakeredis.aioredis.FakeRedis(decode_responses=True)


def _patch_redis(fake_redis):
    """Replace the shared counter store with an isolated Redis client."""
    return patch("redis.asyncio.from_url", return_value=fake_redis)


# ═══════════════════════════════════════════════════════════════════════════
# ErrorHandlerMiddleware
# ═══════════════════════════════════════════════════════════════════════════


class TestErrorHandlerMiddleware:
    """Tests for ErrorHandlerMiddleware."""

    @pytest.fixture
    def client(self):
        return TestClient(_make_error_app(), raise_server_exceptions=False)

    def test_normal_request_passes_through(self, client):
        """Non-erroring requests pass through unmodified."""
        response = client.get("/ok")
        assert response.status_code == 200
        assert response.json() == {"status": "ok"}

    def test_unhandled_exception_returns_500_json(self, client):
        """Unhandled exception produces a 500 JSON response."""
        response = client.get("/crash")
        assert response.status_code == 500
        data = response.json()
        assert data["status_code"] == 500
        assert "detail" in data

    def test_error_detail_is_generic_safe_message(self, client):
        """Error detail is a generic safe message (never exposes internal exception text)."""
        response = client.get("/crash")
        data = response.json()
        assert "unexpected error" in data["detail"].lower()

    def test_error_response_is_json_content_type(self, client):
        """Error response has application/json content type."""
        response = client.get("/crash")
        assert "application/json" in response.headers["content-type"]


# ═══════════════════════════════════════════════════════════════════════════
# RequestLoggingMiddleware
# ═══════════════════════════════════════════════════════════════════════════


class TestRequestLoggingMiddleware:
    """Tests for RequestLoggingMiddleware."""

    @pytest.fixture
    def client(self):
        return TestClient(_make_logging_app())

    def test_request_produces_log_entry(self, client, caplog):
        """Each request generates a log message."""
        with caplog.at_level(logging.INFO, logger="alchymine.api"):
            client.get("/hello")
        assert len(caplog.records) >= 1

    def test_log_contains_method(self, client, caplog):
        """Log message includes the HTTP method."""
        with caplog.at_level(logging.INFO, logger="alchymine.api"):
            client.get("/hello")
        log_messages = [r.message for r in caplog.records]
        assert any("GET" in msg for msg in log_messages)

    def test_log_contains_path(self, client, caplog):
        """Log message includes the request path."""
        with caplog.at_level(logging.INFO, logger="alchymine.api"):
            client.get("/hello")
        log_messages = [r.message for r in caplog.records]
        assert any("/hello" in msg for msg in log_messages)

    def test_log_uses_route_template_and_never_raw_or_unknown_path(self, caplog):
        app = _make_logging_app()

        @app.get("/reports/{report_id}")
        async def report(report_id: str):
            return {"ok": True}

        with caplog.at_level(logging.INFO, logger="alchymine.api"):
            client = TestClient(app)
            assert client.get("/reports/private-row?x=private-query").status_code == 200
            assert client.get("/private-unknown").status_code == 404
        messages = [r.message for r in caplog.records if r.name == "alchymine.api"]
        assert any("/reports/{report_id}" in message for message in messages)
        assert len(messages) >= 2
        assert all("private-" not in message for message in messages)

    def test_log_contains_status_code(self, client, caplog):
        """Log message includes the response status code."""
        with caplog.at_level(logging.INFO, logger="alchymine.api"):
            client.get("/hello")
        log_messages = [r.message for r in caplog.records]
        assert any("200" in msg for msg in log_messages)

    def test_log_contains_duration(self, client, caplog):
        """Log message includes duration in milliseconds."""
        with caplog.at_level(logging.INFO, logger="alchymine.api"):
            client.get("/hello")
        log_messages = [r.message for r in caplog.records]
        # Duration should be something like "0.5ms" or "1.2ms"
        assert any("ms" in msg for msg in log_messages)


# ═══════════════════════════════════════════════════════════════════════════
# RateLimitMiddleware — Redis-backed
# ═══════════════════════════════════════════════════════════════════════════


class TestRateLimitMiddleware:
    """Tests for RateLimitMiddleware with mocked Redis."""

    @pytest.fixture
    def fake_redis(self):
        return _get_fake_redis()

    @pytest.fixture
    def client(self, fake_redis):
        app = _make_rate_limit_app(max_requests=5, window_seconds=60)
        with _patch_redis(fake_redis):
            yield TestClient(app)

    def test_requests_within_limit_succeed(self, client):
        """Requests within the rate limit return 200."""
        for _ in range(5):
            response = client.get("/ping")
            assert response.status_code == 200

    def test_request_exceeding_limit_returns_429(self, client):
        """Request exceeding the rate limit returns 429."""
        for _ in range(5):
            client.get("/ping")
        response = client.get("/ping")
        assert response.status_code == 429

    def test_rate_limit_error_is_json(self, client):
        """Rate limit error response is structured JSON."""
        for _ in range(5):
            client.get("/ping")
        response = client.get("/ping")
        data = response.json()
        assert data["status_code"] == 429
        assert "detail" in data

    def test_rate_limit_includes_retry_after(self, client):
        """Rate limit response includes Retry-After header."""
        for _ in range(5):
            client.get("/ping")
        response = client.get("/ping")
        assert "retry-after" in response.headers

    def test_different_rate_limit_config(self, fake_redis):
        """Rate limiter respects custom max_requests configuration."""
        app = _make_rate_limit_app(max_requests=2, window_seconds=60)
        with _patch_redis(fake_redis):
            client = TestClient(app)
            # First 2 should pass
            assert client.get("/ping").status_code == 200
            assert client.get("/ping").status_code == 200
            # Third should be rejected
            assert client.get("/ping").status_code == 429


class TestRateLimitAuthRoutes:
    """Tests for stricter rate limits on auth routes."""

    @pytest.fixture
    def fake_redis(self):
        return _get_fake_redis()

    @pytest.fixture
    def client(self, fake_redis):
        app = _make_rate_limit_app(
            max_requests=100,
            window_seconds=60,
            route_limits=DEFAULT_ROUTE_LIMITS,
        )
        with _patch_redis(fake_redis):
            yield TestClient(app)

    def test_auth_route_has_stricter_limit(self, client):
        """Auth routes enforce the stricter 20 req/60s limit."""
        for i in range(20):
            response = client.get("/api/v1/auth/login")
            assert response.status_code == 200, f"Request {i + 1} failed unexpectedly"
        # 21st should be rejected
        response = client.get("/api/v1/auth/login")
        assert response.status_code == 429

    def test_api_route_uses_default_limit(self, fake_redis):
        """Non-auth API routes use the default 100 req/60s limit."""
        app = _make_rate_limit_app(
            max_requests=100,
            window_seconds=60,
            route_limits=DEFAULT_ROUTE_LIMITS,
        )
        with _patch_redis(fake_redis):
            client = TestClient(app)
            # Send 100 requests — all should succeed
            for i in range(100):
                response = client.get("/api/v1/items")
                assert response.status_code == 200, f"Request {i + 1} failed unexpectedly"
            # 101st should be rejected
            response = client.get("/api/v1/items")
            assert response.status_code == 429

    def test_non_api_route_uses_instance_defaults(self, fake_redis):
        """Routes outside /api/v1/ use the middleware's default limits."""
        app = _make_rate_limit_app(
            max_requests=3,
            window_seconds=60,
            route_limits=DEFAULT_ROUTE_LIMITS,
        )
        with _patch_redis(fake_redis):
            client = TestClient(app)
            for _ in range(3):
                assert client.get("/ping").status_code == 200
            assert client.get("/ping").status_code == 429


class TestRateLimitRedisFallback:
    """Tests for graceful degradation when Redis is unavailable."""

    def test_redis_unavailable_uses_local_fallback(self):
        """When Redis is down, in-process rate limiting kicks in."""
        app = _make_rate_limit_app(max_requests=2, window_seconds=60)
        # Patch from_url to raise — simulates Redis being down
        with patch(
            "redis.asyncio.from_url",
            side_effect=ConnectionError("Connection refused"),
        ):
            client = TestClient(app)
            # First 2 requests should pass (within limit)
            for _ in range(2):
                response = client.get("/ping")
                assert response.status_code == 200
            # 3rd request should be rate-limited by in-process fallback
            response = client.get("/ping")
            assert response.status_code == 429

    @pytest.mark.asyncio
    async def test_fallback_is_bounded_and_shared_counts_resume_after_cooldown(self):
        limiter = RateLimitMiddleware(app=None)
        limiter._max_local_entries = 2
        store = _get_fake_redis()
        with patch("redis.asyncio.from_url", side_effect=[ConnectionError(), store]) as connect:
            assert await limiter._get_redis() is None
            assert await limiter._get_redis() is None
            assert connect.call_count == 1
            for key in ("old", "active", "new", "active"):
                count, _ = limiter._local_hit(key, 60)
            assert count == 2
            assert len(limiter._local_counts) == 2
            assert "old" not in limiter._local_counts
            limiter._retry_redis_at = 0
            assert await limiter._get_redis() is store

    def test_redis_unavailable_logs_warning(self, caplog):
        """When Redis is unavailable, a warning is logged."""
        app = _make_rate_limit_app(max_requests=1, window_seconds=60)

        with caplog.at_level(logging.WARNING, logger="alchymine.api"):
            with patch(
                "redis.asyncio.from_url",
                side_effect=ConnectionError("Connection refused"),
            ):
                client = TestClient(app)
                client.get("/ping")

        warning_messages = [r.message for r in caplog.records if r.levelno >= logging.WARNING]
        assert any("Redis unavailable" in msg for msg in warning_messages)

    def test_failed_increments_use_the_same_bounded_local_limit(self, caplog):
        """A full shared store must not remove limits on every request."""
        backend = Mock()
        backend.ping = AsyncMock(return_value=True)
        execute = AsyncMock(side_effect=ConnectionError("private-driver-text"))
        backend.pipeline.return_value.execute = execute
        with _patch_redis(backend):
            client = TestClient(_make_rate_limit_app(max_requests=1, window_seconds=60))
            assert client.get("/ping").status_code == 200
            second = client.get("/ping")
            assert second.status_code == 429
            assert int(second.headers["Retry-After"]) > 0
            assert client.get("/health").status_code != 429
        execute.assert_awaited_once()
        assert "private-driver-text" not in caplog.text

    def test_ttl_lookup_error_does_not_undo_a_known_denial(self, caplog):
        backend = Mock()
        backend.ping = AsyncMock(return_value=True)
        backend.pipeline.return_value.execute = AsyncMock(return_value=[2, False])
        backend.ttl = AsyncMock(side_effect=ConnectionError("private-driver-text"))
        with _patch_redis(backend):
            client = TestClient(_make_rate_limit_app(max_requests=1, window_seconds=60))
            response = client.get("/ping")
            assert response.status_code == 429
            assert response.headers["Retry-After"] == "60"
        assert "private-driver-text" not in caplog.text
        assert "testclient" not in " ".join(
            r.message for r in caplog.records if r.name == "alchymine.api"
        )


class TestRateLimitSlidingWindow:
    """Tests for sliding window expiry behavior."""

    @pytest.fixture
    def fake_redis(self):
        return _get_fake_redis()

    def test_window_expiry_resets_counter(self, fake_redis):
        """After the window expires, the counter resets and requests succeed again."""
        app = _make_rate_limit_app(max_requests=2, window_seconds=1)
        with _patch_redis(fake_redis):
            client = TestClient(app)

            # Exhaust the limit
            assert client.get("/ping").status_code == 200
            assert client.get("/ping").status_code == 200
            assert client.get("/ping").status_code == 429

            # Simulate window expiry by deleting the Redis key
            # (fakeredis supports TTL but we cannot easily fast-forward time,
            #  so we manually expire the key to test the reset logic)
            loop = asyncio.new_event_loop()

            async def _expire_keys():
                keys = await fake_redis.keys("rate_limit:*")
                for key in keys:
                    await fake_redis.delete(key)

            loop.run_until_complete(_expire_keys())
            loop.close()

            # Now requests should succeed again
            assert client.get("/ping").status_code == 200
            assert client.get("/ping").status_code == 200

    def test_key_has_ttl_set(self, fake_redis):
        """Redis key gets a TTL equal to the window seconds."""
        window = 60
        app = _make_rate_limit_app(max_requests=100, window_seconds=window)
        with _patch_redis(fake_redis):
            client = TestClient(app)
            client.get("/ping")

        loop = asyncio.new_event_loop()

        async def _check_ttl():
            keys = await fake_redis.keys("rate_limit:*")
            assert len(keys) >= 1
            ttl = await fake_redis.ttl(keys[0])
            # TTL should be close to window (within a few seconds)
            assert 0 < ttl <= window

        loop.run_until_complete(_check_ttl())
        loop.close()

    def test_key_format_includes_ip_bucket_and_window(self, fake_redis):
        """Redis keys follow the format rate_limit:{ip}:{bucket}:{window}."""
        app = _make_rate_limit_app(max_requests=100, window_seconds=60)
        with _patch_redis(fake_redis):
            client = TestClient(app)
            client.get("/ping")

        loop = asyncio.new_event_loop()

        async def _check_key():
            keys = await fake_redis.keys("rate_limit:*")
            assert len(keys) >= 1
            key = keys[0]
            parts = key.split(":")
            assert parts[0] == "rate_limit"
            # Should have 4 parts: rate_limit, ip, bucket, window
            assert len(parts) == 4

        loop.run_until_complete(_check_key())
        loop.close()


class TestRateLimitStuckKeys:
    """A key orphaned without a TTL (process died between INCR and EXPIRE)
    must not count forever. Seen in prod: 127.0.0.1 /health key at 48k/100."""

    @pytest.fixture
    def fake_redis(self):
        return _get_fake_redis()

    def test_key_without_ttl_gets_one_on_next_request(self, fake_redis):
        app = _make_rate_limit_app(max_requests=5, window_seconds=60)
        key = "rate_limit:testclient:default:60"
        asyncio.run(fake_redis.set(key, 48463))  # no TTL, as left by a crash
        with _patch_redis(fake_redis):
            TestClient(app).get("/ping")
        ttl = asyncio.run(fake_redis.ttl(key))
        assert 0 < ttl <= 60

    def test_health_is_never_rate_limited(self, fake_redis):
        app = _make_rate_limit_app(max_requests=1, window_seconds=60)

        @app.get("/health")
        async def health():
            return {"status": "ok"}

        with _patch_redis(fake_redis):
            client = TestClient(app)
            for _ in range(5):
                assert client.get("/health").status_code == 200


class TestRateLimitSessionBootstrap:
    """Tests that GET /api/v1/auth/refresh/session gets its own bounded bucket
    without relaxing login, waitlist, refresh, non-GET methods, or child paths.
    """

    @staticmethod
    def _make_auth_surface_app():
        app = FastAPI()
        app.add_middleware(
            RateLimitMiddleware,
            max_requests=100,
            window_seconds=60,
            route_limits=DEFAULT_ROUTE_LIMITS,
        )

        @app.get("/api/v1/auth/refresh/session")
        async def refresh_session_get():
            return None

        @app.post("/api/v1/auth/refresh/session")
        async def refresh_session_post():
            return {"ok": True}

        @app.get("/api/v1/auth/refresh/session/extra")
        async def refresh_session_child():
            return {"ok": True}

        @app.post("/api/v1/auth/refresh")
        async def auth_refresh():
            return {"ok": True}

        @app.post("/api/v1/auth/login")
        async def auth_login():
            return {"ok": True}

        @app.post("/api/v1/auth/waitlist")
        async def auth_waitlist():
            return {"ok": True}

        return app

    def test_exact_get_session_bucket_is_bounded_and_isolated_from_auth(self):
        """60 GET /refresh/session requests succeed, 61st is 429, and /auth/login stays untouched."""
        fake_redis = _get_fake_redis()
        app = self._make_auth_surface_app()
        limit, _ = DEFAULT_EXACT_ROUTE_LIMITS[("GET", "/api/v1/auth/refresh/session")]
        assert limit == 60

        with _patch_redis(fake_redis):
            client = TestClient(app)
            for i in range(limit):
                resp = client.get("/api/v1/auth/refresh/session")
                assert resp.status_code == 200, f"Bootstrap request {i + 1} failed"
            assert client.get("/api/v1/auth/refresh/session").status_code == 429

            # Exhausting session bootstrap must not eat into the 20/min /auth/ bucket.
            for i in range(20):
                resp = client.post("/api/v1/auth/login")
                assert resp.status_code == 200, f"Login request {i + 1} failed"
            assert client.post("/api/v1/auth/login").status_code == 429

    def test_refresh_waitlist_post_and_child_paths_are_not_relaxed(self):
        """POST /refresh, POST /waitlist, POST /refresh/session, and subpaths stay strict."""
        limiter = RateLimitMiddleware(app=None, route_limits=DEFAULT_ROUTE_LIMITS)
        assert limiter._resolve_limits("/api/v1/auth/refresh/session", "GET") == (60, 60)
        assert limiter._resolve_limits("/api/v1/auth/refresh/session", "POST") == (20, 60)
        assert limiter._resolve_limits("/api/v1/auth/refresh/session/extra", "GET") == (20, 60)
        assert limiter._resolve_limits("/api/v1/auth/refresh", "POST") == (20, 60)
        assert limiter._resolve_limits("/api/v1/auth/login", "POST") == (20, 60)
        assert limiter._resolve_limits("/api/v1/auth/waitlist", "POST") == (6, 60)

        for method, path, expected_limit in [
            ("POST", "/api/v1/auth/waitlist", 6),
            ("POST", "/api/v1/auth/refresh", 20),
            ("POST", "/api/v1/auth/refresh/session", 20),
            ("GET", "/api/v1/auth/refresh/session/extra", 20),
        ]:
            fake_redis = _get_fake_redis()
            app = self._make_auth_surface_app()
            with _patch_redis(fake_redis):
                client = TestClient(app)
                for i in range(expected_limit):
                    resp = client.request(method, path)
                    assert resp.status_code == 200, f"{method} {path} #{i + 1} failed"
                assert client.request(method, path).status_code == 429

    def test_local_fallback_also_isolates_session_bootstrap_bucket(self):
        """In-process fallback applies the exact-read bucket separately from /auth/."""
        app = self._make_auth_surface_app()
        with patch("redis.asyncio.from_url", side_effect=ConnectionError("Redis down")):
            client = TestClient(app)
            for _ in range(60):
                assert client.get("/api/v1/auth/refresh/session").status_code == 200
            assert client.get("/api/v1/auth/refresh/session").status_code == 429
            for _ in range(20):
                assert client.post("/api/v1/auth/refresh").status_code == 200
            assert client.post("/api/v1/auth/refresh").status_code == 429

    def test_nginx_conf_isolates_exact_session_bootstrap_without_relaxing_auth(self):
        """Nginx classifies exact /api/v1/auth/refresh/session separately while keeping /auth/ strict."""
        from pathlib import Path

        nginx_conf = (
            Path(__file__).resolve().parent.parent.parent
            / "infrastructure"
            / "nginx"
            / "nginx.conf"
        ).read_text(encoding="utf-8")
        assert "zone=auth_session:" in nginx_conf
        assert "location = /api/v1/auth/refresh/session" in nginx_conf
        assert "limit_req zone=auth_session" in nginx_conf
        assert "limit_except GET OPTIONS" in nginx_conf
        assert "location ^~ /api/v1/auth/" in nginx_conf
        assert "location ^~ /api/" in nginx_conf
        assert "$proxy_add_x_forwarded_for" not in nginx_conf
        assert "limit_req zone=auth burst=10 nodelay;" in nginx_conf


@pytest.mark.parametrize(
    ("peer", "forwarded", "expected"),
    [
        ("172.18.0.3", "192.0.2.1, 198.51.100.8", "198.51.100.8"),
        ("172.18.0.3", "2001:0db8::1", "2001:db8::1"),
        ("172.18.0.3", "bad value", "172.18.0.3"),
        ("172.18.0.3", "fe80::1%zone", "172.18.0.3"),
        ("192.0.2.4", "198.51.100.1", "192.0.2.4"),
    ],
)
def test_rate_limit_uses_only_the_validated_edge_peer(peer, forwarded, expected):
    scope = {
        "type": "http",
        "client": (peer, 1234),
        "headers": [(b"x-forwarded-for", forwarded.encode())],
    }
    limiter = RateLimitMiddleware(FastAPI())
    assert limiter._get_client_ip(Request(scope)) == expected
