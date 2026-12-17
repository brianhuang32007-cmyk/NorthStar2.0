"""
startup_agent.py - Startup Scout: a personal startup, funding and acquisition scout
with memory, a watchlist, and a record of stories it has already reported.

Files it keeps next to this script:
  memory.json     what it has learned about you (focus, facts, likes, dislikes, requests)
  memory/         editable Markdown mirror of memory.json (memory_md.py)
  watchlist.json  symbols and themes to follow
  stories.json    every story it has reported (so it does not repeat itself)
  briefings/      one Markdown file per day
  chat_log.json   past conversations

Run:
    python3 startup_agent.py [morning|funding|acquisitions|new|watchlist]
    python3 startup_agent.py chat

Billing: every model call goes through the Claude Code CLI (`claude -p`) using your
claude.ai subscription login - no API credits. Usage counts toward your plan's limits.
"""

import json
import os
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

HERE = os.path.dirname(os.path.abspath(__file__))

def _load_env_file() -> None:
    """Read KEY=value lines from .env next to this script (keeps secrets out of code)."""
    path = os.path.join(HERE, ".env")
    if not os.path.exists(path):
        return
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                key, value = line.split("=", 1)
                os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))

_load_env_file()

# ---------------------------------------------------------------------------
# 0. SETTINGS
# ---------------------------------------------------------------------------

MODEL = "claude-sonnet-5-5"           # default; the app's model picker overrides it (model.json)
MODEL_CHOICES = ["claude-fable-5-2", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]
MODEL_FILE = os.path.join(HERE, "model.json")

def current_model() -> str:
    """The model chosen in the app for chat and runs, or the default."""
    try:
        with open(MODEL_FILE, encoding="utf-8") as f:
            chosen = json.load(f).get("model")
        return chosen if chosen in MODEL_CHOICES else MODEL
    except (OSError, ValueError):
        return MODEL
MEMORY_MODEL = "claude-haiku-5-5"   # small, cheap model that notices things to remember
RECENT_CHAT_EXCHANGES = 8           # past messages shown to the agent for context
FOCUS_DAYS = 45                     # "current focus" memories fade after this many days
RECENT_STORY_DAYS = 3               # stories shown to the model so it avoids repeats
MAX_SEARCHES = 25         # web searches per run
MAX_FETCHES = 15          # pages opened per run
RUN_TIMEOUT_MIN = 25      # give up on a briefing run after this long
CHAT_TIMEOUT_MIN = 8      # ...or a single chat reply
TIMEZONE = ZoneInfo(os.environ.get("AGENT_TIMEZONE", "America/Los_Angeles"))   # set AGENT_TIMEZONE in .env to change

MEMORY_FILE = os.path.join(HERE, "memory.json")
MEMORY_DIR = os.path.join(HERE, "memory")     # editable Markdown mirror (memory_md.py)
WATCHLIST_FILE = os.path.join(HERE, "watchlist.json")
STORIES_FILE = os.path.join(HERE, "stories.json")
CHAT_LOG_FILE = os.path.join(HERE, "chat_log.json")
BRIEFING_DIR = os.path.join(HERE, "briefings")
MCP_SERVER = os.path.join(HERE, "startup_mcp_server.py")
MCP_NAME = "startup"
AGENT_NAME = "Startup Scout"
FEED_SUBJECT = "startups worth watching and the startup news that matters (funding rounds, acquisitions, launches)"

MEMORY_KINDS = ["focus", "fact", "like", "dislike", "request"]
WATCH_TYPES = ["preseed", "seed", "series-a", "series-b", "series-c", "growth", "yc", "acquired", "other"]
STORY_CATEGORIES = ["funding", "acquisition", "launch", "yc", "people", "other"]

# Claude Code CLI. launchd has a minimal PATH, so fall back to the default install spot.
CLAUDE_BIN = (os.environ.get("CLAUDE_BIN") or shutil.which("claude")
              or os.path.expanduser("~/.local/bin/claude"))


def _now() -> datetime:
    return datetime.now(TIMEZONE)

def _today() -> str:
    return _now().date().isoformat()

PROFILE_DEFAULTS = {}        # the fallback text lives in prompts.PROFILE
# ---------------------------------------------------------------------------
# PROFILE - who the agent works for. Nothing personal lives in the code: it is all
# in memory/profile.md (sections under "## " headings), which the owner edits. A new
# user starts from profile.example.md, copied there automatically on first run.
# ---------------------------------------------------------------------------

PROFILE_FILE = os.path.join(HERE, "memory", "profile.md")
PROFILE_EXAMPLE = os.path.join(HERE, "profile.example.md")

def _profile_sections() -> dict:
    if not os.path.exists(PROFILE_FILE) and os.path.exists(PROFILE_EXAMPLE):
        try:
            os.makedirs(os.path.dirname(PROFILE_FILE), exist_ok=True)
            shutil.copyfile(PROFILE_EXAMPLE, PROFILE_FILE)
        except OSError:
            pass
    try:
        with open(PROFILE_FILE, encoding="utf-8") as f:
            text = f.read()
    except OSError:
        return {}
    sections, name, lines = {}, None, []
    for line in text.splitlines():
        if line.startswith("## "):
            if name:
                sections[name] = "\n".join(lines).strip()
            name, lines = line[3:].strip().lower(), []
        elif name:
            lines.append(line)
    if name:
        sections[name] = "\n".join(lines).strip()
    return sections

# The overall profile shared by every agent: all .md files in ../Profile/about (edited in
# the app under Profile). Each agent adds its own memory/profile.md on top of this.
SHARED_PROFILE_DIR = os.path.join(os.path.dirname(HERE), "Profile", "about")
def _read_md_dir(folder: str, limit: int) -> str:
    try:
        names = sorted(n for n in os.listdir(folder) if n.endswith(".md") and not n.startswith("."))
    except OSError:
        return ""
    parts = []
    for name in names[:20]:
        try:
            with open(os.path.join(folder, name), encoding="utf-8") as f:
                text = f.read().strip()
        except OSError:
            continue
        if text:
            parts.append(text)
    return "\n\n".join(parts)[:limit]

# Rules every agent follows (RULES.md), placed ahead of the profile in every prompt.
UNIVERSAL_RULES_FILE = os.path.join(os.path.dirname(HERE), "RULES.md")

def universal_rules_text() -> str:
    try:
        with open(UNIVERSAL_RULES_FILE, encoding="utf-8") as f:
            return f.read().strip()[:5000]
    except OSError:
        return ""

def shared_profile_text() -> str:
    return "\n\n".join(p for p in (universal_rules_text(), _read_md_dir(SHARED_PROFILE_DIR, 6000)) if p)

def profile_text(section: str) -> str:
    """One section of memory/profile.md, or a neutral default if it is missing or empty."""
    return _profile_sections().get(section.lower()) or PROFILE_DEFAULTS.get(section.lower(), "")


def _load(path: str) -> list:
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, list) else []
    except (FileNotFoundError, json.JSONDecodeError):
        return []

def _save(path: str, data: list) -> None:
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)
    os.replace(tmp, path)

def _memory_md(action: str) -> None:
    """Keep memory/*.md and memory.json in step (see memory_md.py). "sync" pulls in
    hand edits of the .md files; "export" rewrites them from memory.json.
    Never let the Markdown layer break the agent: memory.json is always enough."""
    try:
        import memory_md
        if action == "sync":
            memory_md.sync(MEMORY_FILE, MEMORY_DIR)
        else:
            memory_md.export(_load(MEMORY_FILE), MEMORY_FILE, MEMORY_DIR)
    except Exception as e:                      # stderr: stdout is the MCP channel
        print(f"  [memory] markdown {action} skipped: {e}", file=sys.stderr)

# ---------------------------------------------------------------------------
# APP INBOX - scheduled results are posted here and shown in the Northstar
# app's chat for this agent (instead of being texted).
# ---------------------------------------------------------------------------

INBOX_FILE = os.path.join(HERE, "inbox.json")

def post_inbox(title: str, text: str, kind: str = "scheduled", items: list = None) -> str:
    """items: optional list of {title, source, url, topic, niche} for the things in the
    message, so the app can show like / dislike buttons for each."""
    entries = [{k: str(i.get(k, ""))[:300] for k in ("title", "source", "url", "topic", "niche")}
               for i in (items or []) if isinstance(i, dict)][:20]
    items = _load(INBOX_FILE)
    now = datetime.now(TIMEZONE)
    items.append({"id": f"{now:%Y%m%dT%H%M%S}-{len(items)}", "time": now.isoformat(timespec="seconds"),
                  "title": title, "text": text, "kind": kind, "items": entries})
    _save(INBOX_FILE, items[-200:])
    return "Posted to the app inbox."


# ---------------------------------------------------------------------------
# 1. MEMORY
# ---------------------------------------------------------------------------

def remember(kind: str, text: str) -> str:
    kind, text = str(kind).strip().lower(), str(text).strip()
    if kind not in MEMORY_KINDS:
        return f"Unknown kind '{kind}'. Use one of: {', '.join(MEMORY_KINDS)}."
    if not text:
        return "Nothing to remember."
    _memory_md("sync")                          # pick up hand edits before changing
    memory = _load(MEMORY_FILE)
    if any(str(m.get("text", "")).lower() == text.lower() for m in memory):
        return "Already remembered."
    memory.append({"kind": kind, "text": text, "date": _today()})
    _save(MEMORY_FILE, memory)
    _memory_md("export")
    return f"Remembered ({kind}): {text}"

def forget(phrase: str) -> str:
    phrase = str(phrase).strip()
    if not phrase:
        return "Forgot 0 item(s)."
    _memory_md("sync")
    memory = _load(MEMORY_FILE)
    kept = [m for m in memory if phrase.lower() not in str(m.get("text", "")).lower()]
    _save(MEMORY_FILE, kept)
    _memory_md("export")
    return f"Forgot {len(memory) - len(kept)} item(s)."

def memory_block() -> str:
    """Formatted memory for the system prompt."""
    _memory_md("sync")                          # see edits made in memory/*.md
    memory = _load(MEMORY_FILE)
    if not memory:
        return "(Nothing learned yet.)"
    sections = {"focus": "Current focus (what they're following lately - weight this heavily)",
                "fact": "Facts", "like": "Likes / wants more of",
                "dislike": "Dislikes / wants less of",
                "request": "Standing requests about what and how to report"}
    cutoff = (_now().date() - timedelta(days=FOCUS_DAYS)).isoformat()
    out = []
    for kind, label in sections.items():
        items = [m for m in memory if m.get("kind") == kind
                 and not (kind == "focus" and m.get("date", "") < cutoff)]
        if items:
            out.append(f"{label}:\n" + "\n".join(
                f"- {m['text']} (noted {m.get('date', '?')})" for m in items))
    return "\n\n".join(out) or "(Nothing learned yet.)"


# ---------------------------------------------------------------------------
# 1b. CHAT LOG + AUTOMATIC MEMORY
# ---------------------------------------------------------------------------

def log_chat(user_text: str, reply: str) -> None:
    log = _load(CHAT_LOG_FILE)
    log.append({"time": _now().isoformat(timespec="minutes"),
                "user": user_text, "agent": reply})
    _save(CHAT_LOG_FILE, log[-1000:])             # keep the last 1000 exchanges

def recent_chat_block() -> str:
    log = _load(CHAT_LOG_FILE)[-RECENT_CHAT_EXCHANGES:]
    if not log:
        return "(No past conversations yet.)"
    return "\n".join(f"[{e.get('time', '')[:16].replace('T', ' ')}] User: {e.get('user', '')}\n"
                     f"  Startup Scout: {str(e.get('agent', ''))[:300]}" for e in log)

MEMORY_TOOL = {
    "name": "update_memory",
    "description": "Record what is worth remembering from this exchange.",
    "input_schema": {
        "type": "object",
        "properties": {
            "add": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "kind": {"type": "string", "enum": MEMORY_KINDS},
                        "text": {"type": "string"},
                    },
                    "required": ["kind", "text"],
                },
            },
            "forget": {"type": "array", "items": {"type": "string"},
                       "description": "Phrases of existing memories that are now wrong"},
        },
        "required": ["add", "forget"],
    },
}

def learn_from_chat(user_text: str, reply: str) -> list:
    """Ask a small model what (if anything) to remember. Returns what changed."""
    import prompts
    prompt = prompts.build_memory_prompt(memory_block(), user_text, reply)
    final = call_claude(prompt, system=MEMORY_TOOL["description"], model=MEMORY_MODEL,
                        agent_tools=False, web=False,
                        json_schema=MEMORY_TOOL["input_schema"], timeout_min=3)
    data = final.get("structured_output")
    if not isinstance(data, dict):
        data = json.loads(final.get("result") or "{}")
    changes = []
    for phrase in data.get("forget", []):
        changes.append(forget(phrase))
    for item in data.get("add", []):
        result = remember(item["kind"], item["text"])
        if result.startswith("Remembered"):
            changes.append(result)
    return changes

def after_chat(user_text: str, reply: str) -> None:
    """Save the exchange and learn from it. Never let this break the chat."""
    try:
        log_chat(user_text, reply)
        for change in learn_from_chat(user_text, reply):
            print(f"  [memory] {change}")
    except Exception as e:
        print(f"  [memory] skipped: {e}")


# ---------------------------------------------------------------------------
# 2. WATCHLIST
# ---------------------------------------------------------------------------

def get_watchlist() -> str:
    items = _load(WATCHLIST_FILE)
    if not items:
        return "(Watchlist is empty.)"
    lines = []
    for i in items:
        line = f"- {i.get('symbol', '?')}"
        if i.get("name"):
            line += f" - {i['name']}"
        if i.get("type"):
            line += f" ({i['type']})"
        if i.get("note"):
            line += f" | note: {i['note']}"
        lines.append(line)
    return "\n".join(lines)

def update_watchlist(symbol: str, name: str = "", type: str = "", note: str = "",
                     remove: bool = False) -> str:
    """Add a symbol if new, update the given fields if it exists, or remove it."""
    symbol = str(symbol or "").strip()
    if not symbol:
        return "No symbol given."
    if isinstance(remove, str):
        remove = remove.strip().lower() in ("true", "1", "yes")
    kind = str(type or "").strip().lower()
    if kind and kind not in WATCH_TYPES:
        return f"Unknown type '{kind}'. Use one of: {', '.join(WATCH_TYPES)}."
    items = _load(WATCHLIST_FILE)
    match = next((i for i in items
                  if str(i.get("symbol", "")).lower() == symbol.lower()), None)
    if remove:
        if match is None:
            return f"{symbol} is not on the watchlist."
        items.remove(match)
        _save(WATCHLIST_FILE, items)
        return f"Removed {match.get('symbol', symbol)} from the watchlist."
    if match is None:
        # Tickers are upper case; leave multi-word themes ("10Y yield") as typed.
        sym = symbol                      # startup names keep their own capitalisation
        items.append({"symbol": sym, "name": str(name or "").strip(),
                      "type": kind or "other", "note": str(note or "").strip()})
        _save(WATCHLIST_FILE, items)
        return f"Added {sym} to the watchlist."
    for key, value in (("name", name), ("type", kind), ("note", note)):
        if str(value or "").strip():
            match[key] = str(value).strip()
    _save(WATCHLIST_FILE, items)
    return f"Updated {match.get('symbol', symbol)} on the watchlist."


# ---------------------------------------------------------------------------
# 3. STORIES + BRIEFINGS
# ---------------------------------------------------------------------------

def get_recent_stories(days: int = RECENT_STORY_DAYS) -> str:
    """Stories already reported in the last `days` days, so they are not repeated."""
    try:
        days = max(1, int(days))
    except (TypeError, ValueError):
        days = RECENT_STORY_DAYS
    cutoff = (_now().date() - timedelta(days=days)).isoformat()
    recent = [s for s in _load(STORIES_FILE) if str(s.get("date", "")) >= cutoff]
    if not recent:
        return f"(No stories reported in the last {days} day(s).)"
    lines = []
    for s in recent:
        tickers = ", ".join(s.get("tickers") or [])
        lines.append(f"- [{s.get('date', '?')}] {s.get('title', '')}"
                     + (f" ({tickers})" if tickers else "")
                     + (f" - {s['url']}" if s.get("url") else ""))
    return "\n".join(lines)

def _clean_story(raw: dict, today: str) -> dict:
    category = str(raw.get("category", "other")).strip().lower()
    tickers = raw.get("tickers") or []
    if isinstance(tickers, str):
        tickers = [t for t in tickers.replace(",", " ").split() if t]
    try:
        importance = min(3, max(1, int(raw.get("importance", 2))))
    except (TypeError, ValueError):
        importance = 2
    return {"date": today,
            "title": str(raw.get("title", "")).strip(),
            "url": str(raw.get("url", "")).strip(),
            "category": category if category in STORY_CATEGORIES else "other",
            "tickers": [str(t).strip().upper() for t in tickers if str(t).strip()],
            "summary": str(raw.get("summary", "")).strip(),
            "importance": importance}

def save_briefing(headline: str, markdown: str, stories: list = None) -> str:
    """Record new stories in stories.json and append the briefing to today's file."""
    if isinstance(stories, str):                # some clients send the list as JSON text
        stories = json.loads(stories or "[]")
    now, today = _now(), _today()
    existing = _load(STORIES_FILE)
    seen = {str(s.get("url") or s.get("title", "")).strip().lower() for s in existing}
    added = 0
    for raw in stories or []:
        if not isinstance(raw, dict):
            continue
        story = _clean_story(raw, today)
        key = (story["url"] or story["title"]).lower()
        if not key or key in seen:
            continue
        seen.add(key)
        existing.append(story)
        added += 1
    if added:
        _save(STORIES_FILE, existing)

    os.makedirs(BRIEFING_DIR, exist_ok=True)
    path = os.path.join(BRIEFING_DIR, f"{today}.md")
    first = not os.path.exists(path) or os.path.getsize(path) == 0
    headline = " ".join(str(headline or "").split()) or "Briefing"
    with open(path, "a", encoding="utf-8") as f:
        if first:
            f.write(f"# Startup briefing - {now:%A, %B %d, %Y}\n\n")
        f.write(f"## {now:%I:%M %p} - {headline}\n\n{str(markdown or '').strip()}\n\n")
    return (f"Saved briefing to briefings/{today}.md "
            f"({added} new stor{'y' if added == 1 else 'ies'} recorded, "
            f"{len(stories or []) - added} skipped).")


# ---------------------------------------------------------------------------
# 4. TOOLS - served to Claude Code by startup_mcp_server.py (they show up to the
#    model as mcp__startup__<name>). Web search / fetch are Claude Code's built-in
#    WebSearch and WebFetch tools.
# ---------------------------------------------------------------------------

TOOL_FUNCTIONS = {
    "get_watchlist": get_watchlist,
    "update_watchlist": update_watchlist,
    "get_recent_stories": get_recent_stories,
    "save_briefing": save_briefing,
    "remember": remember,
    "forget": forget,
}

TOOLS = [
    {
        "name": "get_watchlist",
        "description": "Lists the startups the user is tracking (name in the symbol field, "
                       "indexes, crypto, macro series, sectors) with their notes.",
        "input_schema": {"type": "object", "properties": {}},
    },
    {
        "name": "update_watchlist",
        "description": "Adds a symbol to the watchlist if it is new, updates its name / "
                       "type / note if it exists, or removes it when remove is true.",
        "input_schema": {
            "type": "object",
            "properties": {
                "symbol": {"type": "string", "description": "Ticker or short label, e.g. NVDA, SPX, BTC, 10Y yield"},
                "name": {"type": "string"},
                "type": {"type": "string", "enum": WATCH_TYPES},
                "note": {"type": "string", "description": "Why it is followed / what to watch for"},
                "remove": {"type": "boolean", "description": "true to remove the symbol"},
            },
            "required": ["symbol"],
        },
    },
    {
        "name": "get_recent_stories",
        "description": "Lists stories already reported in the last few days (date, title, "
                       "tickers, url). Check this before reporting so you do not repeat them.",
        "input_schema": {
            "type": "object",
            "properties": {"days": {"type": "integer", "description": "How far back to look (default 3)"}},
        },
    },
    {
        "name": "save_briefing",
        "description": "Saves the finished briefing: appends the full markdown to today's "
                       "briefing file and records each NEW story so it is not repeated later.",
        "input_schema": {
            "type": "object",
            "properties": {
                "headline": {"type": "string", "description": "One-line headline for this briefing"},
                "markdown": {"type": "string", "description": "The full briefing in Markdown"},
                "stories": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "title": {"type": "string"},
                            "url": {"type": "string", "description": "Source link"},
                            "category": {"type": "string", "enum": STORY_CATEGORIES},
                            "tickers": {"type": "array", "items": {"type": "string"}},
                            "summary": {"type": "string", "description": "1-2 sentences"},
                            "importance": {"type": "integer", "description": "1 (minor) to 3 (major)"},
                        },
                        "required": ["title", "url", "category", "summary", "importance"],
                    },
                },
            },
            "required": ["headline", "markdown", "stories"],
        },
    },
    {
        "name": "remember",
        "description": "Saves something about the user to long-term memory.",
        "input_schema": {
            "type": "object",
            "properties": {
                "kind": {"type": "string", "enum": MEMORY_KINDS},
                "text": {"type": "string"},
            },
            "required": ["kind", "text"],
        },
    },
    {
        "name": "forget",
        "description": "Removes remembered items whose text contains the phrase.",
        "input_schema": {
            "type": "object",
            "properties": {"phrase": {"type": "string"}},
            "required": ["phrase"],
        },
    },
]


# ---------------------------------------------------------------------------
# 5. PROMPTS (the wording lives in prompts.py)
# ---------------------------------------------------------------------------

def build_context() -> dict:
    import prompts
    return {
        "now": f"{_now():%A, %B %d, %Y, %I:%M %p %Z}",
        "profile": "\n\n".join(p for p in (shared_profile_text(), profile_text("about me") or prompts.PROFILE) if p),
        "memory": memory_block(),
        "watchlist": get_watchlist(),
        "recent_chat": recent_chat_block(),
        "recent_stories": get_recent_stories(RECENT_STORY_DAYS),
        "max_searches": MAX_SEARCHES,
        "max_fetches": MAX_FETCHES,
    }

def _no_repeat_section() -> str:
    """What this agent recommended in the last 5 days, so a run never repeats it (RULES.md)."""
    try:
        import feed
        return "\n\n" + feed.no_repeat_text()
    except Exception as exc:                      # never let this block a run
        return "\n\n(Recent recommendations could not be listed: %s)" % exc

def build_briefing_prompt() -> str:
    import prompts
    return prompts.build_briefing_prompt(build_context()) + _no_repeat_section()

def build_chat_prompt() -> str:
    import prompts
    return prompts.build_chat_prompt(build_context())


# ---------------------------------------------------------------------------
# 6. THE MODEL - headless Claude Code on the subscription login
# ---------------------------------------------------------------------------

def _claude_env() -> dict:
    """Environment for the claude CLI. API credentials are removed so Claude Code
    uses the claude.ai subscription login instead of billing API credits."""
    env = dict(os.environ)
    for key in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK",
                "CLAUDE_CODE_USE_VERTEX", "ANTHROPIC_BASE_URL"):
        env.pop(key, None)
    env["PATH"] = env.get("PATH", "/usr/bin:/bin") + ":" + os.path.dirname(CLAUDE_BIN)
    return env

def call_claude(prompt: str, system: str, model: str = None, agent_tools: bool = True,
                web: bool = True, json_schema: dict = None, timeout_min: float = 10) -> dict:
    """Run one headless Claude Code turn (it handles the whole tool loop itself).
    Prints tool calls as they happened and returns the final 'result' event."""
    allowed = []
    model = model or current_model()
    cmd = [CLAUDE_BIN, "-p", "--model", model, "--system-prompt", system,
           "--output-format", "stream-json", "--verbose",
           "--setting-sources", "", "--strict-mcp-config",
           "--no-session-persistence", "--permission-mode", "dontAsk",
           "--tools", "WebSearch,WebFetch" if web else ""]
    if web:
        allowed += ["WebSearch", "WebFetch"]
    if agent_tools:
        mcp = {"mcpServers": {MCP_NAME: {"type": "stdio", "command": sys.executable,
                                         "args": [MCP_SERVER]}}}
        cmd += ["--mcp-config", json.dumps(mcp)]
        allowed.append(f"mcp__{MCP_NAME}")
    if allowed:
        cmd += ["--allowedTools", ",".join(allowed)]
    if json_schema:
        cmd += ["--json-schema", json.dumps(json_schema)]

    # Run from an empty folder so no CLAUDE.md leaks in.
    with tempfile.TemporaryDirectory(prefix="startup-") as cwd:
        try:
            proc = subprocess.run(cmd, input=prompt, capture_output=True, text=True,
                                  cwd=cwd, env=_claude_env(), timeout=timeout_min * 60)
        except subprocess.TimeoutExpired:
            raise RuntimeError(f"Claude Code timed out after {timeout_min} minutes")

    final = None
    for line in proc.stdout.splitlines():
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue
        if not isinstance(event, dict):
            continue
        if event.get("type") == "assistant":
            for block in event.get("message", {}).get("content", []):
                if block.get("type") == "tool_use" and block.get("name") != "StructuredOutput":
                    name, args = block.get("name", ""), block.get("input", {})
                    detail = (args.get("query") or args.get("url") or args.get("headline")
                              or args.get("symbol") or "")
                    print(f"  [{name.replace(f'mcp__{MCP_NAME}__', 'tool ')}] {detail}".rstrip(),
                          flush=True)
        elif event.get("type") == "rate_limit_event":
            # Claude reports plan usage with every run; keep the latest for the app's usage bar.
            try:
                info = dict(event.get("rate_limit_info") or {}, checked=datetime.now(TIMEZONE).timestamp())
                with open(os.path.join(HERE, "usage.json"), "w", encoding="utf-8") as f:
                    json.dump(info, f)
            except OSError:
                pass
        elif event.get("type") == "result":
            final = event

    if final is None:
        err = (proc.stderr or proc.stdout or "no output").strip()[-500:]
        raise RuntimeError(f"Claude Code failed (exit {proc.returncode}): {err}")
    if final.get("is_error"):
        raise RuntimeError(f"Claude Code error ({final.get('subtype')}): "
                           f"{str(final.get('result', ''))[:500]}")
    return final

def _content_text(content) -> str:
    """History entries may be plain strings or lists of text blocks."""
    if isinstance(content, str):
        return content
    parts = []
    for b in content or []:
        text = b.get("text") if isinstance(b, dict) else getattr(b, "text", None)
        if text:
            parts.append(text)
    return "\n".join(parts)

def agent_turn(history: list, system: str, timeout_min: float = CHAT_TIMEOUT_MIN) -> str:
    """Answer the last user message in history (earlier turns are given as context).
    Appends the reply to history and returns it."""
    *earlier, latest = history
    prompt = _content_text(latest["content"])
    if earlier:
        transcript = "\n\n".join(
            f"{'User' if m['role'] == 'user' else 'You (Startup Scout)'}: "
            f"{_content_text(m['content'])}" for m in earlier)
        prompt = (f"Conversation so far in this chat (oldest first):\n\n{transcript}\n\n"
                  f"---\nUser's new message:\n{prompt}")
    final = call_claude(prompt, system, timeout_min=timeout_min)
    reply = str(final.get("result", "")).strip()
    history.append({"role": "assistant", "content": reply})
    return reply


def run(task: str = "morning") -> str:
    """Scheduled mode: research and brief. The model saves the briefing itself with
    save_briefing; this returns its final short summary."""
    import prompts
    if task not in prompts.RUN_TASKS:
        raise ValueError(f"Unknown run task '{task}'. "
                         f"Use one of: {', '.join(prompts.RUN_TASKS)}.")
    history = [{"role": "user", "content": prompts.RUN_TASKS[task]}]
    return agent_turn(history, build_briefing_prompt(), timeout_min=RUN_TIMEOUT_MIN)


def chat() -> None:
    """Chat mode in the terminal."""
    print("Startup Scout - ask about startups, or give feedback. Type 'quit' to exit.\n")
    history = []
    while True:
        msg = input("You: ").strip()
        if msg.lower() in {"quit", "exit"}:
            break
        if not msg:
            continue
        before = len(history)
        history.append({"role": "user", "content": msg})
        try:
            reply = agent_turn(history, build_chat_prompt())
            print(f"\nStartup Scout: {reply}\n")
            after_chat(msg, reply)
        except Exception as e:
            del history[before:]
            print(f"\n(Error: {e})\n")


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "chat":
        chat()
    else:
        print(run(sys.argv[1] if len(sys.argv) > 1 else "morning"))
