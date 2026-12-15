"""Unit tests for the email delivery module."""

from __future__ import annotations

import logging
from unittest.mock import MagicMock, patch

import pytest

from alchymine.email import (
    send_feedback_notification_email,
    send_invitation_email,
    send_password_reset_email,
)


@pytest.fixture(autouse=True)
def _clear_settings_cache():
    """Clear the lru_cache on get_settings so each test gets fresh settings."""
    from alchymine.config import get_settings

    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


class TestSendPasswordResetEmail:
    """Tests for send_password_reset_email()."""

    @pytest.mark.asyncio
    async def test_no_api_key_logs_warning_and_returns_false(self, caplog):
        """With an empty RESEND_API_KEY, the function should log a warning and return False."""
        with patch.dict(
            "os.environ",
            {"RESEND_API_KEY": "", "FRONTEND_URL": "http://localhost:3000"},
            clear=False,
        ):
            with caplog.at_level(logging.WARNING, logger="alchymine.email"):
                result = await send_password_reset_email("user@example.com", "tok123")

        assert result is False
        assert "RESEND_API_KEY not set" in caplog.text
        assert "user@example.com" not in caplog.text
        # Token/URL must NOT appear in logs (credential leak prevention)
        assert "tok123" not in caplog.text

    @pytest.mark.asyncio
    async def test_send_email_success(self):
        """With a valid API key, the function should call resend.Emails.send and return True."""
        mock_send = MagicMock()
        with (
            patch.dict(
                "os.environ",
                {
                    "RESEND_API_KEY": "re_test_key123",
                    "EMAIL_FROM": "test@alchymine.app",
                    "FRONTEND_URL": "https://app.alchymine.app",
                },
                clear=False,
            ),
            patch.object(
                __import__("alchymine.email", fromlist=["resend"]).resend,
                "Emails",
            ) as mock_emails,
        ):
            mock_emails.send = mock_send
            result = await send_password_reset_email("user@example.com", "abc123")

        assert result is True
        mock_send.assert_called_once()
        call_args = mock_send.call_args[0][0]
        assert call_args["to"] == ["user@example.com"]
        assert call_args["subject"] == "Reset Your Alchymine Password"
        assert "/reset-password#token=abc123" in call_args["html"]
        assert "?token=" not in call_args["html"]

    @pytest.mark.asyncio
    async def test_send_email_exception_returns_false(self, caplog):
        """If resend raises an exception, the function should return False and log."""
        with (
            patch.dict(
                "os.environ",
                {"RESEND_API_KEY": "re_test_key123"},
                clear=False,
            ),
            patch.object(
                __import__("alchymine.email", fromlist=["resend"]).resend,
                "Emails",
            ) as mock_emails,
        ):
            mock_emails.send.side_effect = RuntimeError("API down user@example.com tok456")

            with caplog.at_level(logging.ERROR, logger="alchymine.email"):
                result = await send_password_reset_email("user@example.com", "tok456")

        assert result is False
        assert "Failed to send password reset email" in caplog.text
        assert "user@example.com" not in caplog.text
        assert "tok456" not in caplog.text


class TestSendInvitationEmail:
    """Tests for send_invitation_email()."""

    @pytest.mark.asyncio
    async def test_no_api_key_logs_warning_and_returns_false(self, caplog):
        """With an empty RESEND_API_KEY, the function should log a warning and return False."""
        with patch.dict(
            "os.environ",
            {"RESEND_API_KEY": "", "FRONTEND_URL": "http://localhost:3000"},
            clear=False,
        ):
            with caplog.at_level(logging.WARNING, logger="alchymine.email"):
                result = await send_invitation_email("user@example.com", "CODE123")

        assert result is False
        assert "RESEND_API_KEY not set" in caplog.text

    @pytest.mark.asyncio
    async def test_send_invitation_success(self):
        """With a valid API key, the function should call resend.Emails.send and return True."""
        mock_send = MagicMock()
        with (
            patch.dict(
                "os.environ",
                {
                    "RESEND_API_KEY": "re_test_key123",
                    "EMAIL_FROM": "test@alchymine.app",
                    "FRONTEND_URL": "https://app.alchymine.app",
                },
                clear=False,
            ),
            patch.object(
                __import__("alchymine.email", fromlist=["resend"]).resend,
                "Emails",
            ) as mock_emails,
        ):
            mock_emails.send = mock_send
            result = await send_invitation_email(
                "newuser@example.com", "INVITE-CODE", invited_by="admin@example.com"
            )

        assert result is True
        mock_send.assert_called_once()
        call_args = mock_send.call_args[0][0]
        assert call_args["to"] == ["newuser@example.com"]
        assert call_args["subject"] == "You've Been Invited to Alchymine"
        assert "/signup?from=purpose#invite=INVITE-CODE" in call_args["html"]
        assert "?invite=" not in call_args["html"]
        assert "admin@example.com" in call_args["html"]

    @pytest.mark.asyncio
    async def test_send_invitation_without_invited_by(self):
        """Invitation email should work without the invited_by parameter."""
        mock_send = MagicMock()
        with (
            patch.dict(
                "os.environ",
                {
                    "RESEND_API_KEY": "re_test_key123",
                    "EMAIL_FROM": "test@alchymine.app",
                    "FRONTEND_URL": "https://app.alchymine.app",
                },
                clear=False,
            ),
            patch.object(
                __import__("alchymine.email", fromlist=["resend"]).resend,
                "Emails",
            ) as mock_emails,
        ):
            mock_emails.send = mock_send
            result = await send_invitation_email("user@example.com", "CODE-X")

        assert result is True
        call_args = mock_send.call_args[0][0]
        assert "CODE-X" in call_args["html"]

    @pytest.mark.asyncio
    async def test_send_invitation_exception_returns_false(self, caplog):
        """If resend raises an exception, the function should return False and log."""
        with (
            patch.dict(
                "os.environ",
                {"RESEND_API_KEY": "re_test_key123"},
                clear=False,
            ),
            patch.object(
                __import__("alchymine.email", fromlist=["resend"]).resend,
                "Emails",
            ) as mock_emails,
        ):
            mock_emails.send.side_effect = RuntimeError("API down")

            with caplog.at_level(logging.ERROR, logger="alchymine.email"):
                result = await send_invitation_email("user@example.com", "CODE")

        assert result is False
        assert "Failed to send invitation email" in caplog.text
        assert "user@example.com" not in caplog.text


@pytest.mark.asyncio
async def test_admin_notification_excludes_private_request(monkeypatch):
    monkeypatch.setenv("RESEND_API_KEY", "re_test_key")
    monkeypatch.setenv("FEEDBACK_NOTIFY_EMAIL", "ops@example.com")
    monkeypatch.setenv("ADMIN_EMAIL", "admin@example.com")
    monkeypatch.setenv("EMAIL_FROM", "noreply@example.com")
    with patch("alchymine.email.resend.Emails.send") as send:
        assert await send_feedback_notification_email(
            category="other",
            message="Remove original details",
            email="private@example.com",
            entry_id=8,
        )
    sent = str(send.call_args)
    assert send.call_args.args[0]["to"] == ["ops@example.com"]
    assert send.call_args.args[0]["from"] == "noreply@example.com"
    assert "private@example.com" not in sent
    assert "Remove original details" not in sent
    assert "/admin/feedback" in sent


@pytest.mark.asyncio
@pytest.mark.parametrize("address", ["", "invalid", "mail@example.com\r\nCc: test@example.org"])
async def test_admin_notification_unconfigured_or_invalid(monkeypatch, caplog, address):
    monkeypatch.setenv("RESEND_API_KEY", "re_test_key")
    monkeypatch.setenv("FEEDBACK_NOTIFY_EMAIL", address)
    monkeypatch.setenv("ADMIN_EMAIL", "")
    with patch("alchymine.email.resend.Emails.send") as send:
        assert not await send_feedback_notification_email(
            category="other", message="Remove my details", email="private@example.com", entry_id=8
        )
    send.assert_not_called()
    assert "inbox missing or invalid" in caplog.text
    assert "@example" not in caplog.text


@pytest.mark.asyncio
async def test_admin_notification_uses_explicit_admin_when_no_separate_inbox(monkeypatch):
    monkeypatch.setenv("RESEND_API_KEY", "re_test_key")
    monkeypatch.setenv("FEEDBACK_NOTIFY_EMAIL", "")
    monkeypatch.setenv("ADMIN_EMAIL", "operator@example.org")
    with patch("alchymine.email.resend.Emails.send") as send:
        assert await send_feedback_notification_email(
            category="other", message="Private", email=None, entry_id=3
        )
    assert send.call_args.args[0]["to"] == ["operator@example.org"]


@pytest.mark.asyncio
async def test_invitation_encodes_link_and_escapes_visible_values(monkeypatch):
    monkeypatch.setenv("RESEND_API_KEY", "re_test_key")
    with patch("alchymine.email.resend.Emails.send") as send:
        assert await send_invitation_email("private@example.com", "abc&'<>", invited_by="<Sam>")
    content = send.call_args.args[0]["html"]
    assert "#invite=abc%26%27%3C%3E" in content
    assert "abc&amp;&#x27;&lt;&gt;" in content
    assert "&lt;Sam&gt;" in content
