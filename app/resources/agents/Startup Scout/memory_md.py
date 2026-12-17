"""
memory_md.py - Startup Scout's long-term memory as hand-editable Markdown files.

memory.json stays the source the agent reads. This module mirrors it into memory/
(one file per kind) and folds hand edits of those files back into memory.json:

    memory/focus.md  facts.md  likes.md  dislikes.md  requests.md

File format (one bullet per memory, date at the end):

    # Likes

    <a line or two of description>

    - Some remembered thing  *(2026-10-12)*

Editing rules the importer follows:
  - Bullets may start with "-", "*" or "+". Indented lines right under a bullet
    continue it. Everything else (headings, prose, blank lines) is ignored and is
    not kept when the file is rewritten.
  - No date on a bullet: an existing memory keeps its date, a new one gets today.
  - Delete a bullet = forget it. Move a bullet to another file = change its kind.
  - Duplicates are merged case-insensitively (first one wins).
  - Only the five files above are read; other files in memory/ are left alone.

sync() direction rule:
  1. memory/ missing, or none of the five files exist     -> export.
  2. memory.json exists but is not valid JSON             -> change nothing, raise.
  3. memory.json missing, or any of the five files has a
     newer mtime than memory.json                         -> import, then export.
  4. otherwise                                            -> export.
  Export only rewrites files whose content differs, then makes sure memory.json's
  mtime is not older than the newest .md, so a second sync with no edits does nothing.

Data-loss guard (applied per file on import):
  A memory is only forgotten when the file for its kind is present and intact.
  "Intact" = readable UTF-8 containing at least one bullet or one "#" heading line.
  A file that is missing, blank, unreadable, or has neither is treated as damaged:
  every memory of that kind is kept (unless its bullet now lives in another file,
  which is a move) and the file is rewritten from memory.json. So to empty a kind
  on purpose, delete its bullets but leave the heading. Deleting a file, or the whole
  folder, never forgets anything.

All writes are atomic (temp file + os.replace).
"""

import json
import os
import re
import tempfile
from datetime import date

HERE = os.path.dirname(os.path.abspath(__file__))
MEMORY_FILE = os.path.join(HERE, "memory.json")
MEMORY_DIR = os.path.join(HERE, "memory")

# kind -> (file name, heading, description)
KIND_FILES = {
    "focus": ("focus.md", "Current focus",
              "What you're following closely right now (themes, sectors, events). The "
              "scout weights these heavily, and they fade about 45 days after the date shown."),
    "fact": ("facts.md", "Facts",
             "Facts about you that shape the briefing (background, positions you've "
             "mentioned, time horizon)."),
    "like": ("likes.md", "Likes",
             "Coverage you want more of."),
    "dislike": ("dislikes.md", "Dislikes",
                "Coverage you want less of."),
    "request": ("requests.md", "Standing requests",
                "Standing instructions for what the briefing includes and how it's written."),
}
KINDS = list(KIND_FILES)
HOW_TO = ("One bullet per memory; the date at the end is when it was noted (optional).\n"
          "Add, edit or delete bullets freely. Move a bullet to another file to change "
          "its kind.\nKeep this heading. Other text outside the bullets is not saved.")

_BULLET = re.compile(r"^\s*[-*+]\s+(.*\S)\s*$")
_DATE_TAIL = re.compile(r"\s*[*_]?\((\d{4}-\d{2}-\d{2})\)[*_]?$")


class MemorySyncError(Exception):
    pass


# ---------------------------------------------------------------------------
# small helpers
# ---------------------------------------------------------------------------

def _clean(text) -> str:
    """One line, single spaces."""
    return " ".join(str(text).split())

def _key(text) -> str:
    return _clean(text).lower()

def _valid_date(value) -> bool:
    try:
        date.fromisoformat(value)
        return True
    except (TypeError, ValueError):
        return False

def _is_memory(record) -> bool:
    return (isinstance(record, dict) and record.get("kind") in KIND_FILES
            and isinstance(record.get("text"), str) and bool(_clean(record["text"])))

def _atomic_write(path: str, content: str) -> None:
    folder = os.path.dirname(path)
    try:
        mode = os.stat(path).st_mode & 0o777
    except OSError:
        mode = 0o644
    fd, tmp = tempfile.mkstemp(dir=folder, prefix=".tmp-", suffix=".part")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(content)
            f.flush()
            os.fsync(f.fileno())
        os.chmod(tmp, mode)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise

def _mtime_ns(path: str):
    try:
        return os.stat(path).st_mtime_ns
    except OSError:
        return None

def _md_path(memory_dir: str, kind: str) -> str:
    return os.path.join(memory_dir, KIND_FILES[kind][0])

def _read_json(memory_file: str):
    """Returns (records, state); state is "ok", "missing" or "corrupt"."""
    try:
        with open(memory_file, encoding="utf-8") as f:
            data = json.load(f)
    except FileNotFoundError:
        return [], "missing"
    except (OSError, ValueError):
        return [], "corrupt"
    if not isinstance(data, list):
        return [], "corrupt"
    return data, "ok"

def _write_json(memory_file: str, records: list) -> None:
    _atomic_write(memory_file, json.dumps(records, indent=2))


# ---------------------------------------------------------------------------
# export: memory.json -> memory/*.md
# ---------------------------------------------------------------------------

def render(kind: str, records: list) -> str:
    """Markdown for one kind."""
    _, heading, description = KIND_FILES[kind]
    lines = ["# " + heading, "", description, HOW_TO, ""]
    for r in records:
        if not _is_memory(r) or r["kind"] != kind:
            continue
        line = "- " + _clean(r["text"])
        if _valid_date(r.get("date")):
            line += "  *(" + r["date"] + ")*"
        lines.append(line)
    return "\n".join(lines).rstrip("\n") + "\n"

def export(records: list, memory_file: str = None, memory_dir: str = None) -> list:
    """Write all five files (only those whose content differs). Returns names written."""
    memory_file = memory_file or MEMORY_FILE
    memory_dir = memory_dir or MEMORY_DIR
    os.makedirs(memory_dir, exist_ok=True)
    written = []
    for kind in KINDS:
        path = _md_path(memory_dir, kind)
        content = render(kind, records)
        try:
            with open(path, encoding="utf-8") as f:
                if f.read() == content:
                    continue
        except (OSError, UnicodeDecodeError):
            pass
        _atomic_write(path, content)
        written.append(KIND_FILES[kind][0])
    _settle_mtime(memory_file, memory_dir)
    return written

def _settle_mtime(memory_file: str, memory_dir: str) -> None:
    """Make memory.json at least as new as the newest .md so the next sync exports."""
    json_ns = _mtime_ns(memory_file)
    if json_ns is None:
        return
    md_ns = [n for n in (_mtime_ns(_md_path(memory_dir, k)) for k in KINDS) if n]
    if md_ns and max(md_ns) > json_ns:
        os.utime(memory_file, ns=(max(md_ns), max(md_ns)))


# ---------------------------------------------------------------------------
# import: memory/*.md -> records
# ---------------------------------------------------------------------------

def parse(markdown: str) -> list:
    """Bullets of one file as [(text, date or None)]."""
    bullets, in_bullet = [], False
    for raw in markdown.splitlines():
        m = _BULLET.match(raw)
        if m:
            bullets.append(m.group(1))
            in_bullet = True
        elif in_bullet and raw.strip() and raw[:1] in (" ", "\t"):
            bullets[-1] += " " + raw.strip()        # indented continuation line
        else:
            in_bullet = False
    out = []
    for body in bullets:
        body, when = _clean(body), None
        m = _DATE_TAIL.search(body)
        if m and _valid_date(m.group(1)):
            when, body = m.group(1), body[:m.start()].rstrip()
        if any(ch.isalnum() for ch in body):        # skips "* * *" rules, empty bullets
            out.append((body, when))
    return out

def read_dir(memory_dir: str = None):
    """Returns (items, damaged): items = ordered [(kind, text, date)], deduped
    case-insensitively; damaged = kinds whose file is missing/blank/unreadable."""
    memory_dir = memory_dir or MEMORY_DIR
    items, seen, damaged = [], set(), []
    for kind in KINDS:
        try:
            with open(_md_path(memory_dir, kind), encoding="utf-8") as f:
                markdown = f.read()
        except (OSError, UnicodeDecodeError):
            damaged.append(kind)
            continue
        bullets = parse(markdown)
        has_heading = any(line.lstrip().startswith("#") for line in markdown.splitlines())
        if not bullets and not has_heading:
            damaged.append(kind)
            continue
        for text, when in bullets:
            if _key(text) not in seen:
                seen.add(_key(text))
                items.append((kind, text, when))
    return items, damaged

def merge(existing: list, items: list, damaged: list):
    """Apply parsed md items onto the existing records. Returns (records, stats).
    Existing order, dates and any extra fields are preserved for surviving items."""
    stats = {"added": 0, "removed": 0, "moved": 0, "updated": 0, "kept": 0}
    wanted = {_key(text): (kind, text, when) for kind, text, when in items}
    used, out = set(), []
    for r in existing:
        if not _is_memory(r):
            out.append(r)                           # unknown shape/kind: never touch
            continue
        k = _key(r["text"])
        if k in used:
            stats["removed"] += 1                   # duplicate already in memory.json
        elif k in wanted:
            used.add(k)
            kind, text, when = wanted[k]
            new = dict(r)
            new["kind"] = kind
            if text != _clean(r["text"]):           # only capitalisation changed
                new["text"] = text
            if when:
                new["date"] = when
            if new != r:
                stats["moved" if kind != r["kind"] else "updated"] += 1
            out.append(new)
        elif r["kind"] in damaged:
            stats["kept"] += 1
            out.append(r)
        else:
            stats["removed"] += 1
    today = date.today().isoformat()
    for kind, text, when in items:
        if _key(text) not in used:
            used.add(_key(text))
            out.append({"kind": kind, "text": text, "date": when or today})
            stats["added"] += 1
    return out, stats


# ---------------------------------------------------------------------------
# sync
# ---------------------------------------------------------------------------

def _count(records: list) -> int:
    return sum(1 for r in records if _is_memory(r))

def _plural(n: int) -> str:
    return f"{n} item" + ("" if n == 1 else "s")

def sync(memory_file: str = None, memory_dir: str = None) -> dict:
    """Bring memory.json and memory/*.md into agreement (rule in the module docstring).
    Returns {"direction", "count", "added", "removed", "moved", "updated", "kept",
    "written", "message"}."""
    memory_file = memory_file or MEMORY_FILE
    memory_dir = memory_dir or MEMORY_DIR
    records, state = _read_json(memory_file)
    if state == "corrupt":
        raise MemorySyncError(
            "memory.json is not valid JSON, so nothing was changed. Fix it, or delete it "
            "to rebuild it from the files in memory/.")
    result = {"direction": "export", "added": 0, "removed": 0, "moved": 0,
              "updated": 0, "kept": 0}
    md_ns = [n for n in (_mtime_ns(_md_path(memory_dir, k)) for k in KINDS) if n]
    json_ns = _mtime_ns(memory_file)
    damaged = []
    if md_ns and (json_ns is None or max(md_ns) > json_ns):
        result["direction"] = "import"
        items, damaged = read_dir(memory_dir)
        merged, stats = merge(records, items, damaged)
        result.update(stats)
        if merged != records or (state == "missing" and merged):
            _write_json(memory_file, merged)
        records = merged
    result["written"] = export(records, memory_file, memory_dir)
    result["count"] = _count(records)

    changes = [f"{result[name]} {name}" for name in ("added", "removed", "moved", "updated")
               if result[name]]
    if changes:
        message = "Imported your edits: " + ", ".join(changes) + "."
    else:
        message = f"Memory is in sync ({_plural(result['count'])})."
    if result["kept"]:
        names = ", ".join(KIND_FILES[k][0] for k in damaged)
        message += (f" Kept {_plural(result['kept'])} because a file was missing or "
                    f"empty ({names}). To clear a file on purpose, leave its heading.")
    result["message"] = message
    return result


if __name__ == "__main__":
    print(sync()["message"])
