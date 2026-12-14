"""Shared fixtures for worker tests."""

from __future__ import annotations

from collections.abc import Iterator

import pytest
from cryptography.fernet import Fernet

from alchymine.config import get_settings


@pytest.fixture(autouse=True)
def _offline_models(monkeypatch: pytest.MonkeyPatch) -> None:
    """Keep report tasks offline unless a test supplies its own fake provider."""
    monkeypatch.setenv("LLM_BACKEND", "none")


@pytest.fixture(autouse=True)
def _encryption_key(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Report rows encrypt their input and body, so every worker test needs a key.

    The settings cache is cleared on both sides: a ``Settings`` cached by an
    earlier test would carry that test's key, and a mid-test ``cache_clear``
    would then switch keys between writing a row and reading it back.
    """
    monkeypatch.setenv("ALCHYMINE_ENCRYPTION_KEY", Fernet.generate_key().decode())
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()
