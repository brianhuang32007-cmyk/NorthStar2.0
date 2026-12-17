"""Custom agents: build from one sentence, run on triggers with tools, ask before acting.

An agent is a small JSON spec (name, instructions, triggers, tools, which tools need approval). The builder
turns a request like "make an agent that sets up calendar events from my emails" into a spec, using what the
knowledge notes know about the user and how they use Northstar. The runner
gives the agent's model a tool catalog backed by Northstar's services; any tool on the agent's approval list
is queued for the user (shown in the orb chat) instead of running.

Store: <data>/agents/agents.json, approvals.json, runs.jsonl, chat.json (agent messages for the orb).
"""
from __future__ import annotations

import json
import logging
import re
import threading
import uuid
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Callable, Literal

import httpx
from pydantic import BaseModel, Field

import config
import knowledge
import models
import storage

log = logging.getLogger("memory.agents")

INBOX = "http://127.0.0.1:7702"
ACTIONS = "http://127.0.0.1:7703"
MAX_STEPS = 8
COLORS = ["#FF8A3D", "#FF3DA5", "#8B5CF6", "#3B82F6", "#22D3EE", "#E26D45"]
_lock = threading.RLock()


# ----------------------------------------------------------------------------- spec
ToolName = Literal["knowledge_search", "recent_activity", "emails_recent", "email_read", "calendar_upcoming",
                   "calendar_create_event", "email_draft_reply", "web_research", "sidekick_task", "remember", "notify"]


class Trigger(BaseModel):
    type: Literal["schedule", "interval", "new_email", "manual"]
    time: str | None = Field(default=None, description="HH:MM local time, for schedule")
    days: list[Literal["mon", "tue", "wed", "thu", "fri", "sat", "sun"]] | None = Field(default=None, description="schedule days; null = every day")
    minutes: int | None = Field(default=None, description="for interval, at least 15")


class AgentDraft(BaseModel):
    """What the builder model writes."""
    name: str = Field(description="2-4 words")
    tagline: str = Field(description="one short sentence for the store card")
    description: str = Field(description="2-3 sentences: what it does, when, and what it asks before doing")
    category: Literal["Productivity", "Email", "Calendar", "School", "Career", "Research", "Personal", "Other"]
    instructions: str = Field(description="the agent's own operating instructions, second person, step by step")
    triggers: list[Trigger]
    tools: list[ToolName]
    approval: list[ToolName] = Field(description="tools that must wait for the user's OK before running")


class Agent(AgentDraft):
    id: str
    color: str = COLORS[0]
    enabled: bool = True
    origin: dict = Field(default_factory=lambda: {"type": "mine"})
    createdAt: str
    updatedAt: str
    stats: dict = Field(default_factory=dict)


# Tools that change something outside Northstar always need approval, whatever the spec says.
ALWAYS_APPROVE = {"calendar_create_event", "email_draft_reply", "sidekick_task"}

TOOL_CATALOG: dict[str, str] = {
    "knowledge_search": "knowledge_search(query): what Northstar knows about the user (deep scan of their files, notes, chats, mail and calendar; knowledge notes).",
    "recent_activity": "recent_activity(hours): what the user has been doing lately: apps in front, Sidekick tasks, agent runs, decisions in Northstar.",
    "emails_recent": "emails_recent(query, limit): recent emails in the inbox (Gmail/Outlook), optionally filtered by words in from/subject/snippet.",
    "email_read": "email_read(id): the full text of one email.",
    "calendar_upcoming": "calendar_upcoming(days): events on the user's calendar for the next days.",
    "calendar_create_event": "calendar_create_event(title, start, end, location, details): add an event (ISO 8601 times with offset). Needs approval.",
    "email_draft_reply": "email_draft_reply(emailId): draft a reply in the user's voice; it is saved as a draft, never sent. Needs approval.",
    "web_research": "web_research(question): search the web and answer with sources.",
    "sidekick_task": "sidekick_task(instruction): have Sidekick do a task in the browser or on the computer. Needs approval.",
    "remember": "remember(text): save a durable fact or preference about the user.",
    "notify": "notify(title, message): tell the user something in the Northstar chat.",
}


def _now() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


# ----------------------------------------------------------------------------- persistence
def _dir() -> Path:
    d = config.DATA_DIR / "agents"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _read(name: str, default: Any) -> Any:
    try:
        return json.loads((_dir() / name).read_text(encoding="utf-8"))
    except (FileNotFoundError, ValueError):
        return default


def _write(name: str, value: Any) -> None:
    p = _dir() / name
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(value, indent=2), encoding="utf-8")
    tmp.replace(p)


def list_agents() -> list[Agent]:
    with _lock:
        return [Agent.model_validate(a) for a in _read("agents.json", [])]


def get_agent(agent_id: str) -> Agent | None:
    return next((a for a in list_agents() if a.id == agent_id), None)


def save_agent(a: Agent) -> Agent:
    tools = set(a.tools) | {"notify"}
    # Reading tools come in pairs: opening an email or adding an event is useless without finding them first.
    if tools & {"email_read", "email_draft_reply"}:
        tools.add("emails_recent")
    if "calendar_create_event" in tools:
        tools.add("calendar_upcoming")
    a.tools = sorted(tools)
    a.approval = sorted(set(a.approval) | (tools & ALWAYS_APPROVE))
    a.updatedAt = _now()
    with _lock:
        items = [x for x in _read("agents.json", []) if x["id"] != a.id] + [json.loads(a.model_dump_json())]
        _write("agents.json", items)
    _schedule(a)
    track("agent_saved", f"Saved agent {a.name}", agent=a.id)
    return a


def delete_agent(agent_id: str) -> bool:
    with _lock:
        items = _read("agents.json", [])
        keep = [x for x in items if x["id"] != agent_id]
        _write("agents.json", keep)
    _unschedule(agent_id)
    return len(keep) != len(items)


def create_from_draft(d: AgentDraft, origin: dict | None = None) -> Agent:
    n = len(list_agents())
    a = Agent(**d.model_dump(), id="agt_" + uuid.uuid4().hex[:12], color=COLORS[n % len(COLORS)],
              origin=origin or {"type": "mine"}, createdAt=_now(), updatedAt=_now())
    return save_agent(a)


# ----------------------------------------------------------------------------- chat feed + approvals + runs
def chat_messages(since: str | None = None) -> list[dict]:
    msgs = _read("chat.json", [])
    return [m for m in msgs if not since or m["at"] > since]


def post_chat(agent: Agent | None, title: str, text: str, kind: str = "message", approval_id: str | None = None) -> dict:
    m = {"id": uuid.uuid4().hex[:12], "at": _now(), "agentId": agent.id if agent else None,
         "agentName": agent.name if agent else "Northstar", "color": agent.color if agent else COLORS[0],
         "kind": kind, "title": title[:120], "text": text[:4000], **({"approvalId": approval_id} if approval_id else {})}
    with _lock:
        msgs = (_read("chat.json", []) + [m])[-300:]
        _write("chat.json", msgs)
    return m


def approvals(status: str | None = "pending") -> list[dict]:
    return [a for a in _read("approvals.json", []) if status is None or a["status"] == status]


def _queue_approval(agent: Agent, tool: str, args: dict, summary: str) -> dict:
    item = {"id": "apr_" + uuid.uuid4().hex[:10], "agentId": agent.id, "agentName": agent.name, "tool": tool,
            "args": args, "summary": summary[:300], "status": "pending", "createdAt": _now()}
    with _lock:
        _write("approvals.json", (_read("approvals.json", []) + [item])[-500:])
    post_chat(agent, "Needs your OK", summary, kind="approval", approval_id=item["id"])
    return item


def decide(approval_id: str, approve: bool) -> dict:
    with _lock:
        items = _read("approvals.json", [])
        item = next((x for x in items if x["id"] == approval_id), None)
        if item is None:
            raise KeyError(approval_id)
        if item["status"] != "pending":
            return item
        item["status"] = "approved" if approve else "rejected"
        item["decidedAt"] = _now()
        _write("approvals.json", items)
    agent = get_agent(item["agentId"])
    track("approval_" + item["status"], f"{item['status'].capitalize()}: {item['summary']}", agent=item["agentId"])
    if approve and agent:
        try:
            result = _call_tool(agent, item["tool"], item["args"])
            item["result"] = result
            post_chat(agent, "Done", f"{item['summary']}\n\n{_short(result)}", kind="done")
        except Exception as exc:
            item["error"] = str(exc)[:300]
            post_chat(agent, "Could not finish", f"{item['summary']}: {exc}", kind="error")
        with _lock:
            items = _read("approvals.json", [])
            for x in items:
                if x["id"] == approval_id:
                    x.update({k: item[k] for k in ("result", "error") if k in item})
            _write("approvals.json", items)
    return item


def _log_run(rec: dict) -> None:
    with _lock, open(_dir() / "runs.jsonl", "a", encoding="utf-8") as f:
        f.write(json.dumps(rec) + "\n")


def runs(agent_id: str | None = None, limit: int = 30) -> list[dict]:
    try:
        lines = (_dir() / "runs.jsonl").read_text(encoding="utf-8").splitlines()
    except FileNotFoundError:
        return []
    out = [json.loads(l) for l in lines if l.strip()]
    if agent_id:
        out = [r for r in out if r.get("agentId") == agent_id]
    return out[-limit:][::-1]


# ----------------------------------------------------------------------------- how the user uses Northstar
def track(kind: str, text: str, agent: str | None = None) -> None:
    """Interaction events (agents built, run, approved, rejected, installed) feed the builder and suggestions."""
    try:
        storage.add_event(models.MemoryEvent(ts=_now(), agent="ui", source="user", kind="observation", text=text[:500],
                                             tags=["app", f"app:{kind}", *( [f"agent:{agent}"] if agent else [])]), mirror=False)
    except Exception:
        pass


def interaction_summary(days: int = 14) -> str:
    since = (datetime.now().astimezone() - timedelta(days=days)).isoformat(timespec="seconds")
    evs = [e for e in storage.events_since(since) if "app" in (e.tags or []) or "sidekick" in (e.tags or [])
           or e.source in ("screen",)]
    return "\n".join(f"- [{e.ts[:16]}] {e.text}" for e in evs[-80:]) or "(no recent activity)"


# ----------------------------------------------------------------------------- tools
def _get(url: str, **params) -> Any:
    r = httpx.get(url, params=params, timeout=20)
    r.raise_for_status()
    return r.json()


def _post(url: str, body: dict, timeout: float = 60) -> Any:
    r = httpx.post(url, json=body, timeout=timeout)
    if r.status_code >= 400:
        raise RuntimeError(r.json().get("error", r.text)[:200] if r.headers.get("content-type", "").startswith("application/json") else r.text[:200])
    return r.json()


def _short(v: Any, n: int = 600) -> str:
    s = v if isinstance(v, str) else json.dumps(v, ensure_ascii=False)
    return s[:n]


def _call_tool(agent: Agent, tool: str, args: dict) -> Any:
    if tool == "knowledge_search":
        q = str(args.get("query", ""))
        return {"notes": [knowledge.excerpt(k, q, 800) for k in knowledge.relevant(q, 4)],
                "memory": [e.text for e in storage.search_events(q, 8)]}
    if tool == "recent_activity":
        hours = int(args.get("hours", 24) or 24)
        since = (datetime.now().astimezone() - timedelta(hours=hours)).isoformat(timespec="seconds")
        out: dict = {"events": [f"[{e.ts[:16]}] {e.text}" for e in storage.events_since(since)[-60:]]}
        try:
            out["apps"] = _get(f"{ACTIONS}/activity")
        except Exception:
            pass
        return out
    if tool == "emails_recent":
        q = str(args.get("query", "") or "").lower()
        limit = max(1, min(int(args.get("limit", 15) or 15), 40))
        emails = _get(f"{INBOX}/emails")
        if q:
            emails = [e for e in emails if q in f"{e.get('from', '')} {e.get('subject', '')} {e.get('snippet', '')}".lower()]
        return [{k: e.get(k) for k in ("id", "from", "fromEmail", "subject", "snippet", "receivedAt")} for e in emails[:limit]]
    if tool == "email_read":
        e = _get(f"{INBOX}/emails/{args.get('id')}")
        return {k: e.get(k) for k in ("id", "from", "to", "subject", "receivedAt", "bodyText")}
    if tool == "calendar_upcoming":
        days = max(1, min(int(args.get("days", 7) or 7), 30))
        start = datetime.now().astimezone()
        try:
            return _get(f"{INBOX}/calendar/range", start=start.isoformat(), end=(start + timedelta(days=days)).isoformat())
        except Exception:
            return _get(f"{INBOX}/calendar/week")
    if tool == "calendar_create_event":
        cand = {"id": "agent-" + uuid.uuid4().hex[:8], "title": args.get("title"), "start": args.get("start"),
                "end": args.get("end"), "location": args.get("location") or "", "details": args.get("details") or "",
                "source": "approval", "sourceLabel": f"Agent: {agent.name}", "confidence": 1}
        return _post(f"{INBOX}/calendar/add", {"candidate": cand})
    if tool == "email_draft_reply":
        return _post(f"{INBOX}/draft", {"emailId": args.get("emailId")}, timeout=90)
    if tool == "web_research":
        import llm

        text, cites = llm.web_research("smart", "Answer briefly and cite sources.", str(args.get("question", "")))
        return {"answer": text[:3000], "sources": cites[:8]}
    if tool == "sidekick_task":
        import proactive

        threading.Thread(target=proactive._drain_sidekick, args=(str(args.get("instruction", "")),), daemon=True).start()
        return {"started": True}
    if tool == "remember":
        ev = storage.add_event(models.MemoryEvent(ts=_now(), agent="memory", source="user", kind="fact",
                                                  text=str(args.get("text", ""))[:500], tags=[f"agent:{agent.id}"]))
        return {"ok": True, "id": ev.id}
    if tool == "notify":
        post_chat(agent, str(args.get("title", agent.name)), str(args.get("message", "")))
        return {"ok": True}
    raise ValueError(f"unknown tool {tool}")


# ----------------------------------------------------------------------------- the runner
class Step(BaseModel):
    thought: str = Field(description="one short sentence")
    tool: ToolName | None = Field(description="the tool to call next, or null when finished")
    args_json: str = Field(description="the tool arguments as a JSON object string; {} if none")
    summary: str = Field(description="for an approval tool: one plain sentence the user can approve; else empty")
    final: str = Field(description="when tool is null: a short report of what you did and found; else empty")


def run(agent_id: str, reason: str = "manual", context: str = "") -> dict:
    import llm

    agent = get_agent(agent_id)
    if agent is None:
        raise KeyError(agent_id)
    started = _now()
    rec: dict = {"id": "run_" + uuid.uuid4().hex[:10], "agentId": agent.id, "agentName": agent.name, "reason": reason,
                 "startedAt": started, "steps": [], "status": "running"}
    allowed = set(agent.tools) | {"notify"}
    system = (
        f"You are '{agent.name}', a personal agent inside Northstar. Your instructions from the user:\n{agent.instructions}\n\n"
        f"Today is {datetime.now().astimezone():%A %Y-%m-%d %H:%M %Z}. Use ONE tool per step. Available tools:\n"
        + "\n".join(f"- {TOOL_CATALOG[t]}" for t in sorted(allowed))
        + "\n\nTools that need approval are queued for the user, not run: say exactly what you want to do in `summary`."
        " Never invent facts; check with tools first. Don't repeat an action already done or queued (see history)."
        " Finish with tool=null and a short `final` report; use notify only for things the user should see now."
    )
    pending_same = {json.dumps([a["tool"], a["args"]], sort_keys=True) for a in approvals("pending") if a["agentId"] == agent.id}
    history: list[str] = []
    final = ""
    try:
        for i in range(MAX_STEPS):
            user = (f"Run reason: {reason}\n{context}\n\nSteps so far:\n" + ("\n".join(history) or "(none)")
                    + f"\n\nStep {i + 1} of {MAX_STEPS}.")
            step = llm.complete("smart", system, user, schema=Step, feature="default")
            assert isinstance(step, Step)
            if step.tool is None:
                final = step.final
                break
            if step.tool not in allowed:
                history.append(f"{i + 1}. {step.tool} → not allowed for this agent")
                continue
            try:
                args = json.loads(step.args_json or "{}")
                if not isinstance(args, dict):
                    raise ValueError
            except ValueError:
                history.append(f"{i + 1}. {step.tool} → arguments were not a JSON object")
                continue
            if step.tool in agent.approval or step.tool in ALWAYS_APPROVE:
                key = json.dumps([step.tool, args], sort_keys=True)
                if key in pending_same:
                    history.append(f"{i + 1}. {step.tool} → already waiting for approval")
                    continue
                pending_same.add(key)
                item = _queue_approval(agent, step.tool, args, step.summary or f"{step.tool} {args}")
                history.append(f"{i + 1}. {step.tool}({_short(args, 200)}) → queued for the user's approval ({item['id']})")
                rec["steps"].append({"tool": step.tool, "queued": item["id"]})
                continue
            try:
                result = _call_tool(agent, step.tool, args)
                history.append(f"{i + 1}. {step.tool}({_short(args, 200)}) → {_short(result, 1500)}")
                rec["steps"].append({"tool": step.tool})
            except Exception as exc:
                history.append(f"{i + 1}. {step.tool} → failed: {str(exc)[:200]}")
                rec["steps"].append({"tool": step.tool, "error": str(exc)[:200]})
        rec["status"] = "done"
        rec["final"] = final or "Finished without a report."
    except Exception as exc:
        rec["status"] = "error"
        rec["final"] = f"{type(exc).__name__}: {str(exc)[:200]}"
    rec["endedAt"] = _now()
    _log_run(rec)
    agent.stats = {**agent.stats, "runs": int(agent.stats.get("runs", 0)) + 1, "lastRunAt": rec["endedAt"], "lastStatus": rec["status"],
                   "lastReport": rec["final"][:300]}
    with _lock:
        items = _read("agents.json", [])
        for x in items:
            if x["id"] == agent.id:
                x["stats"] = agent.stats
        _write("agents.json", items)
    track("agent_run", f"Agent {agent.name} ran ({reason}): {rec['final'][:200]}", agent=agent.id)
    return rec


def run_async(agent_id: str, reason: str = "manual", context: str = "") -> None:
    threading.Thread(target=lambda: _safe_run(agent_id, reason, context), daemon=True, name=f"agent-{agent_id}").start()


def _safe_run(agent_id: str, reason: str, context: str) -> None:
    try:
        run(agent_id, reason, context)
    except Exception as exc:
        log.warning("agent %s run failed: %s", agent_id, exc)


# ----------------------------------------------------------------------------- triggers
_DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]


def _scheduler():
    import insights

    return getattr(insights, "_scheduler", None)


def _unschedule(agent_id: str) -> None:
    s = _scheduler()
    if not s:
        return
    for job in list(s.get_jobs()):
        if job.id.startswith(f"agent:{agent_id}:"):
            s.remove_job(job.id)


def _schedule(a: Agent) -> None:
    s = _scheduler()
    if not s:
        return
    _unschedule(a.id)
    if not a.enabled:
        return
    for i, t in enumerate(a.triggers):
        jid = f"agent:{a.id}:{i}"
        if t.type == "schedule" and t.time and re.match(r"^\d{1,2}:\d{2}$", t.time):
            h, m = (int(x) for x in t.time.split(":"))
            dow = ",".join(t.days) if t.days else "*"
            s.add_job(_safe_run, "cron", hour=h, minute=m, day_of_week=dow, id=jid, args=[a.id, "schedule", ""])
        elif t.type == "interval":
            s.add_job(_safe_run, "interval", minutes=max(15, int(t.minutes or 60)), id=jid, args=[a.id, "interval", ""])
        elif t.type == "new_email":
            s.add_job(_check_new_email, "interval", minutes=10, id=jid, args=[a.id])


def _check_new_email(agent_id: str) -> None:
    """Run the agent with the emails that arrived since its last look (watermark per agent)."""
    key = f"agent_email_mark:{agent_id}"
    mark = storage.get_meta(key)
    try:
        emails = _get(f"{INBOX}/emails")
    except Exception:
        return
    if mark is None:                       # first look: start from now, don't replay the whole inbox
        storage.set_meta(key, max((e.get("receivedAt", "") for e in emails), default=_now()))
        return
    fresh = [e for e in emails if e.get("receivedAt", "") > mark]
    if not fresh:
        return
    storage.set_meta(key, max(e["receivedAt"] for e in fresh))
    ctx = "New emails since the last run:\n" + "\n".join(
        f"- id={e['id']} from={e.get('from')} subject={e.get('subject')} snippet={e.get('snippet', '')[:160]}" for e in fresh[:20])
    _safe_run(agent_id, "new_email", ctx)


def start() -> None:
    for a in list_agents():
        _schedule(a)


# ----------------------------------------------------------------------------- the builder
BUILD_SYSTEM = (
    "You design personal agents for Northstar from one request. An agent is: a short name, a store tagline, a "
    "description, step-by-step operating instructions, triggers, tools, and which tools need the user's approval. "
    "Pick only the tools the job needs. Anything that adds, sends, books, buys or changes something must be in "
    "approval. Prefer new_email triggers for 'from my emails' jobs, schedule for daily/weekly jobs, manual for "
    "one-off helpers. Use what is known about the user to make the instructions specific (their classes, people, "
    "routines, how they use Northstar), but never put secrets or private numbers in the spec.\n\nTools:\n"
    + "\n".join(f"- {v}" for v in TOOL_CATALOG.values())
)


def build(prompt: str, base: Agent | None = None) -> AgentDraft:
    import llm

    ctx = [knowledge.excerpt(k, prompt, 700) for k in knowledge.relevant(prompt, 3)]
    user = (f"Request: {prompt}\n\nWhat Northstar knows that may matter:\n" + ("\n".join(ctx) or "(nothing yet)")
            + f"\n\nHow the user has been using Northstar lately:\n{interaction_summary()}")
    if base:
        user += "\n\nThis edits an existing agent; keep what the request does not change:\n" + base.model_dump_json(
            include={"name", "tagline", "description", "category", "instructions", "triggers", "tools", "approval"})
    d = llm.complete("smart", BUILD_SYSTEM, user, schema=AgentDraft, feature="default")
    assert isinstance(d, AgentDraft)
    d.approval = sorted(set(d.approval) | (set(d.tools) & ALWAYS_APPROVE))
    track("agent_draft", f"Asked for an agent: {prompt[:200]}")
    return d


class Route(BaseModel):
    intent: Literal["build", "edit", "run", "list", "task", "chat"] = Field(
        description="build: make a new agent · edit: change an existing agent · run: run an agent now · list: what agents exist · "
                    "task: a one-off job to do now on the computer or web (Sidekick) · chat: anything else")
    agentId: str | None = Field(description="the agent the message refers to, for edit/run; else null")
    reply: str = Field(description="for chat/list: the answer; else a short acknowledgement")


def route(message: str) -> Route:
    """Decide what the orb chat should do with a message."""
    import llm

    lst = "\n".join(f"- {a.id}: {a.name}: {a.tagline}" for a in list_agents()) or "(none)"
    if not llm.available():
        low = message.lower()
        intent = "build" if re.search(r"\b(make|create|build|set up)\b.*\bagent\b", low) else "task"
        return Route(intent=intent, agentId=None, reply="")
    r = llm.complete("fast", "Route a message typed into Northstar's chat box. Be decisive.",
                     f"Agents the user has:\n{lst}\n\nMessage: {message}", schema=Route)
    assert isinstance(r, Route)
    if r.agentId and not get_agent(r.agentId):
        r.agentId = None
    return r


# ----------------------------------------------------------------------------- suggestions ("for you")
class Suggestions(BaseModel):
    ideas: list[str] = Field(description="3-5 agent requests, each one sentence the user could type, specific to them")


def suggestions() -> list[str]:
    import llm

    cached = storage.get_meta("agent_suggestions")
    if cached:
        try:
            d = json.loads(cached)
            if d["at"] > (datetime.now().astimezone() - timedelta(hours=12)).isoformat():
                return d["ideas"]
        except (ValueError, KeyError):
            pass
    if not llm.available():
        return []
    core = "\n\n".join(f"=== {k.file}\n{k.content[:1200]}" for k in knowledge.list_files() if k.content.strip())[:8000]
    out = llm.complete("fast", "Suggest personal agents that would save this user real time. No generic ideas.",
                       f"What Northstar knows:\n{core}\n\nHow they use Northstar:\n{interaction_summary()}\n\n"
                       f"Agents they already have: {', '.join(a.name for a in list_agents()) or 'none'}", schema=Suggestions)
    assert isinstance(out, Suggestions)
    storage.set_meta("agent_suggestions", json.dumps({"at": _now(), "ideas": out.ideas[:5]}))
    return out.ideas[:5]


# ----------------------------------------------------------------------------- store install / publish helpers
def from_store(listing: dict) -> Agent:
    spec = listing["spec"]
    d = AgentDraft.model_validate({k: spec[k] for k in AgentDraft.model_fields if k in spec})
    a = create_from_draft(d, origin={"type": "store", "listingId": listing["id"], "version": listing.get("version", 1),
                                     "publisher": listing.get("publisherName", "")})
    track("agent_installed", f"Installed {a.name} from the store", agent=a.id)
    return a


def publishable(a: Agent) -> dict:
    """The spec without anything personal: ids, stats and origin are dropped."""
    return a.model_dump(include={"name", "tagline", "description", "category", "instructions", "triggers", "tools", "approval"})
