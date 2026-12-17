"""Connected knowledge notes + the constellation graph.

Besides the 7 standard files, the Knowledge folder holds one note per person, project, plan, place,
organisation or preference topic, named by kind:  person-<slug>.md, project-<slug>.md, plan-<slug>.md,
place-<slug>.md, org-<slug>.md, pref-<slug>.md. Notes link to each other with [[note-name]] wiki links, so any
Markdown editor (and the graph below) sees the connections. They are plain files the user can edit.

consolidate() turns new summaries (local files, screenshots, mail, chats) into note updates with the
"knowledge" AI route. graph() returns nodes and edges for a constellation view.
"""
from __future__ import annotations

import logging
import re
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

import config
import knowledge
import models
import storage

log = logging.getLogger("memory.notes")

KINDS = ("person", "project", "plan", "place", "org", "pref")
_NOTE_RE = re.compile(r"^(person|project|plan|place|org|pref)-[a-z0-9][a-z0-9\-]{0,60}\.md$")
_LINK_RE = re.compile(r"\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]")
MAX_NOTES_PER_PASS = 25
MAX_NOTE_CHARS = 4000


def slug(text: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return s[:60] or "note"


def is_note(name: str) -> bool:
    return bool(_NOTE_RE.match(name))


def kind_of(name: str) -> str:
    if is_note(name):
        return name.split("-", 1)[0]
    return "core" if name in config.KNOWLEDGE_FILES else "other"


def note_names() -> list[str]:
    return [n for n in knowledge.names() if is_note(n)]


def title_of(name: str, content: str) -> str:
    m = re.search(r"^#\s+(.+)$", content, re.M)
    if m:
        return m.group(1).strip()
    stem = name[:-3]
    return stem.split("-", 1)[1].replace("-", " ").title() if is_note(name) else stem


# ----------------------------------------------------------------------------- consolidation
class NoteUpdate(BaseModel):
    kind: Literal["person", "project", "plan", "place", "org", "pref"]
    name: str = Field(description="short human name, e.g. 'Jordan Lee' or 'Robotics club nav stack'")
    content: str = Field(description="the FULL new Markdown note: '# Title', a one-line summary, then bullets. "
                                     "Link related notes as [[kind-slug]]. Keep it under 40 lines.")


class ConsolidateOut(BaseModel):
    notes: list[NoteUpdate] = []


CONSOLIDATE_SYSTEM = (
    "You maintain a personal knowledge base of small connected Markdown notes about one user: the people "
    "they deal with, their projects, plans, places, organisations and preferences. You get the current note "
    "index, the full text of notes that may need changes, and new summaries gathered since the last pass. "
    "Return only notes that should be created or changed, each as a full replacement. Merge facts into the "
    "existing note instead of duplicating it; keep facts the new material does not contradict; prefer the "
    "newest information when it does. Link notes with [[kind-slug]] where kind is person/project/plan/place/"
    "org/pref and slug is the lowercase name with dashes. Only record what the material supports; never "
    "invent details. Never record passwords, card or ID numbers, keys or health details beyond what the user "
    "needs for planning. Skip trivia."
)


def _index() -> str:
    lines = []
    for n in note_names():
        c = knowledge.read(n)
        first = next((l.strip() for l in c.splitlines() if l.strip() and not l.startswith("#")), "")
        lines.append(f"- {n}: {title_of(n, c)} | {first[:120]}")
    return "\n".join(lines) or "(no notes yet)"


def _related(events: list[models.MemoryEvent]) -> list[str]:
    """Existing notes the new events probably touch (by tagged people/projects or title mentions)."""
    names = note_names()
    blob = " ".join(e.text for e in events).lower()
    tagged = {slug(t.split(":", 1)[1]) for e in events for t in (e.tags or []) if t.startswith(("person:", "project:"))}
    hits = []
    for n in names:
        stem = n[:-3].split("-", 1)[1]
        title = title_of(n, knowledge.read(n)).lower()
        if stem in tagged or (len(title) > 3 and title in blob):
            hits.append(n)
    return hits[:20]


def consolidate(events: list[models.MemoryEvent] | None = None) -> dict:
    """Fold new summaries into notes. Raises llm.LLMUnavailable when no model is set up."""
    import llm

    if events is None:
        since = storage.get_meta("notes_last_rowid")
        events = storage.events_after_rowid(int(since or 0))
    watermark = storage.max_event_rowid()
    events = [e for e in events if e.kind != "preference" or "insight" not in (e.tags or [])]
    if not events:
        storage.set_meta("notes_last_rowid", str(watermark))
        return {"written": [], "events": 0}
    related = _related(events)
    current = "\n\n".join(f"=== {n}\n{knowledge.read(n)}" for n in related) or "(none)"
    evs = "\n".join(f"- [{e.ts[:10]}] ({e.source}) {e.text}" for e in events[-300:])
    user = (f"NOTE INDEX\n{_index()}\n\nNOTES THAT MAY CHANGE\n{current}\n\nNEW MATERIAL\n{evs}\n\n"
            f"Today is {datetime.now().date().isoformat()}. Return at most {MAX_NOTES_PER_PASS} notes.")
    out = llm.complete("smart", CONSOLIDATE_SYSTEM, user, schema=ConsolidateOut, feature="knowledge")
    assert isinstance(out, ConsolidateOut)
    written = []
    for nu in out.notes[:MAX_NOTES_PER_PASS]:
        name = f"{nu.kind}-{slug(nu.name)}.md"
        if not is_note(name):
            continue
        content = nu.content.strip()[:MAX_NOTE_CHARS] + "\n"
        knowledge.write(name, content)
        written.append(name)
    storage.set_meta("notes_last_rowid", str(watermark))
    log.info("notes: %d written from %d events", len(written), len(events))
    return {"written": written, "events": len(events)}


# ----------------------------------------------------------------------------- graph
def graph() -> dict:
    """Nodes = knowledge files; edges = [[links]] plus plain mentions of another note's title."""
    names = knowledge.names()
    contents = {n: knowledge.read(n) for n in names}
    contents = {n: c for n, c in contents.items() if c.strip()}
    titles = {n: title_of(n, c) for n, c in contents.items()}
    by_stem = {n[:-3].lower(): n for n in contents}
    edges: dict[tuple[str, str], str] = {}
    for n, c in contents.items():
        for target in _LINK_RE.findall(c):
            t = target.strip().lower().removesuffix(".md")
            dest = by_stem.get(t) or by_stem.get(slug(t))
            if dest is None:
                dest = next((m for m, ti in titles.items() if ti.lower() == t), None)
            if dest and dest != n:
                edges[tuple(sorted((n, dest)))] = "link"
        low = c.lower()
        for m, ti in titles.items():
            if m == n or not is_note(m) or len(ti) < 4:
                continue
            key = tuple(sorted((n, m)))
            if key not in edges and re.search(rf"\b{re.escape(ti.lower())}\b", low):
                edges[key] = "mention"
    degree: dict[str, int] = {n: 0 for n in contents}
    for a, b in edges:
        degree[a] += 1
        degree[b] += 1
    nodes = [{"id": n, "title": titles[n], "kind": kind_of(n), "size": len(contents[n]),
              "degree": degree[n], "updatedAt": knowledge.updated_at(n)} for n in contents]
    return {"nodes": nodes, "edges": [{"source": a, "target": b, "type": t} for (a, b), t in edges.items()]}
