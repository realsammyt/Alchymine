"""Email delivery service for Alchymine.

Supports Resend as the email provider. Gracefully degrades to logging
when no API key is configured (useful for local development).
"""

from __future__ import annotations

import asyncio
import html
import logging
from datetime import datetime
from urllib.parse import quote

import resend
from pydantic import EmailStr, TypeAdapter, ValidationError

from alchymine.config import get_settings

logger = logging.getLogger(__name__)


async def send_password_reset_email(to: str, reset_token: str) -> bool:
    """Send a password-reset email to *to* containing a link with *reset_token*.

    Returns ``True`` on provider acceptance, ``False`` otherwise.
    Provider errors return False. Keep credentials and addresses out of logs.
    """
    settings = get_settings()
    # The fragment stays in the browser and is consumed on the reset page.
    reset_url = html.escape(
        f"{settings.frontend_url.rstrip('/')}/reset-password#token={quote(reset_token, safe='')}"
    )

    if not settings.resend_api_key:
        logger.warning("RESEND_API_KEY not set, skipping delivery")
        return False

    try:
        resend.api_key = settings.resend_api_key

        await asyncio.to_thread(
            resend.Emails.send,
            {
                "from": settings.email_from,
                "to": [to],
                "subject": "Reset Your Alchymine Password",
                "html": (
                    "<div style='font-family: sans-serif; max-width: 480px; margin: 0 auto;'>"
                    "<h2 style='color: #1a1a2e;'>Alchymine</h2>"
                    "<p>You requested a password reset. Click the link below to choose a new password:</p>"
                    f"<p><a href='{reset_url}' style='display: inline-block; padding: 12px 24px; "
                    "background: #1a1a2e; color: #ffffff; text-decoration: none; border-radius: 6px;'>"
                    "Reset Password</a></p>"
                    "<p style='color: #666; font-size: 14px;'>This link expires in 60 minutes. "
                    "If you didn't request this, you can safely ignore this email.</p>"
                    "</div>"
                ),
            },
        )
        logger.info("Password reset email accepted by provider")
        return True
    except Exception:
        logger.error("Failed to send password reset email")
        return False


async def send_feedback_notification_email(
    *,
    category: str,
    message: str,
    email: str | None,
    entry_id: int,
) -> bool:
    """Send a feedback notification email to the admin team.

    Called after a user submits feedback via ``POST /api/v1/feedback``.
    Returns ``True`` on provider acceptance, ``False`` otherwise.
    Provider errors return False. Keep credentials and addresses out of logs.
    """
    settings = get_settings()

    if not settings.resend_api_key:
        logger.warning(
            "RESEND_API_KEY not set, skipping feedback notification for entry id=%s",
            entry_id,
        )
        return False

    # The sender may be an unattended address. The notice must never go
    # back to the submitter or to an unconfigured mailbox.
    try:
        recipient = TypeAdapter(EmailStr).validate_python(
            settings.feedback_notify_email.strip() or settings.admin_email.strip()
        )
    except ValidationError:
        logger.warning("Feedback notification inbox missing or invalid for entry id=%s", entry_id)
        return False

    # The message and address stay in the restricted admin inbox. Forwarding
    # them would also copy account removal requests into a second system.
    admin_panel_url = html.escape(f"{settings.frontend_url.rstrip('/')}/admin/feedback")
    category = html.escape(category)

    try:
        resend.api_key = settings.resend_api_key

        await asyncio.to_thread(
            resend.Emails.send,
            {
                "from": settings.email_from,
                "to": [recipient],
                "subject": f"[Alchymine Feedback] New {category} submission (#{entry_id})",
                "html": (
                    "<div style='font-family: sans-serif; max-width: 600px; margin: 0 auto;'>"
                    "<h2 style='color: #1a1a2e;'>New Feedback Received</h2>"
                    f"<p><strong>Category:</strong> {category}</p>"
                    "<p>Sign in to the admin inbox to read this request.</p>"
                    "<p style='margin-top: 24px;'>"
                    f"<a href='{admin_panel_url}' style='display: inline-block; "
                    "padding: 10px 20px; background: #1a1a2e; color: #ffffff; "
                    "text-decoration: none; border-radius: 6px;'>"
                    "View in Admin Panel</a></p>"
                    "<p style='color: #999; font-size: 12px; margin-top: 24px;'>"
                    f"Entry #{entry_id}, Alchymine Feedback System</p>"
                    "</div>"
                ),
            },
        )
        logger.info("Feedback notification sent to admin for entry id=%s", entry_id)
        return True
    except Exception:
        logger.error("Failed to send feedback notification email for entry id=%s", entry_id)
        return False


async def send_invitation_email(
    to: str,
    invite_code: str,
    invited_by: str | None = None,
    expires_at: datetime | None = None,
) -> bool:
    """Send an invitation email to *to* containing a registration link with *invite_code*.

    *invited_by* is an optional display name or email of the admin who sent the invite.
    *expires_at* is an optional expiry datetime shown in the email body.
    Returns ``True`` on provider acceptance, ``False`` otherwise.
    Provider errors return False. Keep credentials and addresses out of logs.
    """
    settings = get_settings()
    signup_url = html.escape(
        f"{settings.frontend_url.rstrip('/')}/signup?from=purpose#invite={quote(invite_code, safe='')}"
    )

    if not settings.resend_api_key:
        logger.warning("RESEND_API_KEY not set, skipping delivery")
        return False

    invited_line = ""
    if invited_by:
        invited_line = (
            f"<p style='color: #666; font-size: 14px;'>Invited by {html.escape(invited_by)}</p>"
        )

    expiry_line = ""
    if expires_at is not None:
        formatted = expires_at.strftime("%B %d, %Y")
        expiry_line = (
            f"<p style='color: #666; font-size: 14px;'>This invitation expires on {formatted}.</p>"
        )

    try:
        resend.api_key = settings.resend_api_key

        await asyncio.to_thread(
            resend.Emails.send,
            {
                "from": settings.email_from,
                "to": [to],
                "subject": "You've Been Invited to Alchymine",
                "html": (
                    "<div style='font-family: sans-serif; max-width: 480px; margin: 0 auto;'>"
                    "<h2 style='color: #1a1a2e;'>You've been invited to Alchymine</h2>"
                    "<p>Your beta invitation is ready. Create an account to keep your purpose "
                    "plan across devices. If you made a browser copy, open this link in the "
                    "same browser. You decide whether to copy your plan into your account.</p>"
                    f"{invited_line}"
                    f"<p><a href='{signup_url}' style='display: inline-block; padding: 12px 24px; "
                    "background: #1a1a2e; color: #ffffff; text-decoration: none; border-radius: 6px;'>"
                    "Use my invitation</a></p>"
                    "<p style='margin-top: 24px;'>Or use this code when signing up:</p>"
                    "<div style='background: #f4f4f8; border-radius: 6px; padding: 16px; "
                    "margin: 8px 0; text-align: center;'>"
                    f"<code style='font-family: monospace; font-size: 18px; letter-spacing: 2px; "
                    f"color: #1a1a2e; font-weight: bold;'>{html.escape(invite_code)}</code>"
                    "</div>"
                    f"{expiry_line}"
                    "<p style='color: #666; font-size: 14px; margin-top: 16px;'>"
                    "If you weren't expecting this, you can safely ignore this email.</p>"
                    "</div>"
                ),
            },
        )
        logger.info("Invitation email accepted by provider")
        return True
    except Exception:
        logger.error("Failed to send invitation email")
        return False
