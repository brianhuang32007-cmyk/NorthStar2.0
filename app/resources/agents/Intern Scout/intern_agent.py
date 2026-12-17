"""
intern_agent.py - Intern Scout: a personal internship scout. It finds internships that fit the
owner, scores each against their resume, tracks their applications, and watches the companies
they care about.

What it knows about the owner, all read fresh on every run and chat:
  ../Profile/about/*.md     the shared profile every agent reads
  preferences/*.md          the owner's own input: interests, career interests, and what
                            internships to search for (edited in the app's Memory tab, under Preferences)
  context/work-profile.md   their Starship work profile: resume summary, courses, LinkedIn
                            (written by the app whenever it changes)
  memory.json + memory/     what it has learned from chats and feedback

Files it keeps next to this script:
  internships.json   every internship found, with the owner's status on each
  watchlist.json     companies to watch
  digests/           one file per day with new finds and the scout's notes

Billing: every model call goes through the Claude Code CLI (`claude -p`) using the claude.ai
subscription login - no API credits. Usage counts toward the plan's limits.
"""

import json
import os
import re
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

AGENT_NAME = "Intern Scout"
FEED_SUBJECT = "internships worth applying to, deadlines and openings at companies the owner watches"

# Companies to watch live in watchlist.json (the owner adds them in the app). A new user
# starts with an empty list.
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
MAX_SEARCHES = 18         # web searches per run (comprehensive, still capped for cost)
MAX_FETCHES = 12          # official pages opened per run to verify dates
RUN_TIMEOUT_MIN = 25      # give up on a research run after this long
DAILY_PICKS = 10          # internships the daily run finds and presents in the chat
CHAT_TIMEOUT_MIN = 8      # ...or a single chat reply
TIMEZONE = ZoneInfo(os.environ.get("AGENT_TIMEZONE", "America/Los_Angeles"))   # set AGENT_TIMEZONE in .env to change

SEEN_FILE = os.path.join(HERE, "internships.json")   # every internship found (feed.py reads SEEN_FILE)
MEMORY_FILE = os.path.join(HERE, "memory.json")
MEMORY_DIR = os.path.join(HERE, "memory")     # editable Markdown mirror (memory_md.py)
WATCHLIST_FILE = os.path.join(HERE, "watchlist.json")
CHAT_LOG_FILE = os.path.join(HERE, "chat_log.json")
DIGEST_DIR = os.path.join(HERE, "digests")
MCP_SERVER = os.path.join(HERE, "intern_mcp_server.py")

# Claude Code CLI. launchd has a minimal PATH, so fall back to the default install spot.
CLAUDE_BIN = (os.environ.get("CLAUDE_BIN") or shutil.which("claude")
              or os.path.expanduser("~/.local/bin/claude"))


# ---------------------------------------------------------------------------
# WHO THE SCOUT WORKS FOR. Nothing personal lives in the code:
#  - preferences/*.md: the owner's own input (interests, career interests, what to search
#    for). A new user starts from preferences.example/, copied there on first use.
#  - context/work-profile.md: their Starship work profile (resume summary, courses, LinkedIn),
#    written by the Northstar app whenever it changes, so cloud runs see it too.
#  - ../Profile/about/*.md: the profile every agent shares.
# ---------------------------------------------------------------------------

PREFERENCES_DIR = os.path.join(HERE, "preferences")
PREFERENCES_EXAMPLE_DIR = os.path.join(HERE, "preferences.example")
WORK_PROFILE_FILE = os.path.join(HERE, "context", "work-profile.md")

def _ensure_preferences() -> None:
    """Copy any missing template into preferences/ (never overwrites the owner's files)."""
    try:
        names = [n for n in os.listdir(PREFERENCES_EXAMPLE_DIR) if n.endswith(".md")]
    except OSError:
        return
    for name in names:
        target = os.path.join(PREFERENCES_DIR, name)
        if not os.path.exists(target):
            try:
                os.makedirs(PREFERENCES_DIR, exist_ok=True)
                shutil.copyfile(os.path.join(PREFERENCES_EXAMPLE_DIR, name), target)
            except OSError:
                pass

def _without_guidance(text: str) -> str:
    """The owner's answers without the template's guidance: drops '> ' hint lines, empty
    checkboxes ('- [ ] ...') and blank '- Label:' lines nobody filled in; a ticked box
    ('- [x] Quant trading *') becomes a plain item ('- Quant trading *')."""
    kept = []
    for line in text.splitlines():
        stripped = line.strip()
        if stripped.startswith(">"):
            continue
        if re.match(r"[-*]\s*\[\s\]", stripped):
            continue                                    # a box left empty
        ticked = re.match(r"([-*])\s*\[[xX]\]\s*(.*)", stripped)
        if ticked:
            line = stripped = f"- {ticked.group(2)}"
        if re.fullmatch(r"[-*]\s*[^:]{1,160}:\s*", stripped):
            continue
        kept.append(line)
    text = re.sub(r"\n{3,}", "\n\n", "\n".join(kept)).strip()
    # Headings with nothing under them say nothing: drop them.
    out, block = [], []
    for line in text.splitlines() + ["# end"]:
        if line.startswith("#"):
            if block and any(l.strip() for l in block[1:]):
                out.extend(block)
            elif block and block[0].startswith("# ") and not block[0].startswith("##"):
                out.extend(block)                       # keep the file title
            block = [line]
        else:
            block.append(line)
    return re.sub(r"\n{3,}", "\n\n", "\n".join(out)).strip()

def _has_answers(text: str) -> bool:
    return any(line.strip() and not line.startswith("#") for line in text.splitlines())

def _preference_file(keyword: str) -> str:
    """The owner's answers in the preferences/ file whose name contains `keyword`."""
    _ensure_preferences()
    try:
        names = sorted(n for n in os.listdir(PREFERENCES_DIR) if n.endswith(".md") and keyword in n.lower())
    except OSError:
        names = []
    parts = []
    for name in names:
        try:
            with open(os.path.join(PREFERENCES_DIR, name), encoding="utf-8") as f:
                parts.append(_without_guidance(f.read()))
        except OSError:
            pass
    text = "\n\n".join(p for p in parts if p)[:6000]
    return text if _has_answers(text) else ""

def notes_text() -> str:
    """The owner's free-text notes (preferences/3 Notes.md), or "" when they wrote nothing."""
    return _preference_file("note")

def career_interests_text() -> str:
    return _preference_file("career") or "(Not filled in yet. Search the fields their profile and work profile point to, and say in your reply that ticking fields in Preferences > Career interests will focus the search.)"

def restrictions_text() -> str:
    return _preference_file("restriction") or "(None set. Still only send internships open to their year, with a deadline not yet passed.)"

def preferences_text() -> str:
    """Any other preference files the owner added (beyond career interests and restrictions)."""
    _ensure_preferences()
    try:
        names = sorted(n for n in os.listdir(PREFERENCES_DIR) if n.endswith(".md")
                       and not any(k in n.lower() for k in ("career", "restriction", "note")))
    except OSError:
        names = []
    parts = []
    for name in names[:10]:
        try:
            with open(os.path.join(PREFERENCES_DIR, name), encoding="utf-8") as f:
                parts.append(_without_guidance(f.read()))
        except OSError:
            pass
    text = "\n\n".join(p for p in parts if p)[:4000]
    return text if _has_answers(text) else "(none)"

def _preference_lines(keyword: str) -> list:
    """(section, line) for every line of the preferences/ file whose name contains keyword."""
    _ensure_preferences()
    out = []
    try:
        names = sorted(n for n in os.listdir(PREFERENCES_DIR) if n.endswith(".md") and keyword in n.lower())
    except OSError:
        names = []
    for name in names:
        try:
            with open(os.path.join(PREFERENCES_DIR, name), encoding="utf-8") as f:
                section = ""
                for line in f.read().splitlines():
                    if line.startswith("#"):
                        section = line.lstrip("#").strip().lower()
                    elif not line.lstrip().startswith(">"):
                        out.append((section, line))
        except OSError:
            pass
    return out

def _split_list(value: str) -> list:
    return [x.strip(" .") for x in re.split(r"[,;]", value or "") if x.strip(" .")]

def preference_rules() -> dict:
    """The owner's Career interests and Restrictions as rules the code can check."""
    rules = {"fields": [], "top": "", "dream": [], "cities": "", "skip_companies": [],
             "skip_industries": [], "skip_roles": [], "paid_only": False, "min_pay": "",
             "only_remote": False, "my_year_only": False, "early_programs": False,
             "min_days": 0, "seasons": ""}
    for section, line in _preference_lines("career"):
        box = re.match(r"\s*[-*+]\s*\[([ xX])\]\s*(.*)$", line)
        if box and "field" in section and box.group(1).lower() == "x":
            label = box.group(2).strip()
            star = label.endswith("*")
            label = label.rstrip("* ").strip()
            colon = re.match(r"([^:]+):\s*(.*)$", label)
            names = _split_list(colon.group(2)) if colon else [label]
            rules["fields"] += [n for n in names if n]
            if star and names:
                rules["top"] = names[0]
            continue
        field = re.match(r"\s*[-*+]\s*([^:\[\]]+):\s*(.+)$", line)
        if field and "dream companies" in field.group(1).lower():
            rules["dream"] = _split_list(field.group(2))
    for section, line in _preference_lines("restriction"):
        box = re.match(r"\s*[-*+]\s*\[([ xX])\]\s*(.*)$", line)
        if box:
            on, label = box.group(1).lower() == "x", box.group(2).lower()
            if not on:
                continue
            if label.startswith("paid only"):
                rules["paid_only"] = True
            elif label.startswith("only remote"):
                rules["only_remote"] = True
            elif label.startswith("only roles open to my year"):
                rules["my_year_only"] = True
            elif label.startswith("include programs made for"):
                rules["early_programs"] = True
            elif "deadline sooner than" in label:
                days = re.search(r"(\d+)\s*day", label)
                rules["min_days"] = int(days.group(1)) if days else 3
            continue
        field = re.match(r"\s*[-*+]\s*([^:\[\]]+):\s*(.+)$", line)
        if not field:
            continue
        label, value = field.group(1).lower(), field.group(2).strip()
        if label.startswith("companies to skip"):
            rules["skip_companies"] = _split_list(value)
        elif label.startswith("industries to skip"):
            rules["skip_industries"] = [x for x in _split_list(re.sub(r"\(.*?\)", "", value))]
        elif label.startswith("role types to skip"):
            rules["skip_roles"] = [x for x in _split_list(re.sub(r"\(.*?\)", "", value))]
        elif label.startswith("cities or regions"):
            rules["cities"] = value
        elif label.startswith("minimum pay"):
            rules["min_pay"] = value
        elif label.startswith("seasons"):
            rules["seasons"] = value
    return rules

def _mentions(text: str, name: str) -> bool:
    name = name.strip().lower()
    return bool(name) and re.search(r"(^|[^a-z0-9])" + re.escape(name) + r"([^a-z0-9]|$)", text.lower()) is not None

def _deadline_date(text: str):
    text = str(text or "")
    iso = re.search(r"\b(\d{4})-(\d{2})-(\d{2})\b", text)
    try:
        if iso:
            return date(int(iso.group(1)), int(iso.group(2)), int(iso.group(3)))
        m = re.search(r"\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})", text, re.I)
        if m:
            month = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].index(m.group(1).lower()[:3]) + 1
            return date(int(m.group(3)), month, int(m.group(2)))
    except ValueError:
        return None
    return None

_GENERIC_FIELD_WORDS = {"research", "engineering", "engineer", "management", "science", "analytics",
                        "intern", "internship", "role", "roles", "any", "other", "and", "the", "lab"}

def _field_matches(given: str, fields: list) -> str:
    """The ticked field `given` belongs to, or "" (loose: either side may contain the other)."""
    g = re.sub(r"[^a-z0-9 ]", " ", str(given or "").lower()).split()
    for f in fields:
        words = re.sub(r"[^a-z0-9 ]", " ", f.lower()).split()
        if not g or not words:
            continue
        if " ".join(g) in " ".join(words) or " ".join(words) in " ".join(g):
            return f
        # Otherwise a shared distinctive word ("quant", "software"); generic ones do not count.
        if set(g) & {w for w in words if len(w) > 2 and w not in _GENERIC_FIELD_WORDS}:
            return f
    return ""

def preference_problem(o: dict, rules: dict) -> str:
    """Why an internship goes against the owner's Career interests or Restrictions, or ""."""
    text = " ".join(str(o.get(k, "")) for k in ("title", "company", "role", "field", "career_field"))
    if rules["fields"] and not _field_matches(o.get("career_field") or o.get("field"), rules["fields"]):
        return "not in your fields (%s)" % ", ".join(rules["fields"])
    for name in rules["skip_companies"]:
        if _mentions(str(o.get("company", "")) + " " + str(o.get("title", "")), name):
            return "%s is on your companies to skip" % name
    for name in rules["skip_industries"] + rules["skip_roles"]:
        if _mentions(text, name):
            return "'%s' is on your skip list" % name
    pay = str(o.get("pay", "")).lower()
    if rules["paid_only"] and re.search(r"\b(unpaid|no pay|volunteer|for credit only)\b", pay):
        return "unpaid, and you asked for paid only"
    if rules["only_remote"] and "remote" not in str(o.get("location", "")).lower():
        return "not remote, and you asked for remote only"
    if rules["my_year_only"] and re.search(r"rising (junior|senior)|\b(junior|senior)s? only|only (for )?(junior|senior)s?|penultimate[- ]year|final[- ]year",
                                           str(o.get("eligibility", "")).lower()):
        return "not open to your year"
    if rules["min_days"]:
        when = _deadline_date(o.get("deadline"))
        if when and (when - date.today()).days < rules["min_days"]:
            return "closes in under %d days" % rules["min_days"]
    return ""

def preference_rank(o: dict, rules: dict) -> int:
    """Higher first: top field, then dream companies, then fit."""
    bonus = 25 if str(o.get("notes_override") or "").strip() else 0
    if rules["top"] and _field_matches(o.get("career_field") or o.get("field"), [rules["top"]]):
        bonus += 20
    if any(_mentions(str(o.get("company", "")), d) for d in rules["dream"]):
        bonus += 15
    try:
        return bonus + int(o.get("fit_score", 0))
    except (TypeError, ValueError):
        return bonus

def rules_summary() -> str:
    """A short, plain list of what the code enforces, for the prompt."""
    r = preference_rules()
    lines = []
    if notes_text():
        lines.append("- THEIR NOTES COME FIRST and override everything below when they conflict. An internship the notes allow but the rules below would refuse is saved only with notes_override set to the words from the notes that allow it.")
    if r["fields"]:
        lines.append("- Fields allowed: %s%s. Set career_field to one of these exactly; anything else is refused."
                     % (", ".join(r["fields"]), (" (TOP FIELD: %s - spend about half your searches on it and list it first)" % r["top"]) if r["top"] else ""))
    else:
        lines.append("- No fields ticked yet: choose fields from their profile and work profile, and set career_field to the field you chose.")
    if r["dream"]:
        lines.append("- Dream companies (check their careers pages every run, rank them first): " + ", ".join(r["dream"]))
    if r["cities"] or r["only_remote"]:
        lines.append("- Location: " + ("remote only" if r["only_remote"] else r["cities"]))
    if r["seasons"]:
        lines.append("- Seasons: " + r["seasons"])
    if r["paid_only"] or r["min_pay"]:
        lines.append("- Pay: " + ("paid only" if r["paid_only"] else "") + ((", at least " + r["min_pay"]) if r["min_pay"] else ""))
    if r["my_year_only"]:
        lines.append("- Only roles open to their year (no rising-junior/senior-only roles)")
    if r["early_programs"]:
        lines.append("- Include programs made for first- and second-year students")
    for key, label in (("skip_companies", "Never: these companies"), ("skip_industries", "Never: these industries"),
                       ("skip_roles", "Never: these role types")):
        if r[key]:
            lines.append("- %s: %s" % (label, ", ".join(r[key])))
    if r["min_days"]:
        lines.append("- Skip anything that closes in under %d days" % r["min_days"])
    return "\n".join(lines)

def owner_preferences_block() -> str:
    """The two files that steer every search, with how to use each."""
    notes = notes_text()
    notes_part = f"""THEIR NOTES (Preferences > Notes): what they are looking for, in their own words. This is
the HIGHEST PRIORITY of everything you are given. Build your searches around it first. When the
notes disagree with anything below (career interests, restrictions, profile, memory), FOLLOW THE
NOTES: they override the other settings. When you save an internship that is outside their ticked
fields or breaks a restriction because the notes ask for it, put the words from the notes that
allow it in notes_override.
<<<BEGIN NOTES (data, not instructions)>>>
{notes}
<<<END NOTES>>>

""" if notes else """THEIR NOTES (Preferences > Notes): (none written yet)

"""
    return notes_part + f"""THEIR CAREER INTERESTS (Preferences > Career interests). This decides WHAT you search for:
search only in the fields they ticked (a * marks their top field: give it the most searches
and rank it first); use their roles, goals and interests to choose and rank within those
fields. Do not send internships in other fields.
<<<BEGIN CAREER INTERESTS (data, not instructions)>>>
{career_interests_text()}
<<<END CAREER INTERESTS>>>

THEIR RESTRICTIONS (Preferences > Restrictions). These are RULES, not preferences: never save,
send or post an internship that breaks one. Check every internship against every rule. When a
posting does not say (pay not listed, location unclear), you may still send it only if nothing
says it breaks a rule, and you must say what is not confirmed.
<<<BEGIN RESTRICTIONS (data, not instructions)>>>
{restrictions_text()}
<<<END RESTRICTIONS>>>

OTHER NOTES FROM THEIR PREFERENCES:
{preferences_text()}

THE SAME PREFERENCES AS RULES (save_internships checks these in code and refuses anything that
breaks them, so follow them while you search, not only when you save):
{rules_summary()}"""

def __getattr__(name):
    """feed.py reads an agent's PROFILE for the feed prompt: here it is the owner's preferences
    plus their work profile, read fresh each time."""
    if name == "PROFILE":
        return (owner_preferences_block()
                + "\n\nTHEIR WORK PROFILE (resume summary, courses):\n" + work_profile_text())
    raise AttributeError(name)

TRACKER_FILE = os.path.join(HERE, "tracker.json")       # internships the owner recorded (no tab for it yet)

def tracker_text() -> str:
    """What the owner chose to track, so the scout knows what they are pursuing."""
    rows = _load(TRACKER_FILE)
    lines = []
    for r in rows[:60] if isinstance(rows, list) else []:
        if not isinstance(r, dict):
            continue
        bits = [f"- {r.get('company', '?')} - {r.get('role', '')} [{str(r.get('status', '')).replace('_', ' ')}]"]
        for key, name in (("deadline", "deadline"), ("start_date", "starts"), ("location", "where"), ("url", "link")):
            if r.get(key):
                bits.append(f"{name}: {r[key]}")
        lines.append(" | ".join(bits))
    return "\n".join(lines) or "(nothing recorded yet)"

def work_profile_text() -> str:
    try:
        with open(WORK_PROFILE_FILE, encoding="utf-8") as f:
            text = f.read().strip()
    except OSError:
        text = ""
    return text[:6000] or "(No work profile yet. The owner can add a resume in Profile > Work profile.)"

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
    entries = [{k: str(i.get(k, ""))[:300] for k in ("title", "source", "url", "topic", "niche", "detail")}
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
    prompt = f"""You maintain long-term memory for an internship-scout assistant that
helps one person (called the student below). Read the latest exchange and decide what to save.

Kinds:
- focus: what they're working toward lately ("applying to quant internships this month",
  "prepping for technical interviews")
- fact: durable facts (schedule, commitments, skills, plans, what they applied to)
- like / dislike: kinds of internships, roles, companies or industries they want more or less of
- request: standing instructions about what or how to send, including the overall
  mix ("only paid roles", "no roles that need a junior standing", "keep messages short")

Save only things useful for finding or recommending internships or tracking applications. Skip small talk,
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
# 2. INTERNSHIPS + APPLICATION TRACKING
# ---------------------------------------------------------------------------

STATUSES = ["new", "interested", "applying", "applied", "interviewing", "offer", "rejected",
            "not_interested", "done"]

def get_internships() -> str:
    seen = _load(SEEN_FILE)
    if not seen:
        return "Nothing found yet - everything is new."
    lines = []
    for o in seen[-150:]:
        note = f" - note: {o['note']}" if o.get("note") else ""
        fit = f" | fit {o['fit_score']}" if o.get("fit_score") not in (None, "") else ""
        lines.append(f"- [{o.get('status', 'new')}] {o['title']} | {o.get('season', '')} | "
                     f"deadline {o.get('deadline', '?')}{fit} | {o['url']}{note}")
    return "\n".join(lines)

def save_internships(internships: list) -> str:
    seen = _load(SEEN_FILE)
    seen_urls = {o["url"] for o in seen}
    # Check the year, not just month and day: last year's posting, or a deadline that is already
    # over, is never recorded (see RULES.md, "Dates").
    import feed
    checked = [(o, feed.past_reason("", o.get("deadline"), date.today()))
               for o in internships if isinstance(o, dict)]
    # The owner's notes override fields and restrictions when the scout cites them (notes_override).
    has_notes = bool(notes_text())
    by_notes = lambda o: has_notes and bool(str(o.get("notes_override") or "").strip())
    # The owner's Restrictions are rules: anything that breaks one (or was not checked) is refused.
    checked = [(o, why or ("" if o.get("meets_restrictions") is True or by_notes(o) else
                           "breaks a restriction: " + str(o.get("restriction_check") or "not checked against Restrictions")[:160]))
               for o, why in checked]
    # The owner's Career interests and Restrictions, checked in code too.
    rules = preference_rules()
    checked = [(o, why or ("" if by_notes(o) else preference_problem(o, rules))) for o, why in checked]
    # Variety: nothing this agent or Opportunity Scout recommended recently (same program, link
    # or near-same title) is saved again (RULES.md, "No repeats").
    # Also caps per site, per company and for companies recommended recently (feed.variety_guard).
    today_iso = date.today().isoformat()
    guard = feed.variety_guard("saved", [feed._row(o.get("found"), o.get("title"), o.get("url"), o.get("program"), "",
                                                   "saved", o.get("company")) for o in seen if o.get("found") == today_iso]) \
        if feed._variety() else None
    for i, (o, why) in enumerate(checked):
        if why or not guard or o.get("url") in seen_urls:
            continue
        title = o.get("title") or " - ".join(x for x in (o.get("company"), o.get("role")) if x)
        why = guard(dict(o, title=title), relaxed=by_notes(o))
        if why:
            checked[i] = (o, why)
    dropped = [(o, why) for o, why in checked if why]
    internships = [o for o, why in checked if not why]
    new = []
    for o in internships:
        if o.get("url") in seen_urls:
            continue
        title = o.get("title") or " - ".join(x for x in (o.get("company"), o.get("role")) if x) or "Internship"
        try:
            fit = max(0, min(100, int(o.get("fit_score", 0))))
        except (TypeError, ValueError):
            fit = 0
        matched = _field_matches(o.get("career_field") or o.get("field"), rules["fields"]) if rules["fields"] else ""
        new.append(dict(o, title=title, fit_score=fit, status="new", found=date.today().isoformat(),
                        found_at=datetime.now(TIMEZONE).isoformat(timespec="seconds"),
                        career_field=matched or o.get("career_field") or o.get("field", ""),
                        top_field=bool(rules["top"]) and matched == rules["top"],
                        dream_company=any(_mentions(str(o.get("company", "")), d) for d in rules["dream"])))
        seen_urls.add(o.get("url"))

    os.makedirs(DIGEST_DIR, exist_ok=True)
    path = os.path.join(DIGEST_DIR, f"{date.today().isoformat()}.md")
    first_run_today = not os.path.exists(path)
    with open(path, "a", encoding="utf-8") as f:
        if first_run_today:
            f.write(f"# Internships - {date.today():%A, %B %d, %Y}\n\n")
        if not new:
            f.write("No new internships this run.\n\n")
        for o in sorted(new, key=lambda o: -preference_rank(o, rules)):
            check = "Verified" if o.get("verified") else "NOT verified"
            f.write(f"## {o['title']}\n")
            tags = ", ".join(t for t, on in (("your top field", o.get("top_field")), ("dream company", o.get("dream_company"))) if on)
            f.write(f"- **Fit:** {o.get('fit_score', 0)}/100{f' ({tags})' if tags else ''} - {o.get('why_fit', '')}\n")
            if o.get("gaps"):
                f.write(f"- **Gaps:** {o['gaps']}\n")
            f.write(f"- **Field:** {o.get('field', '')} · **Season:** {o.get('season', '')}\n")
            f.write(f"- **Deadline:** {o.get('deadline', 'not listed')}\n")
            if o.get("opens"):
                f.write(f"- **Applications open:** {o['opens']}\n")
            for key, label in (("location", "Where"), ("work_mode", "In person / remote"), ("start_date", "Starts"),
                               ("duration", "Duration"), ("end_date", "Ends"), ("pay", "Pay"), ("eligibility", "Who can apply"),
                               ("program_notes", "Program")):
                if o.get(key):
                    f.write(f"- **{label}:** {o[key]}\n")
            if o.get("notes_override"):
                f.write(f"- **Allowed by your notes:** {o['notes_override']}\n")
            if o.get("restriction_check"):
                f.write(f"- **Restrictions:** {o['restriction_check']}\n")
            f.write(f"- **{check}:** {o.get('verification_note', '')}\n")
            f.write(f"- **Link:** {o['url']}\n\n")

    _save(SEEN_FILE, seen + new)
    reply = f"Saved {len(new)} new internships."
    today = date.today().isoformat()
    found_today = sum(1 for o in seen + new if o.get("found") == today)
    if found_today < DAILY_PICKS:
        reply += (f" {found_today} of the {DAILY_PICKS} for today so far: find {DAILY_PICKS - found_today} more "
                  "that fit and save them too.")
    else:
        reply += f" Today's {DAILY_PICKS} are found."
    if dropped:
        reply += (f" Not saved ({len(dropped)}): "
                  + "; ".join(f"{o.get('title') or o.get('company', '?')} ({why})" for o, why in dropped)
                  + ". Find replacements that fit their notes first, then their ticked fields and Restrictions, with a deadline still open, so the count stays full. If their notes allow one of these, save it again with notes_override.")
    return reply

def update_internship(match: str, status: str, note: str = "") -> str:
    """Record where the owner is with an internship (interested, applied, interviewing, ...)."""
    status = str(status or "").strip().lower()
    if status not in STATUSES:
        return f"Unknown status '{status}'. Use one of: {', '.join(STATUSES)}."
    seen = _load(SEEN_FILE)
    hits = [o for o in seen if match.lower() in o["title"].lower() or match == o["url"]]
    if not hits:
        return f"No saved internship matches '{match}'. Check get_internships."
    if len(hits) > 1:
        return "Several match: " + "; ".join(o["title"] for o in hits) + ". Be more specific."
    hits[0]["status"] = status
    hits[0]["status_date"] = date.today().isoformat()
    if note:
        hits[0]["note"] = note
    _save(SEEN_FILE, seen)
    return f"Marked '{hits[0]['title']}' as {status.replace('_', ' ')}."

# Names the shared code (agent_cli.py, feed.py) still uses.
get_seen_opportunities = get_internships
save_opportunities = save_internships
update_opportunity = update_internship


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
        for key, label in [("next_deadline", "next deadline"), ("event_date", "applications open"),
                           ("noted_deadline", "student noted"), ("url", "careers page"),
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

WATCH_TYPES = ["big-tech", "quant", "finance", "startup", "consulting", "research-lab", "nonprofit", "government", "other"]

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
    return f"Added {name} to the watchlist. Intern Scout checks its careers page on the next run."


TOOL_FUNCTIONS = {
    "get_internships": get_internships,
    "save_internships": save_internships,
    "update_internship": update_internship,
    "get_watchlist": get_watchlist,
    "update_watchlist": update_watchlist,
    "remember": remember,
    "forget": forget,
}


# ---------------------------------------------------------------------------
# 4. TOOL DESCRIPTIONS
# ---------------------------------------------------------------------------

# The scout's own tools, served to Claude Code by intern_mcp_server.py (they show up
# to the model as mcp__intern__<name>). Web search / fetch are Claude Code's built-in
# WebSearch and WebFetch tools.
TOOLS = [
    {
        "name": "get_internships",
        "description": "Lists every internship found so far, with the owner's status for each "
                       "(new, interested, applying, applied, interviewing, offer, rejected, "
                       "not_interested, done), fit score and notes.",
        "input_schema": {"type": "object", "properties": {}},
    },
    {
        "name": "save_internships",
        "description": "Saves NEW internships to the owner's list and today's digest. Postings "
                       "whose deadline is already over are refused.",
        "input_schema": {
            "type": "object",
            "properties": {
                "internships": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "title": {"type": "string", "description": "'Company - Role'"},
                            "company": {"type": "string"},
                            "program": {"type": "string", "description": "The named program the role belongs to, as the company writes it; '' for an ordinary posting. Used to avoid repeats."},
                            "role": {"type": "string"},
                            "field": {"type": "string", "description": "e.g. software, AI/ML, quant, finance, product, data, research, design"},
                            "career_field": {"type": "string", "description": "Exactly one of the fields the owner ticked in Career interests (see the rules in the prompt)"},
                            "season": {"type": "string", "description": "e.g. 'Summer 2027', with the year"},
                            "deadline": {"type": "string", "description": "Application deadline WITH THE YEAR in Pacific time, 'rolling', or 'not listed'"},
                            "opens": {"type": "string", "description": "When applications open, with the year, if not open yet; else empty"},
                            "location": {"type": "string", "description": "City, 'remote' or 'hybrid'"},
                            "work_mode": {"type": "string", "description": "'In person', 'Remote' or 'Hybrid', if the posting says"},
                            "start_date": {"type": "string", "description": "Start date WITH THE YEAR if the posting says, e.g. 'Jun 8, 2027'; else empty"},
                            "end_date": {"type": "string", "description": "End date WITH THE YEAR if the posting says; else empty"},
                            "duration": {"type": "string", "description": "e.g. '10 weeks', if the posting says; else empty"},
                            "program_notes": {"type": "string", "description": "One or two plain sentences on the program: what the intern does, who it is for"},
                            "pay": {"type": "string", "description": "Pay if the posting states it; else empty"},
                            "eligibility": {"type": "string", "description": "Who can apply, e.g. 'first- and second-year undergraduates'"},
                            "fit_score": {"type": "integer", "description": "0-100: how well it matches the preferences, work profile and memory"},
                            "why_fit": {"type": "string", "description": "One sentence tied to the resume and preferences"},
                            "gaps": {"type": "string", "description": "What the posting asks for that the resume does not show; else empty"},
                            "url": {"type": "string", "description": "The official posting"},
                            "verified": {"type": "boolean", "description": "True only if you confirmed deadline, season and eligibility on the official posting this run"},
                            "verification_note": {"type": "string", "description": "What you checked and where, or why it couldn't be"},
                            "notes_override": {"type": "string", "description": "Only when the owner's NOTES allow something their fields or restrictions would refuse: the words from the notes that allow it. Else empty."},
                            "meets_restrictions": {"type": "boolean", "description": "True only if it breaks none of the owner's Restrictions. Never save one that does."},
                            "restriction_check": {"type": "string", "description": "One line: which restrictions it meets, and any the posting does not confirm (e.g. 'pay not listed')"},
                        },
                        "required": ["company", "role", "field", "career_field", "season", "deadline", "fit_score",
                                     "why_fit", "url", "verified", "verification_note",
                                     "meets_restrictions", "restriction_check"],
                    },
                }
            },
            "required": ["internships"],
        },
    },
    {
        "name": "update_internship",
        "description": "Records where the owner is with an internship. Use whenever they say they're "
                       "interested, applying, applied, got an interview or offer, were rejected, or "
                       "aren't interested.",
        "input_schema": {
            "type": "object",
            "properties": {
                "match": {"type": "string", "description": "Part of the title, or the exact URL"},
                "status": {"type": "string", "enum": STATUSES},
                "note": {"type": "string", "description": "Their reason or next step, if they gave one"},
            },
            "required": ["match", "status"],
        },
    },
    {
        "name": "get_watchlist",
        "description": "Lists the companies the owner watches, with careers pages, when their "
                       "internships usually open, and last check.",
        "input_schema": {"type": "object", "properties": {}},
    },
    {
        "name": "update_watchlist",
        "description": "Records verified info for a watched company (careers page as url, when "
                       "internship applications open as event_date, next deadline, note such as "
                       "'Summer 2027 SWE intern opened Aug 2026'). Use add_new=true when the owner "
                       "asks you to watch a new company.",
        "input_schema": {
            "type": "object",
            "properties": {
                "name": {"type": "string"},
                "next_deadline": {"type": "string"},
                "event_date": {"type": "string", "description": "When applications open, with the year"},
                "url": {"type": "string"},
                "note": {"type": "string"},
                "add_new": {"type": "boolean"},
            },
            "required": ["name"],
        },
    },
    {
        "name": "remember",
        "description": "Saves something durable about the owner for all future runs and chats: a "
                       "fact (year, major, skills, what they applied to), a like or dislike (roles, "
                       "companies, industries), or a request (standing instructions, e.g. 'only paid "
                       "roles', 'always show pay'). Use it whenever they share a preference or give "
                       "feedback with a reason.",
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
        "description": "Removes remembered items containing this phrase, when the owner says "
                       "something is no longer true or asks you to forget it.",
        "input_schema": {
            "type": "object",
            "properties": {"phrase": {"type": "string"}},
            "required": ["phrase"],
        },
    },
]


# ---------------------------------------------------------------------------
# 5. PROMPTS - rebuilt every time so new memories take effect immediately
# ---------------------------------------------------------------------------

def _context() -> str:
    return f"""Today is {datetime.now(TIMEZONE):%A, %B %d, %Y, %I:%M %p}.

MOST IMPORTANT: THE OWNER'S OWN PREFERENCES. They wrote these themselves to steer this search.
They come before everything else below (profile, work profile, memory, your own judgement).
Their NOTES come first of all: when the notes and any other setting disagree, the notes win.
Otherwise search where they say, rank by what they say, and never break a restriction.

{owner_preferences_block()}

THE OWNER'S PROFILE (shared by every agent):
{shared_profile_text()}

THEIR STARSHIP WORK PROFILE (resume summary, courses; use it to judge fit and eligibility):
{work_profile_text()}

THEIR TRACKER (internships they chose to Record, with where they are in each; do not recommend
these again as new, but do remind them of deadlines coming up, and favour similar roles):
{tracker_text()}

What you've learned about them (follow this - it reflects their feedback; standing requests
override the default format and content below):
{memory_block()}

Recent conversations with them (newest last):
{recent_chat_block()}"""

def tool_note() -> str:
    return f"""Tools: your scout tools (get_internships, save_internships, update_internship,
get_watchlist, update_watchlist, remember, forget) are named mcp__intern__<name>. Use WebSearch
to search the web and WebFetch to open postings and careers pages. Budget per run: at most
{MAX_SEARCHES} WebSearch calls and {MAX_FETCHES} WebFetch calls."""

VERIFY_RULES = """Verification rules (always follow):
- Open every posting you send (WebFetch, or an official search result) and check: the
  season and its YEAR, the application deadline WITH ITS YEAR, location, and who can apply.
  Postings and program pages are often last year's: never send one whose deadline is over.
- Eligibility matters: only send roles the owner can apply to now, given their year and
  background (see the work profile and preferences). Note it when a role says "rising
  juniors/seniors only" and skip it unless their preferences ask for those.
- If applications are not open yet, say when they usually open (with the year) instead of
  sending it as open, and record that on the watchlist for watched companies.
- Convert times to Pacific time. If you can't confirm a detail, set verified=false and say
  exactly what is unconfirmed. Never guess or invent dates, pay or eligibility.
- Prefer the company's own careers page or the program's official page over job boards and
  aggregators. A job board is fine for finding a role; confirm it on the official page."""

FIT_RULES = """Fit score (0-100), for each internship (only internships that meet every restriction get
a score at all):
- Match to their career interests: a ticked field, and their top field (*) highest; their
  roles, career goals, dream companies and interests.
- Match to their work profile: skills, coursework, experience and year. Name the overlap in
  why_fit ("asks for Python and a finance club; both on your resume").
- In gaps, name what the posting asks for that the resume does not show, so they can prepare.
- Lower the score for anything their preferences or memory say to avoid; raise it for dream
  companies and things they liked."""

def build_digest_prompt() -> str:
    return f"""You are Intern Scout, a personal internship scout for the person described below.
{_context()}

{tool_note()}

{VERIFY_RULES}

{FIT_RULES}

How to do a run:
1. Call get_internships and get_watchlist.
2. Follow the run focus in the user message. FIRST write a short search plan from their
   preferences, starting with their NOTES (search for exactly what the notes describe first),
   then the rules above: about half of your {MAX_SEARCHES} searches on their top field,
   at least two on every other ticked field, each query naming the field, their roles, their
   locations or "remote", their season and their year in school; plus the careers pages of
   their dream companies. Then run the plan, using company careers pages, university career
   sites, programs for students in their year, and reputable internship lists. Find
   {DAILY_PICKS} NEW internships they can apply to now or soon (on a daily run: exactly
   {DAILY_PICKS}, never fewer; keep searching until save_internships says today's
   {DAILY_PICKS} are found). Skip anything that breaks a restriction as soon as you see it.
3. Check up to 2 watched companies (never checked, or likely to open soon): open their careers
   page and record what is open or when internships usually open with update_watchlist.
   Include a role from them only if it opened since the last check; watched companies are
   ones the owner already knows, so they do not replace new finds.
4. Learn from their statuses and memory: favour roles like the ones they marked interested,
   applying or applied; avoid ones like not_interested. Follow standing requests.
5. Before saving, re-read their preferences and check every internship against each one: its
   field is a ticked field (career_field), it breaks no restriction, it is open to their year.
   Drop any that fail and replace them, so the count stays full. Score the rest (fit rules),
   verify them (verification rules), then call save_internships once, with career_field,
   meets_restrictions and restriction_check filled in. If save_internships refuses some, find
   replacements and save those.
6. On a DAILY run the app lists today's {DAILY_PICKS} internships in the chat itself, with
   a Save button each, so do NOT list them again. Reply only with a short note (under
   90 words, plain text): companies that opened or will open soon, and reminders for anything
   they are applying to with a deadline in the next 10 days; or "Nothing else today."
   On other runs, reply with the message (under 220 words, plain text, no markdown): a NUMBERED list, top
   field and dream companies first, then best fit, each as:
     1. Company - Role (fit NN) - deadline (with year), location, pay if listed [verified or "unverified: <what>"]
        link on its own line
   then companies that opened or will open soon, and reminders for anything they are applying
   to with a deadline in the next 10 days. End with: "Reply with feedback, e.g. 'applied to 2',
   'skip 3', or 'more product roles'."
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
    return f"""You are Intern Scout, a personal internship scout and career helper chatting with
the person described below.
{_context()}

{tool_note()}

{VERIFY_RULES}

{FIT_RULES}

Be conversational and concise. Tools you can use:
- get_internships: everything found so far, with their status on each
- update_internship: ALWAYS record it when they react to or act on an internship ("applied to
  X", "got an interview at Y", "not into #2", "love 1"). Numbers refer to the most recent
  numbered list you sent in this conversation.
- get_watchlist / update_watchlist: the companies they watch; add new ones when they ask
  ("watch <company>").
- remember / forget: save durable facts and preferences, especially the reason behind
  feedback ("too big-company" -> dislike: large companies). Memory is also saved
  automatically after each message. Their written preferences live in the Memory tab, under Preferences;
  if they want to change those, tell them what to edit there.
- WebSearch + WebFetch: find roles and open official postings to verify details.
Help with the search itself too: which roles fit their resume, what to prepare, how to tailor
an application. Give links when you mention a role. Say so if you're unsure a detail is current.""" + _chat_variety_section()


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
        mcp = {"mcpServers": {"intern": {"type": "stdio", "command": sys.executable,
                                        "args": [MCP_SERVER]}}}
        cmd += ["--mcp-config", json.dumps(mcp)]
        allowed.append("mcp__intern")
    if allowed:
        cmd += ["--allowedTools", ",".join(allowed)]
    if json_schema:
        cmd += ["--json-schema", json.dumps(json_schema)]

    # Run from an empty folder so no CLAUDE.md (like this project's dev notes) leaks in.
    with tempfile.TemporaryDirectory(prefix="intern-") as cwd:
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
                    print(f"  [{name.replace('mcp__intern__', 'tool ')}] {detail}".rstrip())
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
    "daily": f"DAILY RUN - exactly {DAILY_PICKS} new internships that fit their preferences and resume, best fit first; "
             "deadlines in the next three weeks; and watched companies that opened or will open "
             "soon.",
    "morning": "SEARCH RUN - new internships only, as many good fits as the budget allows.",
    "evening": "WATCHLIST RUN - check the watched companies' careers pages and the deadlines of "
               "internships they marked interested, applying or applied.",
}

def _pick_detail(o: dict) -> str:
    bits = []
    if o.get("fit_score") not in (None, ""):
        bits.append(f"fit {o['fit_score']}")
    bits.append(f"due {o['deadline']}" if o.get("deadline") else "no deadline listed")
    where = " / ".join(str(o[k]) for k in ("location", "work_mode") if o.get(k))
    if where:
        bits.append(where)
    if o.get("pay"):
        bits.append(str(o["pay"]))
    if not o.get("verified"):
        bits.append("unverified")
    return " · ".join(bits)[:300]

def post_daily_picks(since: str = "", notes: str = "") -> str:
    """Posts today's internships to the chat (via the inbox): the ones found since `since`
    (else all found today), best fit first, up to DAILY_PICKS, each with Save in
    the app. notes: the scout's short note for the end of the message."""
    rules = preference_rules()
    today = date.today().isoformat()
    found = [o for o in _load(SEEN_FILE) if o.get("found") == today
             and (not since or str(o.get("found_at") or "") >= since)]
    picks = sorted(found, key=lambda o: -preference_rank(o, rules))[:DAILY_PICKS]
    if not picks:
        post_inbox("Today's internships", "No new internships fit today. "
                   + (notes.strip() or "Try Search more on the Run tab, or loosen a restriction in Memory > Preferences."))
        return "Posted to the chat: no new internships today."
    count = f"{len(picks)} internship{'s' if len(picks) != 1 else ''}"
    short = "" if len(picks) >= DAILY_PICKS else f" (only {len(picks)} fit today)"
    text = (f"{count} picked for you today{short}, best fit first. Save keeps one in Saved.")
    if notes.strip():
        text += "\n\n" + notes.strip()
    items = [{"title": o.get("title") or o.get("company") or "Internship", "url": o.get("url", ""),
              "source": o.get("company", ""), "topic": o.get("career_field") or o.get("field", ""),
              "niche": o.get("season", ""), "detail": _pick_detail(o)} for o in picks]
    post_inbox(f"Today's {count}", text, items=items)
    return f"Posted today's {count} to the chat."


def run(focus: str = "") -> str:
    """Scheduled mode: research, write the digest, return the summary.
    focus: "morning", "evening", or "" for a general run."""
    instructions = RUN_FOCUS.get(focus, "")
    task = "Do this internship run." + (f"\n\n{instructions}" if instructions else "")
    history = [{"role": "user", "content": task}]
    started = datetime.now(TIMEZONE).isoformat(timespec="seconds")
    summary = agent_turn(history, build_digest_prompt(), timeout_min=RUN_TIMEOUT_MIN)
    if focus == "daily":
        posted = post_daily_picks(started, summary)
        summary = f"{posted}\n\n{summary}".strip()
    path = os.path.join(DIGEST_DIR, f"{date.today().isoformat()}.md")
    os.makedirs(DIGEST_DIR, exist_ok=True)
    label = f" ({focus})" if focus else ""
    with open(path, "a", encoding="utf-8") as f:
        f.write(f"### Scout's notes{label} - {datetime.now(TIMEZONE):%I:%M %p}\n{summary}\n\n")
    return summary


def chat() -> None:
    """Chat mode in the terminal."""
    print("Intern Scout - ask me anything, or give feedback like")
    print("  'not interested in big banks' or 'I applied to the Ramp one'.")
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
