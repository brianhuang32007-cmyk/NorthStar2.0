"""AI provider choice (Python twin of shared/ai.ts; keep the two in step).

Settings live in <repo>/.northstar/ai.json (NORTHSTAR_AI_SETTINGS overrides). Providers:
    app         the AI account chosen in the app (Settings > AI accounts), the default once the app has run
    chatgpt, grok   that plan, whatever the app uses; like `app`, through the app's AI engine (app/src/main/ai)
    openai      OpenAI API: the key saved in the app, else OPENAI_API_KEY
    claude      the user's Claude subscription through the Claude Code CLI (`claude -p`)
    openrouter  OpenRouter (OPENROUTER_API_KEY), OpenAI-compatible
    local       a local OpenAI-compatible server (Ollama, LM Studio)
Features: default, reply, sidekick, reading, knowledge, quick. A feature without its own route uses the default.
"""
from __future__ import annotations

import base64
import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

import config

Provider = Literal["app", "chatgpt", "grok", "claude", "openai", "openrouter", "local"]
PROVIDERS: tuple[str, ...] = ("app", "chatgpt", "grok", "claude", "openai", "openrouter", "local")
FEATURES: tuple[str, ...] = ("default", "reply", "sidekick", "reading", "knowledge", "quick")


class Route(BaseModel):
    provider: Provider = "openai"
    fast: str | None = None
    smart: str | None = None

    @field_validator("fast", "smart")
    @classmethod
    def _blank_is_none(cls, v: str | None) -> str | None:
        return v.strip() or None if isinstance(v, str) else None


class AiSettings(BaseModel):
    default: Route = Field(default_factory=lambda: Route(provider="app" if engine() else "openai"))
    features: dict[str, Route] = {}
    localBaseUrl: str = os.environ.get("LOCAL_LLM_BASE_URL") or "http://127.0.0.1:11434/v1"
    openrouterBaseUrl: str = "https://openrouter.ai/api/v1"

    @field_validator("features")
    @classmethod
    def _known_features(cls, v: dict[str, Route]) -> dict[str, Route]:
        return {k: r for k, r in v.items() if k in FEATURES and k != "default"}


def settings_path() -> Path:
    env = os.environ.get("NORTHSTAR_AI_SETTINGS")
    return Path(env).expanduser().resolve() if env else config.REPO_ROOT / ".northstar" / "ai.json"


def load() -> AiSettings:
    p = settings_path()
    try:
        return AiSettings.model_validate(json.loads(p.read_text(encoding="utf-8")))
    except FileNotFoundError:
        return AiSettings()
    except Exception:  # broken file: behave as if unset rather than crash a model call
        return AiSettings()


def save(s: AiSettings) -> AiSettings:
    p = settings_path()
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".tmp")
    tmp.write_text(s.model_dump_json(indent=2, exclude_none=True), encoding="utf-8")
    tmp.replace(p)
    return s


def route_for(feature: str = "default", s: AiSettings | None = None) -> Route:
    s = s or load()
    if feature != "default" and feature in s.features:
        return s.features[feature]
    return s.default


def claude_bin() -> str | None:
    env = os.environ.get("CLAUDE_BIN")
    if env:
        return env if Path(env).exists() else None
    found = shutil.which("claude")
    if found:
        return found
    home = Path.home()
    for cand in (home / ".local/bin/claude", home / ".claude/local/claude", Path("/opt/homebrew/bin/claude"),
                 Path("/usr/local/bin/claude"), home / "AppData/Roaming/npm/claude.cmd"):
        if cand.exists():
            return str(cand)
    return None


# ------------------------------------------------------------------ the app's AI engine
def engine() -> dict[str, Any] | None:
    """{bin, state} of the engine the app installed (it answers like `claude -p` on any account), or None."""
    try:
        at = json.loads((settings_path().parent / "engine.json").read_text(encoding="utf-8"))
        return {"bin": at["bin"], "state": json.loads(Path(at["state"]).read_text(encoding="utf-8"))}
    except (OSError, ValueError, KeyError):
        return None


def _account_for(route: Route, e: dict | None) -> str | None:
    if route.provider == "app":
        return e["state"]["active"] if e else "claude"
    if route.provider in ("chatgpt", "grok"):
        return route.provider
    saved = e and e["state"]["accounts"].get("key:openai", {}).get("ready")
    return "key:openai" if route.provider == "openai" and saved else None


def cli_for(route: Route) -> tuple[str, str | None] | None:
    """(command, account) that runs this route in Claude Code's format, or None for the API routes."""
    if route.provider == "claude":
        return (claude_bin(), None) if claude_bin() else None
    e = engine()
    account = _account_for(route, e)
    return (e["bin"], account) if e and account else None


def _engine_ready(route: Route) -> tuple[bool, str | None]:
    e = engine()
    if not e:
        return False, "open the Northstar app once to set up AI accounts"
    a = e["state"]["accounts"].get(_account_for(route, e), {})
    label = a.get("label", "that AI account")
    if not a.get("ready"):
        return False, f"{label} is not connected (Settings > AI accounts)"
    if a.get("upstream") and not e["state"].get("gateway"):
        return False, f"{label} works while the Northstar app is open"
    return True, None


def route_ready(route: Route) -> tuple[bool, str | None]:
    if _account_for(route, engine()):
        return _engine_ready(route)
    if route.provider == "openai":
        return (bool(config.OPENAI_API_KEY), None if config.OPENAI_API_KEY else "add an OpenAI key in Settings > AI accounts")
    if route.provider == "openrouter":
        if not os.environ.get("OPENROUTER_API_KEY") and not ((engine() or {}).get("state") or {}).get("openrouter"):
            return False, "add an OpenRouter key in Settings > AI accounts"
        return (bool(route.fast or route.smart), None if (route.fast or route.smart) else "pick an OpenRouter model")
    if route.provider == "local":
        return (bool(route.fast or route.smart), None if (route.fast or route.smart) else "pick a local model name")
    return (claude_bin() is not None, None if claude_bin() else "the Claude Code CLI (claude) is not installed")


def model_for(route: Route, tier: str) -> str:
    own, other = (route.smart, route.fast) if tier == "smart" else (route.fast, route.smart)
    if own:
        return own
    if route.provider == "openai" and not _account_for(route, engine()):
        return config.OPENAI_MODEL_SMART if tier == "smart" else config.OPENAI_MODEL_FAST
    if route.provider not in ("openrouter", "local"):      # the engine turns these two into the account's own models
        return "sonnet" if tier == "smart" else "haiku"
    return other or ""


def compatible_client_options(route: Route, s: AiSettings | None = None) -> dict[str, str]:
    s = s or load()
    e = (engine() or {}).get("state") or {}
    if route.provider == "openrouter" and e.get("openrouter") and e.get("gateway"):
        return {"base_url": e["gateway"]["url"] + "/openrouter/api/v1", "api_key": e["gateway"]["token"]}
    if route.provider == "openrouter":
        return {"base_url": s.openrouterBaseUrl, "api_key": os.environ.get("OPENROUTER_API_KEY", "")}
    return {"base_url": s.localBaseUrl, "api_key": os.environ.get("LOCAL_LLM_API_KEY") or "local"}


def status() -> dict[str, Any]:
    """What the Settings screen shows: the routes plus whether each provider is usable right now."""
    s = load()
    providers = {}
    for p in PROVIDERS:
        ok, why = route_ready(Route(provider=p, fast="x" if p in ("local", "openrouter") else None))
        providers[p] = {"ready": ok, **({"reason": why} if why else {})}
    routes = {}
    for f in FEATURES:
        r = route_for(f, s)
        ok, why = route_ready(r)
        routes[f] = {**r.model_dump(exclude_none=True), "ready": ok, **({"reason": why} if why else {}),
                     "inherited": f != "default" and f not in s.features}
    return {"settings": s.model_dump(exclude_none=True), "providers": providers, "routes": routes,
            "path": str(settings_path())}


# ------------------------------------------------------------------ Claude subscription
def extract_json(text: str) -> Any:
    t = text.strip()
    try:
        return json.loads(t)
    except ValueError:
        pass
    m = re.search(r"```(?:json)?\s*([\s\S]*?)```", t)
    if m:
        try:
            return json.loads(m.group(1))
        except ValueError:
            pass
    a, b = t.find("{"), t.rfind("}")
    if a >= 0 and b > a:
        return json.loads(t[a:b + 1])
    raise ValueError("model reply had no JSON object")


def claude_call(system: str, prompt: str, *, model: str | None = None, images: list[str] | None = None,
                json_schema: dict | None = None, tools: list[str] | None = None,
                timeout: int = 300, cli: tuple[str, str | None] | None = None) -> tuple[str, Any]:
    """One headless Claude Code turn on the user's subscription. Returns (text, structured_output).

    images are base64 PNG/JPEG strings (data: prefix allowed). tools are extra built-in tools
    (for example ["WebSearch", "WebFetch"]); by default the model gets no tools at all.
    cli comes from cli_for(route); without it this is Claude Code on the Claude plan.
    """
    binary, account = cli or (claude_bin(), None)
    if not binary:
        raise RuntimeError("the Claude Code CLI (claude) is not installed")
    args = [binary, "-p", "--output-format", "json", "--no-session-persistence", "--strict-mcp-config",
            "--setting-sources", "", "--disable-slash-commands", "--system-prompt", system]
    if model:
        args += ["--model", model]
    if json_schema:
        args += ["--json-schema", json.dumps(json_schema)]
    allowed = list(tools or [])
    with tempfile.TemporaryDirectory(prefix="northstar-img-") as tmp:
        if images:
            paths = []
            for i, b64 in enumerate(images, 1):
                f = Path(tmp) / f"image-{i}.png"
                f.write_bytes(base64.b64decode(re.sub(r"^data:image/\w+;base64,", "", b64)))
                paths.append(str(f))
            allowed.append("Read")
            args += ["--add-dir", tmp]
            prompt += "\n\nAttached images (read each one with the Read tool before answering):\n" + \
                "\n".join(f"- {p}" for p in paths)
        if allowed:
            args += ["--tools", *allowed, "--allowedTools", *allowed]
        else:
            args += ["--tools", ""]
        proc = subprocess.run(args, input=prompt, capture_output=True, text=True, timeout=timeout,
                              env={**os.environ, "NORTHSTAR_AI_ACCOUNT": account} if account else None)
    out = proc.stdout.strip()
    if not out.startswith("{"):
        raise RuntimeError(f"claude -p exited {proc.returncode}: {proc.stderr.strip()[:300]}")
    res = json.loads(out)
    if res.get("is_error"):
        raise RuntimeError(f"the AI request failed: {str(res.get('result') or res.get('subtype'))[:300]}")
    return res.get("result") or "", res.get("structured_output")
