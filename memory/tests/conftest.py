"""Shared test setup: never read the developer's real AI settings (.northstar/ai.json)."""
from __future__ import annotations

import pytest


@pytest.fixture(autouse=True)
def _isolated_ai_settings(tmp_path, monkeypatch):
    monkeypatch.setenv("NORTHSTAR_AI_SETTINGS", str(tmp_path / "ai.json"))
    monkeypatch.delenv("CLAUDE_BIN", raising=False)
    # Never let a real key from .env reach a test (background threads included); tests that need a
    # "configured" provider set a fake key themselves.
    import config

    monkeypatch.setattr(config, "OPENAI_API_KEY", "")
    monkeypatch.delenv("OPENROUTER_API_KEY", raising=False)
