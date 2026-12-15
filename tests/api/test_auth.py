"""Tests for JWT authentication — registration, login, token management, and protected endpoints.

Uses an in-memory SQLite database so no external services are needed.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import bcrypt
import jwt
import pytest
from fastapi.testclient import TestClient

from alchymine.api.auth import (
    JWT_ALGORITHM,
    JWT_SECRET_KEY,
    create_access_token,
    create_refresh_token,
    decode_token,
    hash_password,
    verify_password,
)
from alchymine.api.main import app
from alchymine.api.routers import auth as auth_router
from alchymine.api.routers.auth import get_db
from alchymine.db.models import InviteCode

# ─── Constants ────────────────────────────────────────────────────────────

_TEST_INVITE_CODE = "test-invite-code"
_FAST_BCRYPT_ROUNDS = 4


def _fast_bcrypt_hash(password: str) -> str:
    """Hash with real bcrypt at minimum cost (4 rounds) for non-hashing endpoint tests."""
    return bcrypt.hashpw(
        password.encode("utf-8"),
        bcrypt.gensalt(rounds=_FAST_BCRYPT_ROUNDS),
    ).decode("utf-8")


# ─── Fixtures ─────────────────────────────────────────────────────────────


@pytest.fixture
def _seed_invite(api_db_loop, api_sessions):
    """Seed only the endpoint tests that use the registration flow."""

    async def seed() -> None:
        async with api_sessions() as session:
            session.add(InviteCode(code=_TEST_INVITE_CODE, max_uses=1000, is_active=True))
            await session.commit()

    api_db_loop.run_until_complete(seed())


@pytest.fixture
def _fast_router_bcrypt(monkeypatch: pytest.MonkeyPatch) -> None:
    """Use real 4-round bcrypt in the auth router for tests unrelated to hashing cost.

    Leaves ``bcrypt``, ``alchymine.api.auth.hash_password``, and ``verify_password``
    untouched; pytest's ``monkeypatch`` automatically restores ``auth_router.hash_password``
    on teardown.
    """
    monkeypatch.setattr(auth_router, "hash_password", _fast_bcrypt_hash)


@pytest.fixture
def client(_seed_invite) -> TestClient:
    """Return a test client for the FastAPI app."""
    return TestClient(app)


@pytest.fixture
def registered_user(client: TestClient) -> dict:
    """Register a test user and return the response data including tokens."""
    response = client.post(
        "/api/v1/auth/register",
        json={
            "email": "test@example.com",
            "password": "securepassword123",
            "promo_code": _TEST_INVITE_CODE,
        },
    )
    assert response.status_code == 201
    return response.json()


# ─── Password Hashing Tests ──────────────────────────────────────────────


class TestPasswordHashing:
    """Tests for hash_password and verify_password utilities."""

    def test_hash_password_returns_bcrypt_hash(self):
        """hash_password should return a bcrypt-formatted hash string."""
        hashed = hash_password("my-secret")
        assert hashed.startswith("$2")
        assert hashed.split("$")[2] == bcrypt.gensalt().decode().split("$")[2]
        assert len(hashed) > 50

    def test_verify_password_correct(self):
        """verify_password should return True for a matching password."""
        hashed = hash_password("correct-password")
        assert verify_password("correct-password", hashed) is True

    def test_verify_password_incorrect(self):
        """verify_password should return False for a wrong password."""
        hashed = hash_password("correct-password")
        assert verify_password("wrong-password", hashed) is False

    def test_hash_password_unique_salts(self):
        """Two calls to hash_password with the same input should produce different hashes."""
        hash1 = hash_password("same-password")
        hash2 = hash_password("same-password")
        assert hash1 != hash2


# ─── Token Tests ──────────────────────────────────────────────────────────


class TestTokens:
    """Tests for JWT token creation and decoding."""

    def test_create_access_token(self):
        """create_access_token should return a valid JWT with 'access' type."""
        token = create_access_token({"sub": "user-123", "email": "a@b.com"})
        payload = jwt.decode(token, JWT_SECRET_KEY, algorithms=[JWT_ALGORITHM])
        assert payload["sub"] == "user-123"
        assert payload["type"] == "access"
        assert "exp" in payload

    def test_create_refresh_token(self):
        """create_refresh_token should return a valid JWT with 'refresh' type."""
        token = create_refresh_token({"sub": "user-123", "email": "a@b.com"})
        payload = jwt.decode(token, JWT_SECRET_KEY, algorithms=[JWT_ALGORITHM])
        assert payload["sub"] == "user-123"
        assert payload["type"] == "refresh"
        assert "exp" in payload

    def test_access_token_custom_expiry(self):
        """create_access_token should respect a custom expires_delta."""
        token = create_access_token(
            {"sub": "user-123"},
            expires_delta=timedelta(minutes=5),
        )
        payload = jwt.decode(token, JWT_SECRET_KEY, algorithms=[JWT_ALGORITHM])
        exp = datetime.fromtimestamp(payload["exp"], tz=UTC)
        now = datetime.now(UTC)
        # Should expire within ~5 minutes from now (with 10s tolerance)
        delta = exp - now
        assert timedelta(minutes=4, seconds=50) < delta < timedelta(minutes=5, seconds=10)

    def test_decode_token_valid(self):
        """decode_token should return the payload for a valid token."""
        token = create_access_token({"sub": "user-456"})
        payload = decode_token(token)
        assert payload["sub"] == "user-456"

    def test_decode_token_expired(self):
        """decode_token should raise HTTPException for an expired token."""
        token = create_access_token(
            {"sub": "user-123"},
            expires_delta=timedelta(seconds=-1),
        )
        with pytest.raises(Exception) as exc_info:
            decode_token(token)
        assert exc_info.value.status_code == 401

    def test_decode_token_invalid(self):
        """decode_token should raise HTTPException for a garbage token."""
        with pytest.raises(Exception) as exc_info:
            decode_token("not.a.valid.jwt")
        assert exc_info.value.status_code == 401

    def test_decode_token_wrong_secret(self):
        """decode_token should reject a token signed with a different secret."""
        token = jwt.encode(
            {"sub": "user-123", "exp": datetime.now(UTC) + timedelta(hours=1)},
            "different-signing-key-for-the-rejection-case",
            algorithm=JWT_ALGORITHM,
        )
        with pytest.raises(Exception) as exc_info:
            decode_token(token)
        assert exc_info.value.status_code == 401


# ─── Registration Tests ──────────────────────────────────────────────────


class TestRegister:
    """Tests for POST /api/v1/auth/register."""

    def test_register_success(self, client: TestClient):
        """Registering a new user should return 201 with access and refresh tokens."""
        response = client.post(
            "/api/v1/auth/register",
            json={
                "email": "new@example.com",
                "password": "password123",
                "promo_code": _TEST_INVITE_CODE,
            },
        )
        assert response.status_code == 201
        data = response.json()
        assert "access_token" in data
        assert "refresh_token" in data
        assert data["token_type"] == "bearer"  # noqa: S105 - authentication scheme

    def test_register_duplicate_email(self, client: TestClient):
        """Registering with an already-used email should return 409."""
        payload = {
            "email": "dup@example.com",
            "password": "password123",
            "promo_code": _TEST_INVITE_CODE,
        }
        response1 = client.post("/api/v1/auth/register", json=payload)
        assert response1.status_code == 201

        response2 = client.post("/api/v1/auth/register", json=payload)
        assert response2.status_code == 409
        assert "already registered" in response2.json()["detail"].lower()

    def test_register_short_password(self, client: TestClient):
        """Registering with a password shorter than 8 characters should return 422."""
        response = client.post(
            "/api/v1/auth/register",
            json={"email": "short@example.com", "password": "abc", "promo_code": _TEST_INVITE_CODE},
        )
        assert response.status_code == 422

    def test_register_invalid_email(self, client: TestClient):
        """Registering with an invalid email should return 422."""
        response = client.post(
            "/api/v1/auth/register",
            json={
                "email": "not-an-email",
                "password": "password123",
                "promo_code": _TEST_INVITE_CODE,
            },
        )
        assert response.status_code == 422

    def test_register_missing_fields(self, client: TestClient):
        """Registering with missing fields should return 422."""
        response = client.post("/api/v1/auth/register", json={})
        assert response.status_code == 422

    def test_register_invalid_promo_code(self, client: TestClient):
        """Registering with a wrong promo code should return 403."""
        response = client.post(
            "/api/v1/auth/register",
            json={
                "email": "promo@example.com",
                "password": "password123",
                "promo_code": "wrongcode",
            },
        )
        assert response.status_code == 403
        assert "invalid" in response.json()["detail"].lower()

    def test_register_missing_promo_code(self, client: TestClient):
        """Registering without a promo code should return 422."""
        response = client.post(
            "/api/v1/auth/register",
            json={"email": "nopromo@example.com", "password": "password123"},
        )
        assert response.status_code == 422


# ─── Login Tests ──────────────────────────────────────────────────────────


class TestLogin:
    """Tests for POST /api/v1/auth/login."""

    def test_login_success(self, client: TestClient, registered_user: dict):
        """Logging in with correct credentials should return tokens."""
        response = client.post(
            "/api/v1/auth/login",
            json={"email": "test@example.com", "password": "securepassword123"},
        )
        assert response.status_code == 200
        data = response.json()
        assert "access_token" in data
        assert "refresh_token" in data
        assert data["token_type"] == "bearer"  # noqa: S105 - authentication scheme

    def test_login_wrong_password(self, client: TestClient, registered_user: dict):
        """Logging in with the wrong password should return 401."""
        response = client.post(
            "/api/v1/auth/login",
            json={"email": "test@example.com", "password": "wrong-password"},
        )
        assert response.status_code == 401
        assert "invalid" in response.json()["detail"].lower()

    def test_login_nonexistent_user(self, client: TestClient):
        """Logging in with an unregistered email should return 401."""
        response = client.post(
            "/api/v1/auth/login",
            json={"email": "nobody@example.com", "password": "password123"},
        )
        assert response.status_code == 401


# ─── Protected Endpoint Tests ─────────────────────────────────────────────


@pytest.mark.usefixtures("_fast_router_bcrypt")
class TestProtectedEndpoint:
    """Tests for GET /api/v1/auth/me (requires authentication)."""

    def test_me_with_valid_token(self, client: TestClient, registered_user: dict):
        """GET /me with a valid token should return user info."""
        token = registered_user["access_token"]
        response = client.get(
            "/api/v1/auth/me",
            headers={"Authorization": f"Bearer {token}"},
        )
        assert response.status_code == 200
        data = response.json()
        assert data["email"] == "test@example.com"
        assert "id" in data
        assert "version" in data

    def test_me_without_token(self, client: TestClient):
        """GET /me without a token should return 401."""
        response = client.get("/api/v1/auth/me")
        assert response.status_code == 401

    def test_me_with_invalid_token(self, client: TestClient):
        """GET /me with a garbage token should return 401."""
        response = client.get(
            "/api/v1/auth/me",
            headers={"Authorization": "Bearer invalid-token-here"},
        )
        assert response.status_code == 401

    def test_me_with_refresh_token_rejected(self, client: TestClient, registered_user: dict):
        """GET /me with a refresh token (instead of access token) should return 401."""
        refresh_token = registered_user["refresh_token"]
        response = client.get(
            "/api/v1/auth/me",
            headers={"Authorization": f"Bearer {refresh_token}"},
        )
        assert response.status_code == 401
        assert "token type" in response.json()["detail"].lower()

    def test_me_with_expired_token(self, client: TestClient, registered_user: dict):
        """GET /me with an expired token should return 401."""
        # Decode the original token to get the user's sub claim
        original = decode_token(registered_user["access_token"])
        # Create a token that already expired
        expired_token = create_access_token(
            {"sub": original["sub"], "email": original.get("email")},
            expires_delta=timedelta(seconds=-1),
        )
        response = client.get(
            "/api/v1/auth/me",
            headers={"Authorization": f"Bearer {expired_token}"},
        )
        assert response.status_code == 401


# ─── Refresh Token Tests ─────────────────────────────────────────────────


@pytest.mark.usefixtures("_fast_router_bcrypt")
class TestRefresh:
    """Tests for POST /api/v1/auth/refresh."""

    def test_refresh_success(self, client: TestClient, registered_user: dict):
        """Refreshing with a valid refresh token should return new tokens."""
        response = client.post(
            "/api/v1/auth/refresh",
            json={"refresh_token": registered_user["refresh_token"]},
        )
        assert response.status_code == 200
        data = response.json()
        assert "access_token" in data
        assert "refresh_token" in data

    def test_refresh_with_access_token_rejected(self, client: TestClient, registered_user: dict):
        """Using an access token as a refresh token should be rejected."""
        response = client.post(
            "/api/v1/auth/refresh",
            json={"refresh_token": registered_user["access_token"]},
        )
        assert response.status_code == 401

    def test_refresh_with_invalid_token(self, client: TestClient):
        """Refreshing with a garbage token should return 401."""
        response = client.post(
            "/api/v1/auth/refresh",
            json={"refresh_token": "invalid-token"},
        )
        assert response.status_code == 401

    def test_refresh_new_token_works(self, client: TestClient, registered_user: dict):
        """The new access token from a refresh should work on protected endpoints."""
        # Refresh
        refresh_resp = client.post(
            "/api/v1/auth/refresh",
            json={"refresh_token": registered_user["refresh_token"]},
        )
        assert refresh_resp.status_code == 200
        new_access = refresh_resp.json()["access_token"]

        # Use the new access token
        me_resp = client.get(
            "/api/v1/auth/me",
            headers={"Authorization": f"Bearer {new_access}"},
        )
        assert me_resp.status_code == 200
        assert me_resp.json()["email"] == "test@example.com"

    def test_refresh_with_missing_token_rejected(self, client: TestClient):
        """Refreshing without a token in body or cookie should return 401."""
        response = client.post(
            "/api/v1/auth/refresh",
            json={},
        )
        assert response.status_code == 401


# ─── Cookie Tests ─────────────────────────────────────────────────────────


@pytest.mark.usefixtures("_fast_router_bcrypt")
class TestAuthCookies:
    """Tests that login and register set httpOnly auth cookies."""

    def test_login_sets_cookies(self, client: TestClient, registered_user: dict):
        """Login should set access_token and refresh_token cookies."""
        response = client.post(
            "/api/v1/auth/login",
            json={"email": "test@example.com", "password": "securepassword123"},
        )
        assert response.status_code == 200
        assert "access_token" in response.cookies
        assert "refresh_token" in response.cookies

    def test_register_sets_cookies(self, client: TestClient):
        """Register should set access_token and refresh_token cookies."""
        response = client.post(
            "/api/v1/auth/register",
            json={
                "email": "cookie@example.com",
                "password": "password123",
                "promo_code": _TEST_INVITE_CODE,
            },
        )
        assert response.status_code == 201
        assert "access_token" in response.cookies
        assert "refresh_token" in response.cookies

    def test_me_with_cookie_auth(self, client: TestClient, registered_user: dict):
        """GET /me should accept the access_token cookie instead of Bearer header."""
        # Log in to obtain cookies
        login_resp = client.post(
            "/api/v1/auth/login",
            json={"email": "test@example.com", "password": "securepassword123"},
        )
        assert login_resp.status_code == 200
        cookie_value = login_resp.cookies["access_token"]

        # Use cookie instead of Authorization header
        response = client.get(
            "/api/v1/auth/me",
            cookies={"access_token": cookie_value},
        )
        assert response.status_code == 200
        assert response.json()["email"] == "test@example.com"

    def test_logout_clears_cookies(self, client: TestClient, registered_user: dict):
        """POST /auth/logout should clear auth cookies."""
        response = client.post("/api/v1/auth/logout")
        assert response.status_code == 200
        assert response.json()["message"] == "Logged out successfully."


# ─── Forgot Password Tests ──────────────────────────────────────────────


@pytest.mark.usefixtures("_fast_router_bcrypt")
class TestForgotPassword:
    """Tests for POST /api/v1/auth/forgot-password."""

    def test_forgot_password_existing_email(self, client: TestClient, registered_user: dict):
        """Requesting a reset for an existing email should return 200 with a message."""
        response = client.post(
            "/api/v1/auth/forgot-password",
            json={"email": "test@example.com"},
        )
        assert response.status_code == 200
        assert "message" in response.json()

    def test_forgot_password_nonexistent_email(self, client: TestClient):
        """Requesting a reset for a non-existent email should still return 200 (no enumeration)."""
        response = client.post(
            "/api/v1/auth/forgot-password",
            json={"email": "nobody@example.com"},
        )
        assert response.status_code == 200
        assert "message" in response.json()

    def test_forgot_password_invalid_email(self, client: TestClient):
        """Requesting a reset with an invalid email should return 422."""
        response = client.post(
            "/api/v1/auth/forgot-password",
            json={"email": "not-an-email"},
        )
        assert response.status_code == 422


# ─── Reset Password Tests ───────────────────────────────────────────────


class TestResetPassword:
    """Tests for POST /api/v1/auth/reset-password."""

    def test_reset_password_invalid_token(self, client: TestClient):
        """Resetting with a bad token should return 400."""
        response = client.post(
            "/api/v1/auth/reset-password",
            json={"token": "bad-token", "new_password": "newpassword123"},
        )
        assert response.status_code == 400
        assert "invalid" in response.json()["detail"].lower()

    def test_reset_password_short_password(self, client: TestClient):
        """Resetting with a password shorter than 8 characters should return 422."""
        response = client.post(
            "/api/v1/auth/reset-password",
            json={"token": "some-token", "new_password": "abc"},
        )
        assert response.status_code == 422

    def test_forgot_then_reset_flow(self, client: TestClient, registered_user: dict):
        """Full flow: forgot → set known token in DB → reset → login with new password."""
        import secrets

        from sqlalchemy import select

        from alchymine.api.routers.auth import _hash_reset_token
        from alchymine.db.models import User

        # Step 1: Request reset (creates a token in the DB)
        response = client.post(
            "/api/v1/auth/forgot-password",
            json={"email": "test@example.com"},
        )
        assert response.status_code == 200

        # Step 2: Generate a known token and inject it into the DB
        # (we can't intercept the server-logged token)
        raw_token = secrets.token_urlsafe(32)
        token_hash = _hash_reset_token(raw_token)

        # The application dependency is bound to this test's private database.
        import asyncio

        async def _set_token() -> None:
            async for db in get_db():
                result = await db.execute(select(User).where(User.email == "test@example.com"))
                user = result.scalar_one()
                user.password_reset_token = token_hash
                user.password_reset_expires = datetime.now(UTC) + timedelta(hours=1)
                await db.commit()

        asyncio.run(_set_token())

        # Step 3: Reset the password
        reset_resp = client.post(
            "/api/v1/auth/reset-password",
            json={"token": raw_token, "new_password": "brand-new-password"},
        )
        assert reset_resp.status_code == 200

        # Step 4: Login with the new password
        login_resp = client.post(
            "/api/v1/auth/login",
            json={"email": "test@example.com", "password": "brand-new-password"},
        )
        assert login_resp.status_code == 200
        assert "access_token" in login_resp.json()

        # Step 5: Old password no longer works
        old_login = client.post(
            "/api/v1/auth/login",
            json={"email": "test@example.com", "password": "securepassword123"},
        )
        assert old_login.status_code == 401

        # Step 6: Token is single-use — reusing it fails
        reuse_resp = client.post(
            "/api/v1/auth/reset-password",
            json={"token": raw_token, "new_password": "another-password"},
        )
        assert reuse_resp.status_code == 400


# ─── Token Revocation Tests ──────────────────────────────────────────────


@pytest.mark.usefixtures("_fast_router_bcrypt")
class TestTokenRevocationOnPasswordReset:
    """Tests that refresh tokens issued before a password reset are invalidated."""

    def test_refresh_token_revoked_after_password_reset(
        self, client: TestClient, registered_user: dict
    ):
        """A refresh token obtained before a password reset should be rejected."""
        import asyncio
        import secrets

        from sqlalchemy import select

        from alchymine.api.routers.auth import _hash_reset_token
        from alchymine.db.models import User

        old_refresh_token = registered_user["refresh_token"]

        # Verify the old refresh token works before the reset
        pre_reset_resp = client.post(
            "/api/v1/auth/refresh",
            json={"refresh_token": old_refresh_token},
        )
        assert pre_reset_resp.status_code == 200

        # Trigger a password reset via the forgot/reset flow
        client.post(
            "/api/v1/auth/forgot-password",
            json={"email": "test@example.com"},
        )

        raw_token = secrets.token_urlsafe(32)
        token_hash = _hash_reset_token(raw_token)

        async def _set_reset_token() -> None:
            async for db in get_db():
                result = await db.execute(select(User).where(User.email == "test@example.com"))
                user = result.scalar_one()
                user.password_reset_token = token_hash
                user.password_reset_expires = datetime.now(UTC) + timedelta(hours=1)
                await db.commit()

        asyncio.run(_set_reset_token())

        reset_resp = client.post(
            "/api/v1/auth/reset-password",
            json={"token": raw_token, "new_password": "brand-new-password-2"},
        )
        assert reset_resp.status_code == 200

        # The old refresh token should now be rejected
        post_reset_resp = client.post(
            "/api/v1/auth/refresh",
            json={"refresh_token": old_refresh_token},
        )
        assert post_reset_resp.status_code == 401
        assert "revoked" in post_reset_resp.json()["detail"].lower()

    def test_new_refresh_token_works_after_password_reset(
        self, client: TestClient, registered_user: dict
    ):
        """A refresh token issued after a password reset should be accepted."""
        import asyncio
        import secrets

        from sqlalchemy import select

        from alchymine.api.routers.auth import _hash_reset_token
        from alchymine.db.models import User

        client.post("/api/v1/auth/forgot-password", json={"email": "test@example.com"})

        raw_token = secrets.token_urlsafe(32)
        token_hash = _hash_reset_token(raw_token)

        async def _set_reset_token() -> None:
            async for db in get_db():
                result = await db.execute(select(User).where(User.email == "test@example.com"))
                user = result.scalar_one()
                user.password_reset_token = token_hash
                user.password_reset_expires = datetime.now(UTC) + timedelta(hours=1)
                await db.commit()

        asyncio.run(_set_reset_token())

        client.post(
            "/api/v1/auth/reset-password",
            json={"token": raw_token, "new_password": "post-reset-password"},
        )

        # Shift password_changed_at 2 seconds into the past so the next
        # login token's ``iat`` falls strictly after it — no sleep needed.
        async def _backdate_password_changed() -> None:
            async for db in get_db():
                result = await db.execute(select(User).where(User.email == "test@example.com"))
                user = result.scalar_one()
                user.password_changed_at = user.password_changed_at - timedelta(seconds=2)
                await db.commit()

        asyncio.run(_backdate_password_changed())

        # Log in with the new password to get a fresh refresh token
        login_resp = client.post(
            "/api/v1/auth/login",
            json={"email": "test@example.com", "password": "post-reset-password"},
        )
        assert login_resp.status_code == 200
        new_refresh_token = login_resp.json()["refresh_token"]

        # New refresh token should work
        refresh_resp = client.post(
            "/api/v1/auth/refresh",
            json={"refresh_token": new_refresh_token},
        )
        assert refresh_resp.status_code == 200
        assert "access_token" in refresh_resp.json()


# ─── Password Reset Email Tests ─────────────────────────────────────────


@pytest.mark.usefixtures("_fast_router_bcrypt")
class TestPasswordResetEmail:
    """Tests that the forgot-password endpoint integrates with the email service."""

    def test_forgot_password_calls_email_service(self, client: TestClient, registered_user: dict):
        """Requesting a reset for an existing email should schedule the email task."""
        from unittest.mock import AsyncMock, patch

        mock_send = AsyncMock(return_value=True)
        with patch("alchymine.api.routers.auth.send_password_reset_email", mock_send):
            response = client.post(
                "/api/v1/auth/forgot-password",
                json={"email": "test@example.com"},
            )
        assert response.status_code == 200
        mock_send.assert_called_once()
        call_args = mock_send.call_args
        assert call_args[0][0] == "test@example.com"
        # Second arg is the raw token string
        assert isinstance(call_args[0][1], str)
        assert len(call_args[0][1]) > 0

    def test_forgot_password_nonexistent_email_no_email_sent(self, client: TestClient):
        """Requesting a reset for a non-existent email should NOT call the email service."""
        from unittest.mock import AsyncMock, patch

        mock_send = AsyncMock(return_value=True)
        with patch("alchymine.api.routers.auth.send_password_reset_email", mock_send):
            response = client.post(
                "/api/v1/auth/forgot-password",
                json={"email": "nobody@example.com"},
            )
        assert response.status_code == 200
        mock_send.assert_not_called()

    def test_forgot_password_email_failure_still_returns_success(
        self, client: TestClient, registered_user: dict
    ):
        """Even if the email service fails, the endpoint should still return 200."""
        from unittest.mock import AsyncMock, patch

        mock_send = AsyncMock(return_value=False)
        with patch("alchymine.api.routers.auth.send_password_reset_email", mock_send):
            response = client.post(
                "/api/v1/auth/forgot-password",
                json={"email": "test@example.com"},
            )
        assert response.status_code == 200
        assert "message" in response.json()
        mock_send.assert_called_once()


# ─── Account Integrity Tests (#319) ──────────────────────────────────────


@pytest.mark.usefixtures("_seed_invite", "_fast_router_bcrypt")
class TestAccountIntegrity:
    """Issue #319 choice (a): live tokens for deleted or disabled accounts fail.

    Uses the real, non-overridden ``get_current_user``, ``get_current_account``,
    and ``get_current_admin`` dependencies end to end.
    """

    _SAMPLE_PROFILE = {
        "full_name": "Synthetic Beta User",
        "birth_date": "1992-03-15",
        "intention": "clarity",
    }

    @staticmethod
    def _user_exists(user_id: str) -> bool:
        import asyncio

        from sqlalchemy import select

        from alchymine.db.models import User

        async def _check() -> bool:
            async for db in get_db():
                result = await db.execute(select(User.id).where(User.id == user_id))
                return result.scalar_one_or_none() is not None
            return False

        return asyncio.run(_check())

    @staticmethod
    def _update_user_flags(
        user_id: str,
        *,
        is_active: bool | None = None,
        is_admin: bool | None = None,
    ) -> None:
        import asyncio

        from sqlalchemy import select

        from alchymine.db.models import User

        async def _mutate() -> None:
            async for db in get_db():
                result = await db.execute(select(User).where(User.id == user_id))
                user = result.scalar_one()
                if is_active is not None:
                    user.is_active = is_active
                if is_admin is not None:
                    user.is_admin = is_admin
                await db.commit()

        asyncio.run(_mutate())

    def test_deleted_account_bearer_token_fails_routes_and_cannot_resurrect_profile(
        self, registered_user: dict
    ):
        """DELETE /profile followed by POST /profile with a still-valid Bearer token is 401."""
        token = registered_user["access_token"]
        user_id = decode_token(token)["sub"]
        headers = {"Authorization": f"Bearer {token}"}

        # Use a clean client with no cookies to isolate Bearer auth.
        bearer_client = TestClient(app)

        # Active registered user can save intake, read /me, practices, and purpose.
        assert (
            bearer_client.post(
                "/api/v1/profile", json=self._SAMPLE_PROFILE, headers=headers
            ).status_code
            == 200
        )
        assert bearer_client.get("/api/v1/auth/me", headers=headers).status_code == 200
        assert bearer_client.get("/api/v1/practices", headers=headers).status_code == 200
        assert bearer_client.get("/api/v1/purpose", headers=headers).status_code == 200

        # Delete the account/profile.
        del_resp = bearer_client.delete(f"/api/v1/profile/{user_id}", headers=headers)
        assert del_resp.status_code == 200
        assert not self._user_exists(user_id)

        # Still-valid token must fail POST /profile and never resurrect a bare users row.
        resurrect_resp = bearer_client.post(
            "/api/v1/profile", json=self._SAMPLE_PROFILE, headers=headers
        )
        assert resurrect_resp.status_code == 401
        assert not self._user_exists(user_id)

        # Ordinary get_current_user routes and get_current_account routes all reject 401.
        assert bearer_client.get(f"/api/v1/profile/{user_id}", headers=headers).status_code == 401
        assert (
            bearer_client.put(
                f"/api/v1/profile/{user_id}/intake",
                json={"data": {"intention": "focus"}},
                headers=headers,
            ).status_code
            == 401
        )
        assert (
            bearer_client.delete(f"/api/v1/profile/{user_id}", headers=headers).status_code == 401
        )
        assert bearer_client.get("/api/v1/auth/me", headers=headers).status_code == 401
        assert bearer_client.get("/api/v1/practices", headers=headers).status_code == 401
        assert bearer_client.get("/api/v1/purpose", headers=headers).status_code == 401

    def test_deleted_account_cookie_token_fails_and_cannot_resurrect_profile(
        self, client: TestClient, registered_user: dict
    ):
        """Replaying an httpOnly access_token cookie after DELETE /profile fails 401."""
        login_resp = client.post(
            "/api/v1/auth/login",
            json={"email": "test@example.com", "password": "securepassword123"},
        )
        assert login_resp.status_code == 200
        cookie_token = login_resp.cookies["access_token"]
        user_id = decode_token(cookie_token)["sub"]

        cookie_client = TestClient(app, cookies={"access_token": cookie_token})

        assert cookie_client.post("/api/v1/profile", json=self._SAMPLE_PROFILE).status_code == 200
        assert cookie_client.delete(f"/api/v1/profile/{user_id}").status_code == 200
        assert not self._user_exists(user_id)

        # Replaying the cookie must fail and must not recreate the deleted user row.
        assert cookie_client.post("/api/v1/profile", json=self._SAMPLE_PROFILE).status_code == 401
        assert not self._user_exists(user_id)
        assert cookie_client.get("/api/v1/auth/me").status_code == 401
        assert cookie_client.get("/api/v1/practices").status_code == 401
        assert cookie_client.get("/api/v1/purpose").status_code == 401

    def test_valid_jwt_for_nonexistent_account_fails_and_creates_no_user(self):
        """A validly signed token whose sub never existed is rejected with 401."""
        ghost_id = "nonexistent-account-319"
        token = create_access_token({"sub": ghost_id, "email": "ghost@example.com"})
        headers = {"Authorization": f"Bearer {token}"}
        anon_client = TestClient(app)

        assert (
            anon_client.post(
                "/api/v1/profile", json=self._SAMPLE_PROFILE, headers=headers
            ).status_code
            == 401
        )
        assert not self._user_exists(ghost_id)
        assert anon_client.get("/api/v1/auth/me", headers=headers).status_code == 401
        assert anon_client.get("/api/v1/practices", headers=headers).status_code == 401

    def test_disabled_account_fails_403_for_bearer_and_cookie(
        self, client: TestClient, registered_user: dict
    ):
        """A disabled account fails with 403 on ordinary and account-gated routes."""
        login_resp = client.post(
            "/api/v1/auth/login",
            json={"email": "test@example.com", "password": "securepassword123"},
        )
        assert login_resp.status_code == 200
        token = login_resp.json()["access_token"]
        cookie_token = login_resp.cookies["access_token"]
        user_id = decode_token(token)["sub"]

        self._update_user_flags(user_id, is_active=False)

        login = client.post(
            "/api/v1/auth/login",
            json={"email": "test@example.com", "password": "securepassword123"},
        )
        refresh = client.post("/api/v1/auth/refresh", json={})
        for refused in (login, refresh):
            assert refused.status_code == 403
            assert "set-cookie" not in refused.headers
            assert refused.headers["cache-control"] == "no-store"

        bearer_client = TestClient(app)
        headers = {"Authorization": f"Bearer {token}"}
        for method, path, body in [
            ("GET", "/api/v1/auth/me", None),
            ("POST", "/api/v1/profile", self._SAMPLE_PROFILE),
            ("GET", "/api/v1/practices", None),
            ("GET", "/api/v1/purpose", None),
        ]:
            resp = bearer_client.request(method, path, json=body, headers=headers)
            assert resp.status_code == 403, f"Bearer {method} {path} returned {resp.status_code}"
            assert "disabled" in resp.json()["detail"].lower()

        cookie_client = TestClient(app, cookies={"access_token": cookie_token})
        for method, path, body in [
            ("GET", "/api/v1/auth/me", None),
            ("POST", "/api/v1/profile", self._SAMPLE_PROFILE),
            ("GET", "/api/v1/practices", None),
            ("GET", "/api/v1/purpose", None),
        ]:
            resp = cookie_client.request(method, path, json=body)
            assert resp.status_code == 403, f"Cookie {method} {path} returned {resp.status_code}"

        # Re-enabling restores access without minting a new token.
        self._update_user_flags(user_id, is_active=True)
        assert bearer_client.get("/api/v1/auth/me", headers=headers).status_code == 200
        assert cookie_client.get("/api/v1/auth/me").status_code == 200

    def test_admin_route_checks_active_and_admin_via_bearer_and_cookie(
        self, client: TestClient, registered_user: dict
    ):
        """Admin access checks enforce is_admin, is_active, and existence cleanly."""
        login_resp = client.post(
            "/api/v1/auth/login",
            json={"email": "test@example.com", "password": "securepassword123"},
        )
        token = login_resp.json()["access_token"]
        cookie_token = login_resp.cookies["access_token"]
        user_id = decode_token(token)["sub"]
        headers = {"Authorization": f"Bearer {token}"}

        bearer_client = TestClient(app)
        cookie_client = TestClient(app, cookies={"access_token": cookie_token})
        # Non-admin -> 403
        assert bearer_client.get("/api/v1/profiles", headers=headers).status_code == 403
        assert cookie_client.get("/api/v1/profiles").status_code == 403

        # Promote to active admin -> 200 (both Bearer and cookie)
        self._update_user_flags(user_id, is_admin=True, is_active=True)
        assert bearer_client.get("/api/v1/profiles", headers=headers).status_code == 200
        assert cookie_client.get("/api/v1/profiles").status_code == 200

        # Disable admin -> 403
        self._update_user_flags(user_id, is_active=False)
        assert bearer_client.get("/api/v1/profiles", headers=headers).status_code == 403

        # Re-enable, then delete -> 401
        self._update_user_flags(user_id, is_active=True)
        assert (
            bearer_client.delete(f"/api/v1/profile/{user_id}", headers=headers).status_code == 200
        )
        assert bearer_client.get("/api/v1/profiles", headers=headers).status_code == 401


# ─── Session Bootstrap Tests (#340) ──────────────────────────────────────


@pytest.mark.usefixtures("_fast_router_bcrypt")
class TestSessionBootstrap:
    """Tests for GET /api/v1/auth/refresh/session browser session bootstrap."""

    @staticmethod
    def _update_is_active(user_id: str, is_active: bool) -> None:
        import asyncio

        from sqlalchemy import select

        from alchymine.db.models import User

        async def _mutate() -> None:
            async for db in get_db():
                result = await db.execute(select(User).where(User.id == user_id))
                user = result.scalar_one()
                user.is_active = is_active
                await db.commit()

        asyncio.run(_mutate())

    def test_anonymous_returns_200_null_no_store_without_db_lookup(self):
        """Anonymous requests with no auth credentials return 200 null and never touch the DB."""
        original_override = app.dependency_overrides.get(get_db)

        async def _forbid_db():
            raise AssertionError("Anonymous session bootstrap must not touch the database")
            yield  # pragma: no cover

        app.dependency_overrides[get_db] = _forbid_db
        try:
            anon_client = TestClient(app)
            resp = anon_client.get("/api/v1/auth/refresh/session")
            assert resp.status_code == 200
            assert resp.json() is None
            assert resp.headers["cache-control"] == "no-store"
            assert "set-cookie" not in resp.headers

            # Unrelated cookies must not trigger DB work or a 401.
            resp_unrelated = anon_client.get(
                "/api/v1/auth/refresh/session",
                cookies={"test_cookie": "private"},
            )
            assert resp_unrelated.status_code == 200
            assert resp_unrelated.json() is None
            assert resp_unrelated.headers["cache-control"] == "no-store"
        finally:
            if original_override is not None:
                app.dependency_overrides[get_db] = original_override
            else:
                app.dependency_overrides.pop(get_db, None)

    def test_session_serializes_before_cleanup_and_closes_on_denial(
        self, client: TestClient, registered_user: dict, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """No ORM state escapes the session, even with expiration on commit."""
        from contextlib import asynccontextmanager

        original = get_db
        cleanups: list[str] = []

        async def expiring_session():
            async with asynccontextmanager(original)() as session:
                session.sync_session.expire_on_commit = True
                try:
                    yield session
                except Exception:
                    cleanups.append("rollback")
                    raise
                else:
                    cleanups.append("commit")

        monkeypatch.setitem(app.dependency_overrides, get_db, expiring_session)
        for token, expected in (
            (registered_user["access_token"], 200),
            (create_access_token({"sub": "deleted-member"}), 401),
        ):
            result = client.get(
                "/api/v1/auth/refresh/session",
                headers={"Authorization": f"Bearer {token}"},
            )
            assert result.status_code == expected
            if expected == 200:
                assert result.json()["email"] == "test@example.com"
        assert cleanups == ["commit", "rollback"]

    def test_signed_in_cookie_matches_me_and_preserves_refresh_cookie_scope(
        self, registered_user: dict
    ):
        """Signed-in cookie session returns the same active user payload as /auth/me."""
        session_client = TestClient(app)
        login_resp = session_client.post(
            "/api/v1/auth/login",
            json={"email": "test@example.com", "password": "securepassword123"},
        )
        assert login_resp.status_code == 200

        # Refresh cookie scope stays pinned to /api/v1/auth/refresh (never widened).
        set_cookies = login_resp.headers.get_list("set-cookie")
        refresh_header = next(h for h in set_cookies if h.startswith("refresh_token="))
        assert "Path=/api/v1/auth/refresh" in refresh_header
        assert "HttpOnly" in refresh_header

        session_resp = session_client.get("/api/v1/auth/refresh/session")
        me_resp = session_client.get("/api/v1/auth/me")
        assert session_resp.status_code == 200
        assert me_resp.status_code == 200
        assert session_resp.headers["cache-control"] == "no-store"
        assert session_resp.json() == me_resp.json()
        assert session_resp.json()["email"] == "test@example.com"

    def test_non_browser_bearer_valid_and_invalid_credentials(self, registered_user: dict):
        """Bearer clients get UserResponse on valid access tokens and 401 on invalid/wrong headers."""
        bearer_client = TestClient(app)
        access_token = registered_user["access_token"]
        refresh_token = registered_user["refresh_token"]

        valid_resp = bearer_client.get(
            "/api/v1/auth/refresh/session",
            headers={"Authorization": f"Bearer {access_token}"},
        )
        me_resp = bearer_client.get(
            "/api/v1/auth/me",
            headers={"Authorization": f"Bearer {access_token}"},
        )
        assert valid_resp.status_code == 200
        assert valid_resp.headers["cache-control"] == "no-store"
        assert valid_resp.json() == me_resp.json()

        # Invalid/expired/wrong-type/malformed Authorization headers never return 200 null
        # and fail cryptographically before any DB lookup.
        original_override = app.dependency_overrides.get(get_db)

        async def _forbid_db():
            raise AssertionError("Cryptographically invalid token must not touch the database")
            yield  # pragma: no cover

        app.dependency_overrides[get_db] = _forbid_db
        try:
            payload = decode_token(access_token)
            expired_access = create_access_token(
                {"sub": payload["sub"], "email": payload.get("email")},
                expires_delta=timedelta(seconds=-1),
            )
            for auth_header in [
                f"Bearer {expired_access}",
                f"Bearer {refresh_token}",
                "Bearer not-a-jwt",
                "Basic dXNlcjpwYXNz",
            ]:
                resp = bearer_client.get(
                    "/api/v1/auth/refresh/session",
                    headers={"Authorization": auth_header},
                )
                assert resp.status_code == 401
                assert resp.headers["cache-control"] == "no-store"
        finally:
            if original_override is not None:
                app.dependency_overrides[get_db] = original_override
            else:
                app.dependency_overrides.pop(get_db, None)

    def test_missing_or_expired_access_with_refresh_cookie_triggers_401_then_refresh_recovers(
        self, registered_user: dict
    ):
        """Missing or expired access_token with refresh_token returns 401 so POST /refresh recovers."""
        session_client = TestClient(app)
        login_resp = session_client.post(
            "/api/v1/auth/login",
            json={"email": "test@example.com", "password": "securepassword123"},
        )
        assert login_resp.status_code == 200
        user_id = decode_token(login_resp.json()["access_token"])["sub"]

        # Case 1: access_token cookie evicted (30m expiry), refresh_token cookie still in jar
        # under path=/api/v1/auth/refresh.
        session_client.cookies.delete("access_token")
        assert session_client.cookies.get("refresh_token", path="/api/v1/auth/refresh") is not None

        # Must return 401 (not 200 null) without hitting DB so the client runs POST /refresh.
        original_override = app.dependency_overrides.get(get_db)

        async def _forbid_db():
            raise AssertionError("Missing access token with refresh cookie must not touch DB")
            yield  # pragma: no cover

        app.dependency_overrides[get_db] = _forbid_db
        try:
            missing_access_resp = session_client.get("/api/v1/auth/refresh/session")
            assert missing_access_resp.status_code == 401
            assert missing_access_resp.headers["cache-control"] == "no-store"
        finally:
            if original_override is not None:
                app.dependency_overrides[get_db] = original_override
            else:
                app.dependency_overrides.pop(get_db, None)

        # Existing POST /auth/refresh rotates cookies and retry succeeds.
        refresh_resp = session_client.post("/api/v1/auth/refresh", json={})
        assert refresh_resp.status_code == 200
        recovered = session_client.get("/api/v1/auth/refresh/session")
        assert recovered.status_code == 200
        assert recovered.json()["id"] == user_id
        assert recovered.json()["email"] == "test@example.com"

        # Case 2: expired access_token cookie + valid refresh_token cookie.
        expired_access = create_access_token(
            {"sub": user_id, "email": "test@example.com"},
            expires_delta=timedelta(seconds=-1),
        )
        access_domain = next(
            c.domain for c in session_client.cookies.jar if c.name == "access_token"
        )
        session_client.cookies.set("access_token", expired_access, domain=access_domain, path="/")

        expired_resp = session_client.get("/api/v1/auth/refresh/session")
        assert expired_resp.status_code == 401
        assert expired_resp.headers["cache-control"] == "no-store"

        refresh_resp2 = session_client.post("/api/v1/auth/refresh", json={})
        assert refresh_resp2.status_code == 200
        recovered2 = session_client.get("/api/v1/auth/refresh/session")
        assert recovered2.status_code == 200
        assert recovered2.json()["id"] == user_id

    def test_stale_session_cookies_and_post_logout_anonymous(self, registered_user: dict):
        """Stale cookies fail 401; logout clears cookies so bootstrap returns 200 null again."""
        # Stale invalid refresh cookie alone -> 401 on bootstrap and 401 on refresh.
        stale_refresh_client = TestClient(app)
        stale_refresh_client.cookies.set(
            "refresh_token", "stale-invalid-refresh", path="/api/v1/auth/refresh"
        )
        assert stale_refresh_client.get("/api/v1/auth/refresh/session").status_code == 401
        assert stale_refresh_client.post("/api/v1/auth/refresh", json={}).status_code == 401

        # Stale expired access cookie alone -> 401 on bootstrap and 401 on refresh.
        user_id = decode_token(registered_user["access_token"])["sub"]
        expired_access = create_access_token(
            {"sub": user_id, "email": "test@example.com"},
            expires_delta=timedelta(seconds=-1),
        )
        stale_access_client = TestClient(app)
        stale_access_client.cookies.set("access_token", expired_access, path="/")
        assert stale_access_client.get("/api/v1/auth/refresh/session").status_code == 401
        assert stale_access_client.post("/api/v1/auth/refresh", json={}).status_code == 401

        # Login then logout -> cookies cleared -> bootstrap returns 200 null.
        logout_client = TestClient(app)
        assert (
            logout_client.post(
                "/api/v1/auth/login",
                json={"email": "test@example.com", "password": "securepassword123"},
            ).status_code
            == 200
        )
        assert logout_client.get("/api/v1/auth/refresh/session").status_code == 200
        assert logout_client.post("/api/v1/auth/logout").status_code == 200
        after_logout = logout_client.get("/api/v1/auth/refresh/session")
        assert after_logout.status_code == 200
        assert after_logout.json() is None

    def test_disabled_and_deleted_account_semantics(self, registered_user: dict):
        """Disabled accounts get 403 and deleted accounts get 401 on /refresh/session."""
        session_client = TestClient(app)
        login_resp = session_client.post(
            "/api/v1/auth/login",
            json={"email": "test@example.com", "password": "securepassword123"},
        )
        assert login_resp.status_code == 200
        token = login_resp.json()["access_token"]
        user_id = decode_token(token)["sub"]
        bearer_headers = {"Authorization": f"Bearer {token}"}

        # Disabled account -> 403 for both cookie and Bearer, no cookies minted.
        self._update_is_active(user_id, False)
        disabled_cookie = session_client.get("/api/v1/auth/refresh/session")
        assert disabled_cookie.status_code == 403
        assert "disabled" in disabled_cookie.json()["detail"].lower()
        assert "set-cookie" not in disabled_cookie.headers
        assert disabled_cookie.headers["cache-control"] == "no-store"

        disabled_bearer = TestClient(app).get(
            "/api/v1/auth/refresh/session", headers=bearer_headers
        )
        assert disabled_bearer.status_code == 403
        assert "disabled" in disabled_bearer.json()["detail"].lower()

        # Re-enable, then delete account -> 401 on bootstrap and 401 on refresh.
        self._update_is_active(user_id, True)
        assert session_client.delete(f"/api/v1/profile/{user_id}").status_code == 200

        deleted_cookie = session_client.get("/api/v1/auth/refresh/session")
        assert deleted_cookie.status_code == 401
        deleted_bearer = TestClient(app).get("/api/v1/auth/refresh/session", headers=bearer_headers)
        assert deleted_bearer.status_code == 401
        deleted_refresh = session_client.post("/api/v1/auth/refresh", json={})
        assert deleted_refresh.status_code == 401

    @pytest.mark.usefixtures("_seed_invite")
    def test_restricted_endpoints_and_wrong_method_stay_protected(self):
        """/auth/me and protected routes stay 401 for guests; POST /refresh/session is 405."""
        anon_client = TestClient(app)
        assert anon_client.get("/api/v1/auth/me").status_code == 401
        assert anon_client.get("/api/v1/purpose").status_code == 401
        assert anon_client.get("/api/v1/practices").status_code == 401
        assert anon_client.post("/api/v1/auth/refresh/session").status_code == 405
