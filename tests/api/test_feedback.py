"""Tests for the feedback API router.

Covers public submission (POST /api/v1/feedback) and admin management
endpoints (GET /api/v1/admin/feedback, PATCH /api/v1/admin/feedback/{id}).

Uses the shared per-test SQLite fixture with real session handling. Only
admin requests that need a signed-in user override ``get_current_admin``.

Email notification is patched to a no-op to prevent real SMTP calls.
"""

from __future__ import annotations

from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient

from alchymine.api.auth import get_current_admin
from alchymine.api.main import app
from alchymine.db.models import User

# ── Helpers ────────────────────────────────────────────────────────────────


async def _make_admin_user(api_sessions) -> User:
    """Insert a real admin User row into the test DB."""
    async with api_sessions() as session:
        user = User(
            id="admin-test-1",
            email="admin@feedback.test",
            is_admin=True,
            is_active=True,
        )
        session.add(user)
        await session.commit()
        await session.refresh(user)
        return user


@pytest.fixture
def client(api_sessions, api_db_loop, monkeypatch) -> TestClient:
    admin_user = api_db_loop.run_until_complete(_make_admin_user(api_sessions))
    monkeypatch.setitem(app.dependency_overrides, get_current_admin, lambda: admin_user)
    return TestClient(app)


# ── POST /api/v1/feedback ──────────────────────────────────────────────────


class TestSubmitFeedback:
    """Tests for POST /api/v1/feedback (public, no auth required)."""

    def test_submit_feedback_anonymous(self, client: TestClient) -> None:
        """Anonymous submission with category + message should return 201."""
        with patch(
            "alchymine.email.send_feedback_notification_email", new=AsyncMock(return_value=True)
        ):
            response = client.post(
                "/api/v1/feedback",
                json={"category": "bug", "message": "Something is broken on the home page."},
            )
        assert response.status_code == 201
        data = response.json()
        assert data["category"] == "bug"
        assert data["message"] == "Something is broken on the home page."
        assert data["status"] == "new"
        assert data["email"] is None
        assert "id" in data
        assert "created_at" in data
        assert "updated_at" in data

    def test_private_validation_failure(self, client: TestClient) -> None:
        response = client.post(
            "/api/v1/feedback",
            json={"email": "private-address@", "message": "private"},
        )
        assert response.status_code == 422
        assert "private" not in response.text
        assert response.headers["cache-control"] == "no-store"

    def test_submit_feedback_with_email(self, client: TestClient) -> None:
        """Submission with optional email should persist and return the email."""
        with patch(
            "alchymine.email.send_feedback_notification_email", new=AsyncMock(return_value=True)
        ):
            response = client.post(
                "/api/v1/feedback",
                json={
                    "category": "feature",
                    "message": "Please add dark mode to the dashboard.",
                    "email": "user@example.com",
                },
            )
        assert response.status_code == 201
        data = response.json()
        assert data["email"] == "user@example.com"
        assert data["category"] == "feature"

    def test_submit_feedback_invalid_category_coerced(self, client: TestClient) -> None:
        """An unrecognised category value should be coerced to 'general'."""
        with patch(
            "alchymine.email.send_feedback_notification_email", new=AsyncMock(return_value=True)
        ):
            response = client.post(
                "/api/v1/feedback",
                json={
                    "category": "totally-invalid-category",
                    "message": "This is my feedback message.",
                },
            )
        assert response.status_code == 201
        assert response.json()["category"] == "general"

    def test_submit_feedback_message_too_short(self, client: TestClient) -> None:
        """A message shorter than 10 characters should return 422."""
        response = client.post(
            "/api/v1/feedback",
            json={"category": "general", "message": "Short"},
        )
        assert response.status_code == 422


# ── GET /api/v1/admin/feedback ─────────────────────────────────────────────


class TestAdminListFeedback:
    """Tests for GET /api/v1/admin/feedback."""

    def _seed_entry(
        self, client: TestClient, *, message: str = "Test feedback entry here.", **kwargs
    ) -> dict:
        """Submit a feedback entry and return the response dict."""
        payload = {"category": "general", "message": message, **kwargs}
        with patch(
            "alchymine.email.send_feedback_notification_email", new=AsyncMock(return_value=True)
        ):
            resp = client.post("/api/v1/feedback", json=payload)
        assert resp.status_code == 201
        return resp.json()

    def test_admin_list_feedback(self, client: TestClient) -> None:
        """Admin can list feedback; seeded entry should appear in the response."""
        self._seed_entry(client, message="Admin list test entry here.")
        response = client.get("/api/v1/admin/feedback")
        assert response.status_code == 200
        data = response.json()
        assert "entries" in data
        assert "total" in data
        assert "page" in data
        assert "per_page" in data
        assert data["total"] >= 1
        assert isinstance(data["entries"], list)

    def test_admin_list_feedback_filter_by_status(self, client: TestClient) -> None:
        """Filtering by status=new should return only entries with that status."""
        self._seed_entry(client, message="Status filter test entry here.")
        response = client.get("/api/v1/admin/feedback?status=new")
        assert response.status_code == 200
        data = response.json()
        assert data["total"] >= 1
        for entry in data["entries"]:
            assert entry["status"] == "new"


# ── PATCH /api/v1/admin/feedback/{id} ─────────────────────────────────────


class TestAdminPatchFeedback:
    """Tests for PATCH /api/v1/admin/feedback/{entry_id}."""

    def _seed_entry(self, client: TestClient) -> int:
        """Submit a feedback entry and return its id."""
        with patch(
            "alchymine.email.send_feedback_notification_email", new=AsyncMock(return_value=True)
        ):
            resp = client.post(
                "/api/v1/feedback",
                json={"category": "general", "message": "Patch test feedback entry here."},
            )
        assert resp.status_code == 201
        return resp.json()["id"]

    def test_admin_patch_feedback_status(self, client: TestClient) -> None:
        """Admin can update status and add an admin_note; changes persist in response."""
        entry_id = self._seed_entry(client)
        response = client.patch(
            f"/api/v1/admin/feedback/{entry_id}",
            json={"status": "reviewed", "admin_note": "Acknowledged and logged."},
        )
        assert response.status_code == 200
        data = response.json()
        assert data["status"] == "reviewed"
        assert data["admin_note"] == "Acknowledged and logged."
        assert data["id"] == entry_id

    def test_admin_patch_feedback_invalid_status(self, client: TestClient) -> None:
        """PATCH with an invalid status value should return 422."""
        entry_id = self._seed_entry(client)
        response = client.patch(
            f"/api/v1/admin/feedback/{entry_id}",
            json={"status": "not-a-real-status"},
        )
        assert response.status_code == 422


# ── Auth guards ────────────────────────────────────────────────────────────


class TestAdminAuthGuards:
    """Admin endpoints must reject unauthenticated callers."""

    def test_admin_list_requires_auth(self) -> None:
        """GET /admin/feedback without auth should return 401."""
        tc = TestClient(app, raise_server_exceptions=False)
        response = tc.get("/api/v1/admin/feedback")
        assert response.status_code in (401, 403)

    def test_admin_patch_requires_auth(self) -> None:
        """PATCH /admin/feedback/{id} without auth should return 401."""
        tc = TestClient(app, raise_server_exceptions=False)
        response = tc.patch("/api/v1/admin/feedback/1", json={"status": "reviewed"})
        assert response.status_code in (401, 403)
