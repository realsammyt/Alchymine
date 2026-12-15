"""Health checks and a small set of API smoke tests with no live services."""

from __future__ import annotations

from collections.abc import Iterator
from unittest.mock import AsyncMock, patch

import pytest
import redis.asyncio as aioredis
from fastapi.testclient import TestClient

from alchymine.api.deps import get_db_engine
from alchymine.api.main import app
from alchymine.db.models import User
from alchymine.workers.tasks import _set_task_engine


@pytest.fixture
def client(api_sessions, api_db_loop) -> Iterator[TestClient]:
    async def seed() -> None:
        async with api_sessions() as session:
            session.add(User(id="user-1", email="registered@example.com", is_active=True))
            await session.commit()

    api_db_loop.run_until_complete(seed())
    _set_task_engine(get_db_engine())
    try:
        yield TestClient(app)
    finally:
        _set_task_engine(None)


@pytest.fixture
def redis_client():
    # Keep the real client's async context manager and close path. No socket
    # is opened because the only command is stubbed before entering it.
    redis = aioredis.from_url("redis://127.0.0.1:1")
    with (
        patch("redis.asyncio.from_url", return_value=redis),
        patch.object(redis, "ping", new_callable=AsyncMock) as ping,
        patch.object(redis, "aclose", wraps=redis.aclose) as close,
    ):
        yield redis
        ping.assert_awaited_once()
        close.assert_awaited_once()


def test_health_check(client: TestClient, redis_client) -> None:
    response = client.get("/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "healthy"
    assert data["db"] == data["redis"] == "ok"
    assert data["service"] == "alchymine-api"
    assert "version" in data


@pytest.mark.parametrize("failed", ["db", "redis"])
def test_unavailable_service_is_identified_without_logging_its_details(
    client: TestClient, redis_client, failed: str, caplog
):
    marker = "private-host-in-driver-error"
    error = ConnectionError(marker)
    if failed == "redis":
        redis_client.ping.side_effect = error
        response = client.get("/health")
    else:
        with patch("alchymine.api.deps.get_db_engine", side_effect=error):
            response = client.get("/health")

    assert response.status_code == 503
    data = response.json()
    assert data["status"] == "degraded"
    assert data[failed] == "unavailable"
    assert data["redis" if failed == "db" else "db"] == "ok"
    assert marker not in response.text
    assert marker not in caplog.text
    assert "ConnectionError" in caplog.text


def test_numerology_endpoint_exists(client: TestClient) -> None:
    response = client.get("/api/v1/numerology/John%20Smith?birth_date=1990-03-15")
    # May return 501 (not implemented) or 200 -- but not 404
    assert response.status_code in (200, 501)


def test_astrology_endpoint_exists(client: TestClient) -> None:
    response = client.get("/api/v1/astrology/1992-03-15")
    assert response.status_code == 200
    data = response.json()
    assert data["sun_sign"] == "Pisces"


def test_reports_post_returns_202(client: TestClient) -> None:
    response = client.post(
        "/api/v1/reports",
        json={
            "intake": {
                "full_name": "Maria Elena Vasquez",
                "birth_date": "1992-03-15",
                "intention": "family",
            },
        },
    )
    assert response.status_code == 202
    data = response.json()
    assert data["status"] == "pending"
    assert "id" in data


def test_reports_get_not_found(client: TestClient) -> None:
    response = client.get("/api/v1/reports/nonexistent-id")
    assert response.status_code == 404
