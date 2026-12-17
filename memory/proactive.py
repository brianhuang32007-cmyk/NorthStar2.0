"""Proactive morning cards: loose ends found overnight, each with the next step already prepared.

After the overnight read + note pass, the "knowledge" AI route looks for things that would otherwise slip:
a reply the user owes, a trial about to renew, a deadline with no plan, a booking not made, receipts to
gather. Each becomes a pending proposal (id "morning-<date>-<n>", agent "memory", type "task") with:
    payload.prepared   a draft or short plan the user can read and edit
    payload.sidekick   an instruction Sidekick can carry out, if the step is doable on the computer
Nothing is sent or done overnight. Approving a card that has payload.sidekick starts that Sidekick task
(actions :7703); otherwise approving just records the decision like any memory card.
"""
from __future__ import annotations

import json
import logging
import threading
from datetime import datetime, timedelta
from typing import Literal

import httpx
from pydantic import BaseModel, Field

import config
import knowledge
import models
import storage

log = logging.getLogger("memory.proactive")

ACTIONS_URL = "http://127.0.0.1:7703"
MAX_CARDS = 5
PREFIX = "morning-"


class Card(BaseModel):
    title: str = Field(description="plain language, at most 60 characters, starts with a verb")
    why: str = Field(description="one sentence citing what was seen (which note, file or message)")
    kind: Literal["reply", "renewal", "deadline", "booking", "errand", "followup", "prep"]
    prepared: str = Field(description="the prepared next step: a ready-to-edit draft, a short checklist, or a researched shortlist")
    sidekick: str | None = Field(default=None, description="a clear instruction Sidekick can carry out on the computer after the user approves, or null")
    urgency: Literal[1, 2, 3] = Field(description="3 = today, 2 = this week, 1 = whenever")
    dueAt: str | None = Field(default=None, description="ISO datetime if there is a real deadline")


class CardsOut(BaseModel):
    cards: list[Card] = []


SYSTEM = (
    "You are the user's overnight assistant. From their knowledge notes and what was gathered recently, find "
    "at most five loose ends that would otherwise slip: replies they owe, follow-ups that went quiet, trials "
    "or subscriptions about to renew, deadlines with no plan, bookings not made, receipts or forms to gather, "
    "meetings that need an agenda. For each, prepare the next step so the user only has to review it: write "
    "the draft in their voice (see writingstyle.md), or the checklist, or the shortlist. Add a Sidekick "
    "instruction only when the step can be done on their computer (fill a form, draft an email in the browser, "
    "find and compare options). Never claim something was sent or done. Skip anything already handled or "
    "already in the list of open cards. Return fewer cards rather than weak ones."
)


def _recent_events(days: int = 4) -> list[models.MemoryEvent]:
    since = (datetime.now().astimezone() - timedelta(days=days)).isoformat(timespec="seconds")
    return storage.events_since(since)


def _open_titles() -> list[str]:
    return [p.title for p in storage.list_proposals(status="pending")]


def generate(now: datetime | None = None, extra: list[str] | None = None) -> list[models.Proposal]:
    """Replace yesterday's undecided morning cards with today's. Raises llm.LLMUnavailable without a model."""
    import llm

    now = now or datetime.now().astimezone()
    core = "\n\n".join(f"=== {kf.file}\n{kf.content}" for kf in knowledge.list_files()
                       if kf.content.strip() and kf.file in config.KNOWLEDGE_FILES)
    import notes

    note_text = "\n\n".join(f"=== {n}\n{knowledge.read(n)[:1200]}" for n in notes.note_names()[:60])
    evs = "\n".join([f"- [{e.ts[:16]}] ({e.source}) {e.text}" for e in _recent_events()[-250:]]
                    + [f"- (read overnight) {t}" for t in (extra or [])[:250]])
    user = (f"Now: {now.isoformat(timespec='minutes')}\n\nCORE FILES\n{core or '(empty)'}\n\nNOTES\n"
            f"{note_text or '(none)'}\n\nRECENT\n{evs or '(nothing new)'}\n\nOPEN CARDS (do not repeat)\n"
            + ("\n".join(f"- {t}" for t in _open_titles()) or "(none)"))
    out = llm.complete("smart", SYSTEM, user, schema=CardsOut, feature="knowledge")
    assert isinstance(out, CardsOut)

    # Yesterday's undecided morning cards expire (they were never acted on; no preference is recorded).
    for p in storage.list_proposals(status="pending"):
        if p.id.startswith(PREFIX):
            storage.set_proposal_status(p.id, "rejected")
    stamp = now.strftime("%Y%m%d")
    made = []
    for i, c in enumerate(out.cards[:MAX_CARDS], 1):
        p = models.Proposal(
            id=f"{PREFIX}{stamp}-{i}", agent="memory", createdAt=now.isoformat(timespec="seconds"),
            type="task", title=c.title[:60], why=c.why, urgency=c.urgency, dueAt=c.dueAt,
            payload={"kind": c.kind, "prepared": c.prepared, "sidekick": c.sidekick, "source": "overnight"},
        )
        storage.add_proposal(p)
        made.append(p)
    log.info("proactive: %d morning cards", len(made))
    return made


def _drain_sidekick(instruction: str) -> None:
    """Start a Sidekick run and keep its event stream open until it ends (the run stops if nobody listens)."""
    try:
        with httpx.Client(timeout=httpx.Timeout(10, read=900)) as c:
            with c.stream("POST", f"{ACTIONS_URL}/sidekick", json={"instruction": instruction}) as r:
                for _ in r.iter_lines():
                    pass
    except Exception as exc:
        log.warning("proactive: could not start Sidekick: %s", exc)


def on_approved(p: models.Proposal) -> bool:
    """Called after a morning card is approved. Starts its Sidekick task when it has one."""
    if not p.id.startswith(PREFIX) or config.MOCK:
        return False
    payload = p.payload if isinstance(p.payload, dict) else {}
    instruction = payload.get("sidekick")
    if not instruction:
        return False
    prepared = payload.get("prepared")
    full = f"{instruction}\n\nPrepared overnight (use it, the user approved it):\n{prepared}" if prepared else instruction
    threading.Thread(target=_drain_sidekick, args=(full,), daemon=True, name="morning-sidekick").start()
    return True


def list_cards() -> list[dict]:
    return [json.loads(p.model_dump_json(exclude_none=True)) for p in storage.list_proposals(status="pending")
            if p.id.startswith(PREFIX)]
