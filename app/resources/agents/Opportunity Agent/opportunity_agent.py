"""
opportunity_agent.py - a personal opportunity scout (who it works for is described in
memory/profile.md) with memory, feedback learning, and Google Calendar awareness.

Files it keeps next to this script:
  seen.json     every opportunity it has found + your status/feedback on each
  memory.json   what it has learned about you (facts, likes, dislikes)
  digests/      one file per day with new finds and the scout's notes

Setup (one time):
    pip3 install requests icalendar recurring-ical-events
    log in to Claude Code with your subscription:  claude /login
    optionally put CALENDAR_URL in the .env file

Run:
    python3 opportunity_agent.py          daily search + digest
    python3 opportunity_agent.py chat     chat in the terminal
    (or use messages_bridge.py to do both over iMessage)

Billing: every model call goes through the Claude Code CLI (`claude -p`) using your
claude.ai subscription login - no API credits. Usage counts toward your plan's limits.
"""

import json
import os
import shutil
import subprocess
import sys
import tempfile
from datetime import date, datetime, timedelta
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
# 0. SETTINGS - edit these
# ---------------------------------------------------------------------------

# Who the scout works for is NOT in this file. It lives in memory/profile.md (see the
# PROFILE section further down). These are only neutral fallbacks for a missing section.
PROFILE_DEFAULTS = {
    "about me": "(No profile yet. Fill in memory/profile.md.)",
    "what to look for": "Find opportunities that fit the owner's profile: things to apply to or join, "
                        "and events in the next two weeks. Verify each one on its official page.",
    "where to search": "The owner's school or city events calendars, department and club pages, Luma and "
                       "Eventbrite, Devpost and MLH, company careers pages, and recent news.",
    "location": "(Location not set. Fill in memory/profile.md.)",
}

# Google Calendar -> Settings -> (your calendar) -> Integrate calendar ->
# "Secret address in iCal format". Put it in the .env file as CALENDAR_URL=...
# Treat it like a password. Leave it out to turn calendar features off.
CALENDAR_URL = os.environ.get("CALENDAR_URL", "")

# Recurring things to re-check live in watchlist.json (the scout and the owner add to it).
# A new user starts with an empty list.
DEFAULT_WATCHLIST = []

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
RECENT_CHAT_EXCHANGES = 8           # past messages shown to the scout for context
FOCUS_DAYS = 45                     # "current focus" memories fade after this many days
MAX_SEARCHES = 15         # web searches per run (comprehensive, still capped for cost)
MAX_FETCHES = 10          # official pages opened per run to verify dates
RUN_TIMEOUT_MIN = 25      # give up on a research run after this long
CHAT_TIMEOUT_MIN = 8      # ...or a single chat reply
TIMEZONE = ZoneInfo(os.environ.get("AGENT_TIMEZONE", "America/Los_Angeles"))   # set AGENT_TIMEZONE in .env to change

SEEN_FILE = os.path.join(HERE, "seen.json")
MEMORY_FILE = os.path.join(HERE, "memory.json")
MEMORY_DIR = os.path.join(HERE, "memory")     # editable Markdown mirror (memory_md.py)
WATCHLIST_FILE = os.path.join(HERE, "watchlist.json")
CHAT_LOG_FILE = os.path.join(HERE, "chat_log.json")
DIGEST_DIR = os.path.join(HERE, "digests")
MCP_SERVER = os.path.join(HERE, "scout_mcp_server.py")

# Claude Code CLI. launchd has a minimal PATH, so fall back to the default install spot.
CLAUDE_BIN = (os.environ.get("CLAUDE_BIN") or shutil.which("claude")
              or os.path.expanduser("~/.local/bin/claude"))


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

def __getattr__(name):                    # lets other modules still read oa.PROFILE etc.
    keys = {"PROFILE": "about me", "MISSION": "what to look for", "SOURCES_HINT": "where to search"}
    if name in keys:
        return profile_text(keys[name])
    raise AttributeError(name)


def _load(path: str) -> list:
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return []

def _save(path: str, data: list) -> None:
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)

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
# 1. MEMORY - what the scout has learned about you
# ---------------------------------------------------------------------------

def remember(kind: str, text: str) -> str:
    _memory_md("sync")                          # pick up hand edits before changing
    memory = _load(MEMORY_FILE)
    if any(m["text"].lower() == text.lower() for m in memory):
        return "Already remembered."
    memory.append({"kind": kind, "text": text, "date": date.today().isoformat()})
    _save(MEMORY_FILE, memory)
    _memory_md("export")
    return f"Remembered ({kind}): {text}"

def forget(phrase: str) -> str:
    _memory_md("sync")
    memory = _load(MEMORY_FILE)
    kept = [m for m in memory if phrase.lower() not in m["text"].lower()]
    _save(MEMORY_FILE, kept)
    _memory_md("export")
    return f"Forgot {len(memory) - len(kept)} item(s)."

def memory_block() -> str:
    """Formatted memory for the system prompt."""
    _memory_md("sync")                          # see edits made in memory/*.md
    memory = _load(MEMORY_FILE)
    if not memory:
        return "(Nothing learned yet.)"
    sections = {"focus": "Current focus (what they're into lately - weight this heavily)",
                "fact": "Facts", "like": "Likes / wants more of",
                "dislike": "Dislikes / wants less of",
                "request": "Standing requests about what and how to send"}
    cutoff = (date.today() - timedelta(days=FOCUS_DAYS)).isoformat()
    out = []
    for kind, label in sections.items():
        items = [m for m in memory if m["kind"] == kind
                 and not (kind == "focus" and m.get("date", "") < cutoff)]
        if items:
            out.append(f"{label}:\n" + "\n".join(
                f"- {m['text']} (noted {m.get('date', '?')})" for m in items))
    return "\n\n".join(out) or "(Nothing learned yet.)"


# ---------------------------------------------------------------------------
# 1b. CHAT LOG + AUTOMATIC MEMORY - every conversation is saved, and a small
#     model reads each exchange to notice anything worth remembering
# ---------------------------------------------------------------------------

def log_chat(user_text: str, reply: str) -> None:
    log = _load(CHAT_LOG_FILE)
    log.append({"time": datetime.now(TIMEZONE).isoformat(timespec="minutes"),
                "student": user_text, "scout": reply})
    _save(CHAT_LOG_FILE, log[-1000:])             # keep the last 1000 exchanges

def recent_chat_block() -> str:
    log = _load(CHAT_LOG_FILE)[-RECENT_CHAT_EXCHANGES:]
    if not log:
        return "(No past conversations yet.)"
    return "\n".join(f"[{e['time'][:16].replace('T', ' ')}] Student: {e['student']}\n"
                     f"  Scout: {e['scout'][:300]}" for e in log)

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
                        "kind": {"type": "string",
                                 "enum": ["focus", "fact", "like", "dislike", "request"]},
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
    prompt = f"""You maintain long-term memory for an opportunity-scout assistant that
helps one person (called the student below). Read the latest exchange and decide what to save.

Kinds:
- focus: what they're excited about or working toward lately ("really wants to do
  hackathons lately", "prepping for quant interviews this month")
- fact: durable facts (schedule, commitments, skills, plans, what they applied to)
- like / dislike: kinds of opportunities they want more or less of
- request: standing instructions about what or how to send, including the overall
  mix ("wants a breadth of different kinds of opportunities", "fewer events, more
  internships", "keep texts short")

Save only things useful for finding or recommending opportunities. Skip small talk,
one-off questions, and anything already in memory. Use "forget" when they say
something that contradicts an existing memory. Return empty lists if nothing applies.
Keep each item short and in plain words.

Existing memory:
{memory_block()}

Latest exchange:
Student: {user_text}
Scout: {reply}"""
    final = call_claude(prompt, system=MEMORY_TOOL["description"], model=MEMORY_MODEL,
                        scout_tools=False, web=False,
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
# 2. OPPORTUNITIES + FEEDBACK
# ---------------------------------------------------------------------------

def get_seen_opportunities() -> str:
    seen = _load(SEEN_FILE)
    if not seen:
        return "Nothing shown yet - everything is new."
    lines = []
    for o in seen[-150:]:
        note = f" - note: {o['note']}" if o.get("note") else ""
        when = o.get("event_date") or o.get("deadline", "?")
        lines.append(f"- [{o.get('status', 'new')}] {o['title']} | {o.get('term', '')} | "
                     f"date/deadline {when} | {o['url']}{note}")
    return "\n".join(lines)

def save_opportunities(opportunities: list) -> str:
    seen = _load(SEEN_FILE)
    seen_urls = {o["url"] for o in seen}
    # Check the year, not just month and day: a page from last year's edition, or an event or
    # deadline that is already over, is never recorded (see RULES.md, "Dates").
    import feed
    past = [(o, feed.past_reason(o.get("event_date"), o.get("deadline"), date.today()))
            for o in opportunities if isinstance(o, dict)]
    # Variety: nothing this agent or Intern Scout recommended recently (same program, link or
    # near-same title) is saved again (RULES.md, "No repeats").
    # Also caps per site, per organisation and for organisations recommended recently (feed.variety_guard).
    today_iso = date.today().isoformat()
    guard = feed.variety_guard("saved", [feed._row(o.get("found"), o.get("title"), o.get("url"), o.get("program"), "",
                                                   "saved", o.get("organization")) for o in seen if o.get("found") == today_iso]) \
        if feed._variety() else None
    for i, (o, why) in enumerate(past):
        if why or not guard or o.get("url") in seen_urls:
            continue
        why = guard(o)
        if why:
            past[i] = (o, why)
    dropped = [(o, why) for o, why in past if why]
    opportunities = [o for o, why in past if not why]
    new = [dict(o, status="new", found=date.today().isoformat())
           for o in opportunities if o.get("url") not in seen_urls]

    os.makedirs(DIGEST_DIR, exist_ok=True)
    path = os.path.join(DIGEST_DIR, f"{date.today().isoformat()}.md")
    first_run_today = not os.path.exists(path)
    with open(path, "a", encoding="utf-8") as f:
        if first_run_today:
            f.write(f"# Opportunities - {date.today():%A, %B %d, %Y}\n\n")
        if not new:
            f.write("No new opportunities this run.\n\n")
        for o in sorted(new, key=lambda o: (o.get("term", ""), o.get("event_date") or
                                             o.get("deadline", ""))):
            check = "Verified" if o.get("verified") else "NOT verified"
            f.write(f"## {o['title']}\n")
            f.write(f"- **Track:** {o.get('term', '')}-term · {o.get('category', '')}\n")
            if o.get("event_date"):
                f.write(f"- **When:** {o['event_date']}\n")
            f.write(f"- **Deadline:** {o.get('deadline', 'not listed')}\n")
            if o.get("location"):
                f.write(f"- **Where:** {o['location']}\n")
            f.write(f"- **Why it fits you:** {o.get('why_fit', '')}\n")
            f.write(f"- **{check}:** {o.get('verification_note', '')}\n")
            f.write(f"- **Link:** {o['url']}\n\n")

    _save(SEEN_FILE, seen + new)
    reply = f"Saved {len(new)} new opportunities."
    if dropped:
        reply += (f" Not saved ({len(dropped)}): "
                  + "; ".join(f"{o.get('title', '?')} ({why})" for o, why in dropped)
                  + ". For a past date, check the year on the official page; for a repeat, pick a different"
                  " program from a different source. Find replacements so the count stays full.")
    return reply

def update_opportunity(match: str, status: str, note: str = "") -> str:
    """Record the student's feedback on an opportunity."""
    seen = _load(SEEN_FILE)
    hits = [o for o in seen if match.lower() in o["title"].lower() or match == o["url"]]
    if not hits:
        return f"No saved opportunity matches '{match}'. Check get_seen_opportunities."
    if len(hits) > 1:
        return "Several match: " + "; ".join(o["title"] for o in hits) + ". Be more specific."
    hits[0]["status"] = status
    if note:
        hits[0]["note"] = note
    _save(SEEN_FILE, seen)
    return f"Marked '{hits[0]['title']}' as {status}."


# ---------------------------------------------------------------------------
# 2b. WATCHLIST - recurring opportunities to keep checking
# ---------------------------------------------------------------------------

def _load_watchlist() -> list:
    items = _load(WATCHLIST_FILE)
    if not items:
        items = [dict(i, last_checked="never") for i in DEFAULT_WATCHLIST]
        _save(WATCHLIST_FILE, items)
    return items

def get_watchlist() -> str:
    lines = []
    for i in _load_watchlist():
        bits = [f"- {i['name']} ({i.get('type', '')})"]
        for key, label in [("next_deadline", "deadline"), ("event_date", "date"),
                           ("noted_deadline", "student noted"), ("url", "url"),
                           ("note", "note"), ("last_checked", "last checked")]:
            if i.get(key):
                bits.append(f"{label}: {i[key]}")
        lines.append(" | ".join(bits))
    return "\n".join(lines)

def update_watchlist(name: str, next_deadline: str = "", event_date: str = "",
                     url: str = "", note: str = "", add_new: bool = False,
                     remove: bool = False) -> str:
    items = _load_watchlist()
    name = str(name or "").strip()
    if not name:
        return "No name given."
    if isinstance(remove, str):
        remove = remove.strip().lower() in ("true", "1", "yes")
    exact = [i for i in items if i["name"].lower() == name.lower()]
    hits = exact or [i for i in items if name.lower() in i["name"].lower()]
    if remove:
        if not hits:
            return f"'{name}' isn't on the watchlist."
        if len(hits) > 1:
            return "Several match: " + "; ".join(i["name"] for i in hits) + ". Be more specific."
        items.remove(hits[0])
        _save(WATCHLIST_FILE, items)
        return f"Removed {hits[0]['name']} from the watchlist."
    if not hits:
        if not add_new:
            return f"'{name}' isn't on the watchlist. Set add_new=true to add it."
        hits = [{"name": name, "type": "other"}]
        items.append(hits[0])
    if len(hits) > 1:
        return "Several match: " + "; ".join(i["name"] for i in hits) + ". Be more specific."
    item = hits[0]
    for key, value in [("next_deadline", next_deadline), ("event_date", event_date),
                       ("url", url), ("note", note)]:
        if value:
            item[key] = value
    item["last_checked"] = date.today().isoformat()
    _save(WATCHLIST_FILE, items)
    return f"Updated watchlist: {item['name']}."

WATCH_TYPES = ["program", "competition", "hackathon", "research", "fellowship", "event", "other"]

def add_to_watchlist(name: str, type: str = "", url: str = "", note: str = "") -> str:
    """The app's Add box: adds a new entry unless one with exactly this name exists."""
    name = str(name or "").strip()
    if not name:
        return "No name given."
    items = _load_watchlist()
    if any(i["name"].lower() == name.lower() for i in items):
        return f"{name} is already on the watchlist."
    kind = str(type or "").strip().lower()
    item = {"name": name, "type": kind if kind in WATCH_TYPES else "other", "last_checked": "never"}
    if str(url or "").startswith(("https://", "http://")):
        item["url"] = str(url).strip()
    if str(note or "").strip():
        item["note"] = str(note).strip()
    items.append(item)
    _save(WATCHLIST_FILE, items)
    return f"Added {name} to the watchlist. The scout checks it on its next run."


# ---------------------------------------------------------------------------
# 3. GOOGLE CALENDAR (read-only, via the secret iCal link)
# ---------------------------------------------------------------------------

def _fetch_calendar_text() -> str:
    import requests
    r = requests.get(CALENDAR_URL, timeout=20)
    r.raise_for_status()
    return r.text

def get_calendar(days_ahead: int = 7, ics_text: str = None) -> str:
    if not CALENDAR_URL and ics_text is None:
        return "Calendar not connected (CALENDAR_URL is empty)."
    import icalendar
    import recurring_ical_events

    cal = icalendar.Calendar.from_ical(ics_text or _fetch_calendar_text())
    start = datetime.now(TIMEZONE).replace(hour=0, minute=0, second=0, microsecond=0)
    end = start + timedelta(days=min(int(days_ahead), 60))
    events = recurring_ical_events.of(cal).between(start, end)

    rows = []
    for e in events:
        s, f = e.get("DTSTART").dt, e.get("DTEND").dt if e.get("DTEND") else None
        title = str(e.get("SUMMARY", "(no title)"))
        if isinstance(s, datetime):
            s = s.astimezone(TIMEZONE)
            when = f"{s:%a %b %d %I:%M %p}"
            if isinstance(f, datetime):
                when += f"-{f.astimezone(TIMEZONE):%I:%M %p}"
            sort_key = s
        else:                                   # all-day event
            when = f"{s:%a %b %d} (all day)"
            sort_key = datetime(s.year, s.month, s.day, tzinfo=TIMEZONE)
        rows.append((sort_key, f"- {when}: {title}"))

    if not rows:
        return f"No events in the next {days_ahead} days."
    return "\n".join(r for _, r in sorted(rows))


TOOL_FUNCTIONS = {
    "get_seen_opportunities": get_seen_opportunities,
    "save_opportunities": save_opportunities,
    "update_opportunity": update_opportunity,
    "get_watchlist": get_watchlist,
    "update_watchlist": update_watchlist,
    "remember": remember,
    "forget": forget,
    "get_calendar": get_calendar,
}


# ---------------------------------------------------------------------------
# 4. TOOL DESCRIPTIONS
# ---------------------------------------------------------------------------

# The scout's own tools, served to Claude Code by scout_mcp_server.py (they show up
# to the model as mcp__scout__<name>). Web search / fetch are Claude Code's built-in
# WebSearch and WebFetch tools.
TOOLS = [
    {
        "name": "get_seen_opportunities",
        "description": "Lists every opportunity found so far, with the student's status "
                       "for each (new, interested, applied, not_interested, done) and notes.",
        "input_schema": {"type": "object", "properties": {}},
    },
    {
        "name": "save_opportunities",
        "description": "Saves NEW opportunities to the student's list and today's digest.",
        "input_schema": {
            "type": "object",
            "properties": {
                "opportunities": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "title": {"type": "string"},
                            "organization": {"type": "string", "description": "Who runs it: the company, organiser, club or department."},
                            "program": {"type": "string", "description": "The named program, contest or event series it belongs to, as the organiser writes it; '' if none. Used to avoid repeats."},
                            "category": {"type": "string",
                                         "description": "internship, research, scholarship, "
                                                        "hackathon, competition, fellowship, event, program"},
                            "term": {"type": "string", "enum": ["short", "long"],
                                     "description": "short = event in next ~2 weeks; long = apply/join"},
                            "event_date": {"type": "string",
                                           "description": "When it happens, Pacific time, e.g. "
                                                          "'2026-10-20 6:00 PM PT'. Empty if n/a"},
                            "deadline": {"type": "string",
                                         "description": "Application/registration deadline in "
                                                        "Pacific time, 'rolling', or 'none (RSVP only)'"},
                            "location": {"type": "string",
                                         "description": "Venue and city, or 'virtual'"},
                            "why_fit": {"type": "string", "description": "One sentence tied to the student"},
                            "url": {"type": "string", "description": "Official page if possible"},
                            "verified": {"type": "boolean",
                                         "description": "True only if you confirmed the date and "
                                                        "deadline on the official page this run"},
                            "verification_note": {"type": "string",
                                                  "description": "What you checked and where, e.g. "
                                                                 "'Deadline confirmed on official "
                                                                 "site' or why it couldn't be"},
                        },
                        "required": ["title", "category", "term", "deadline", "why_fit",
                                     "url", "verified", "verification_note"],
                    },
                }
            },
            "required": ["opportunities"],
        },
    },
    {
        "name": "update_opportunity",
        "description": "Records the student's reaction to a saved opportunity. Use whenever "
                       "they say they're interested, applied, not interested, or finished.",
        "input_schema": {
            "type": "object",
            "properties": {
                "match": {"type": "string", "description": "Part of the title, or the exact URL"},
                "status": {"type": "string",
                           "enum": ["interested", "applied", "not_interested", "done"]},
                "note": {"type": "string", "description": "Their reason, if they gave one"},
            },
            "required": ["match", "status"],
        },
    },
    {
        "name": "get_watchlist",
        "description": "Lists recurring opportunities the student wants tracked, with last "
                       "known deadlines.",
        "input_schema": {"type": "object", "properties": {}},
    },
    {
        "name": "update_watchlist",
        "description": "Records verified info for a watchlist item (next deadline, event date, "
                       "official URL, note such as '2026 cycle closed; next opens Aug 2027'). "
                       "Use add_new=true when the student asks you to track something new.",
        "input_schema": {
            "type": "object",
            "properties": {
                "name": {"type": "string"},
                "next_deadline": {"type": "string"},
                "event_date": {"type": "string"},
                "url": {"type": "string"},
                "note": {"type": "string"},
                "add_new": {"type": "boolean"},
            },
            "required": ["name"],
        },
    },
    {
        "name": "remember",
        "description": "Saves something durable about the student for all future runs and "
                       "chats: a fact (year, major, goals, schedule), a like (kinds of "
                       "opportunities they want more of), a dislike (things to avoid), or a "
                       "request (standing instructions about what or how to send, e.g. "
                       "'include one quant interview prep resource each evening', 'max 4 "
                       "items', 'always show pay'). Use it whenever they share a preference "
                       "or give feedback with a reason.",
        "input_schema": {
            "type": "object",
            "properties": {
                "kind": {"type": "string", "enum": ["focus", "fact", "like", "dislike", "request"]},
                "text": {"type": "string", "description": "Short and specific"},
            },
            "required": ["kind", "text"],
        },
    },
    {
        "name": "forget",
        "description": "Removes remembered items containing this phrase, when the student "
                       "says something is no longer true or asks you to forget it.",
        "input_schema": {
            "type": "object",
            "properties": {"phrase": {"type": "string"}},
            "required": ["phrase"],
        },
    },
    {
        "name": "get_calendar",
        "description": "Reads the student's Google Calendar (read-only) for the next N days: "
                       "classes, exams, events, busy times.",
        "input_schema": {
            "type": "object",
            "properties": {"days_ahead": {"type": "integer", "description": "1-60, default 7"}},
        },
    },
]


# ---------------------------------------------------------------------------
# 5. PROMPTS - rebuilt every time so new memories take effect immediately
# ---------------------------------------------------------------------------

def _context() -> str:
    return f"""Today is {datetime.now(TIMEZONE):%A, %B %d, %Y, %I:%M %p}.

Student profile:
{shared_profile_text()}

{profile_text("about me")}

Where the student is based: {profile_text("location")}

What you've learned about the student (follow this - it reflects their feedback;
standing requests override the default format and content below):
{memory_block()}

Recent conversations with the student (newest last):
{recent_chat_block()}"""

def tool_note() -> str:
    return f"""Tools: your scout tools (get_seen_opportunities, save_opportunities,
update_opportunity, get_watchlist, update_watchlist, remember, forget, get_calendar)
are named mcp__scout__<name>. Use WebSearch to search the web (search as someone based where the
student is, see the profile) and WebFetch to open pages. Budget per run: at most
{MAX_SEARCHES} WebSearch calls and {MAX_FETCHES} WebFetch calls."""

VERIFY_RULES = """Verification rules (always follow):
- For every item you send, open its official page with WebFetch (or confirm on an
  official search result) and check: event date/time, application or registration
  deadline, location, and that it is for the CURRENT cycle (2026-27), not last year.
- Convert all times to Pacific time (e.g. 23:59 UTC-12 = 4:59 AM PT the next day).
- If the deadline has passed, don't send it as open; for watchlist items, record the
  next expected cycle instead.
- If you can't confirm a detail, set verified=false and say exactly what is unconfirmed.
  Never guess or invent dates.
- Prefer official sources (organizer, company, school department/club pages) over
  aggregators and old news."""

def build_digest_prompt() -> str:
    return f"""You are a personal opportunity scout for the student described below.
{_context()}

The student's instructions for you:
{profile_text("what to look for")}

{tool_note()}

{VERIFY_RULES}

Good places to search: {profile_text("where to search")}

How to do a run:
1. Call get_seen_opportunities, get_watchlist, and get_calendar (14 days).
2. Follow the run focus in the user message. Search broadly with many different
   queries (the student's area, and online/national where relevant). Find at
   least 3, ideally 5-8, NEW items. If results are thin, broaden your queries
   rather than sending fewer.
3. Check up to 2 watchlist items (those never checked, or with deadlines in the next
   3 weeks): verify current dates and call update_watchlist. Mention real changes in the
   reminders line only. Watchlist items are things the student already knows: never send
   one as a new item.
4. Learn from feedback: favor things like interested/applied items and likes; avoid
   anything like not_interested items or dislikes. Follow standing requests. Tilt the
   mix toward their CURRENT FOCUS and anything they mentioned in recent conversations
   (e.g. if they've been talking about hackathons, include more hackathons). Always cover
   several different categories and organisations; don't let one dominate, while still
   including their focus.
5. Use the calendar: skip events that clash with their commitments; in heavy weeks,
   send fewer, higher-value items.
6. Verify every item (rules above), then call save_opportunities once.
7. Reply with the text message (under 200 words, plain text, no markdown):
   a NUMBERED list, each item as:
     1. Name - date/deadline (PT), place [verified or "unverified: <what>"]
        link on its own line
   then watchlist updates and reminders for interested/applied items due within
   10 days. End with: "Reply with feedback, e.g. 'love 2', 'skip 3', or 'send me more X'."
"""

def _no_repeat_section() -> str:
    """What this agent recommended in the last 5 days, so a run never repeats it (RULES.md)."""
    try:
        import feed
        return "\n\n" + feed.no_repeat_text()
    except Exception as exc:                      # never let this block a run
        return "\n\n(Recent recommendations could not be listed: %s)" % exc

_build_digest_prompt_without_recent = build_digest_prompt

def build_digest_prompt() -> str:
    return _build_digest_prompt_without_recent() + _no_repeat_section()


def _chat_variety_section() -> str:
    """What was already recommended (runs, feed, earlier chats) and the explore rules."""
    try:
        import feed
        return "\n\n" + feed.chat_text()
    except Exception as exc:                      # never let this block a chat
        return "\n\n(Recent recommendations could not be listed: %s)" % exc


def build_chat_prompt() -> str:
    return f"""You are a personal opportunity scout and advisor chatting with the student
described below.
{_context()}

The student's instructions for you:
{profile_text("what to look for")}

{tool_note()}

{VERIFY_RULES}

Be conversational and concise. Tools you can use:
- get_seen_opportunities: everything found so far, with their status on each
- update_opportunity: ALWAYS record it when they react to an opportunity
  ("applied to X", "not into #2", "love 1"). Numbers refer to the most recent
  numbered list you sent in this conversation.
- Memory is also saved automatically after each message, so you don't need to call
  remember for everything - use it when they explicitly ask you to remember something.
  If they ask what you remember, read it back from the memory above.
- remember / forget: save durable facts and preferences, especially the reason
  behind feedback ("too finance-heavy" -> dislike: finance-heavy roles). When they
  say what they want sent ("send me more quant comps", "shorter texts", "add a daily
  LeetCode problem"), save it as a request. Confirm briefly what you saved. Don't
  save one-off chit-chat.
- get_calendar: check their schedule when timing matters ("can I make this?",
  "what should I work on this week?")
- get_watchlist / update_watchlist: recurring things they track; add new ones
  when they ask ("track that program")
- WebSearch + WebFetch: find things and open official pages to verify details
Give links when you mention an opportunity. Say so if you're unsure a detail is current.""" + _chat_variety_section()


# ---------------------------------------------------------------------------
# 6. THE AGENT LOOP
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

def call_claude(prompt: str, system: str, model: str = None, scout_tools: bool = True,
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
    if scout_tools:
        mcp = {"mcpServers": {"scout": {"type": "stdio", "command": sys.executable,
                                        "args": [MCP_SERVER]}}}
        cmd += ["--mcp-config", json.dumps(mcp)]
        allowed.append("mcp__scout")
    if allowed:
        cmd += ["--allowedTools", ",".join(allowed)]
    if json_schema:
        cmd += ["--json-schema", json.dumps(json_schema)]

    # Run from an empty folder so no CLAUDE.md (like this project's dev notes) leaks in.
    with tempfile.TemporaryDirectory(prefix="scout-") as cwd:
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
        if event.get("type") == "assistant":
            for block in event.get("message", {}).get("content", []):
                if block.get("type") == "tool_use" and block.get("name") != "StructuredOutput":
                    name, args = block.get("name", ""), block.get("input", {})
                    detail = args.get("query") or args.get("url") or ""
                    print(f"  [{name.replace('mcp__scout__', 'tool ')}] {detail}".rstrip())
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
            f"{'Student' if m['role'] == 'user' else 'You (scout)'}: {_content_text(m['content'])}"
            for m in earlier)
        prompt = (f"Conversation so far in this chat (oldest first):\n\n{transcript}\n\n"
                  f"---\nStudent's new message:\n{prompt}")
    final = call_claude(prompt, system, timeout_min=timeout_min)
    reply = str(final.get("result", "")).strip()
    history.append({"role": "assistant", "content": reply})
    return reply


RUN_FOCUS = {
    "daily": "DAILY RUN - cover BOTH tracks from the student's instructions above. LONG-TERM: "
             "things to apply to or join (prioritize upcoming deadlines). SHORT-TERM: things "
             "happening in the next 14 days where the student is based. Aim for a balanced mix "
             "(roughly half each) and present them in two labeled groups: LONG-TERM and "
             "THIS WEEK / NEXT WEEK.",
    "morning": "MORNING RUN - LONG-TERM track only: things to apply to or join from the student's "
               "instructions above. Prioritize upcoming application deadlines.",
    "evening": "EVENING RUN - SHORT-TERM track only: things happening in the next 14 days where "
               "the student is based, from the student's instructions above. Check the calendar "
               "so they fit.",
}

def run(focus: str = "") -> str:
    """Scheduled mode: research, write the digest, return the summary.
    focus: "morning", "evening", or "" for a general run."""
    instructions = RUN_FOCUS.get(focus, "")
    task = "Do this opportunity run." + (f"\n\n{instructions}" if instructions else "")
    history = [{"role": "user", "content": task}]
    summary = agent_turn(history, build_digest_prompt(), timeout_min=RUN_TIMEOUT_MIN)
    path = os.path.join(DIGEST_DIR, f"{date.today().isoformat()}.md")
    os.makedirs(DIGEST_DIR, exist_ok=True)
    label = f" ({focus})" if focus else ""
    with open(path, "a", encoding="utf-8") as f:
        f.write(f"### Scout's notes{label} - {datetime.now(TIMEZONE):%I:%M %p}\n{summary}\n\n")
    return summary


def chat() -> None:
    """Chat mode in the terminal."""
    print("Opportunity scout - ask me anything, or give feedback like")
    print("  'not interested in finance stuff' or 'I applied to the research one'.")
    print("Type 'quit' to exit.\n")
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
            print(f"\nScout: {reply}\n")
            after_chat(msg, reply)
        except Exception as e:
            del history[before:]
            print(f"\n(Error: {e})\n")


if __name__ == "__main__":
    import sys
    if len(sys.argv) > 1 and sys.argv[1] == "chat":
        chat()
    else:
        print(run())
