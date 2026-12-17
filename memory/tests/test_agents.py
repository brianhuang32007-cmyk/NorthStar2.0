"""Agents: build, run with tools, approvals, triggers, store install (no network, fake model)."""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import pytest

os.environ.setdefault("MOCK", "1")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import agents  # noqa: E402
import config  # noqa: E402
import llm  # noqa: E402
import storage  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402


@pytest.fixture(autouse=True)
def fresh(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "UMEM_ENABLED", False)
    monkeypatch.setattr(config, "FIXTURES_DIR", tmp_path / "none")
    storage.reset_for_tests(tmp_path / "data")
    monkeypatch.setattr(config, "MOCK", False)
    monkeypatch.setattr(config, "OPENAI_API_KEY", "sk-test-not-real")
    yield
    storage.close()


DRAFT = agents.AgentDraft(
    name="Email to Calendar", tagline="Turns emailed plans into calendar events.", description="Watches new mail.",
    category="Calendar", instructions="When an email mentions a meeting with a time, add it to the calendar.",
    triggers=[agents.Trigger(type="new_email")], tools=["emails_recent", "email_read", "calendar_create_event"], approval=[])


def script(steps):
    """A fake model that returns the given Step dicts in order."""
    it = iter(steps)

    def complete(tier, system, user, schema=None, feature="default", sampling=None):
        return schema(**next(it))
    return complete


def test_create_forces_approval_for_outside_actions():
    a = agents.create_from_draft(DRAFT)
    assert "calendar_create_event" in a.approval and "notify" in a.tools
    assert [x.id for x in agents.list_agents()] == [a.id]


def test_run_queues_approval_then_executes_on_ok(monkeypatch):
    a = agents.create_from_draft(DRAFT)
    calls = []
    real = agents._call_tool

    def tool(agent, name, args):
        calls.append(name)
        if name == "emails_recent":
            return [{"id": "e1", "subject": "Coffee Friday 3pm", "from": "Sam"}]
        if name == "calendar_create_event":
            return {"ok": True, "eventId": "ev1"}
        return real(agent, name, args)

    monkeypatch.setattr(agents, "_call_tool", tool)
    event = {"title": "Coffee with Sam", "start": "2026-11-20T15:00:00-08:00", "end": "2026-11-20T16:00:00-08:00"}
    monkeypatch.setattr(llm, "complete", script([
        {"thought": "check mail", "tool": "emails_recent", "args_json": "{}", "summary": "", "final": ""},
        {"thought": "add it", "tool": "calendar_create_event", "args_json": json.dumps(event), "summary": "Add Coffee with Sam, Fri 3pm", "final": ""},
        {"thought": "again", "tool": "calendar_create_event", "args_json": json.dumps(event), "summary": "dup", "final": ""},
        {"thought": "done", "tool": None, "args_json": "{}", "summary": "", "final": "Queued one event."},
    ]))
    rec = agents.run(a.id, "manual")
    assert rec["status"] == "done" and rec["final"] == "Queued one event."
    assert calls == ["emails_recent"]                       # the calendar write did NOT run
    pend = agents.approvals()
    assert len(pend) == 1 and pend[0]["summary"] == "Add Coffee with Sam, Fri 3pm"   # duplicate not queued twice
    assert agents.chat_messages()[-1]["kind"] == "approval"
    done = agents.decide(pend[0]["id"], True)
    assert done["status"] == "approved" and calls[-1] == "calendar_create_event"
    assert agents.chat_messages()[-1]["kind"] == "done"
    assert agents.get_agent(a.id).stats["runs"] == 1


def test_tool_not_in_spec_is_refused(monkeypatch):
    a = agents.create_from_draft(DRAFT)
    monkeypatch.setattr(llm, "complete", script([
        {"thought": "x", "tool": "sidekick_task", "args_json": '{"instruction":"buy"}', "summary": "", "final": ""},
        {"thought": "done", "tool": None, "args_json": "{}", "summary": "", "final": "ok"},
    ]))
    agents.run(a.id)
    assert agents.approvals() == []


def test_new_email_trigger_uses_a_watermark(monkeypatch):
    a = agents.create_from_draft(DRAFT)
    inbox = [{"id": "e1", "receivedAt": "2026-11-17T09:00:00Z", "subject": "old"}]
    monkeypatch.setattr(agents, "_get", lambda url, **p: inbox)
    ran = []
    monkeypatch.setattr(agents, "_safe_run", lambda aid, reason, ctx: ran.append(ctx))
    agents._check_new_email(a.id)                          # first look: set the mark, don't replay the inbox
    assert ran == []
    inbox.append({"id": "e2", "receivedAt": "2026-11-17T10:00:00Z", "subject": "Lunch Tuesday?", "from": "Ana"})
    agents._check_new_email(a.id)
    assert len(ran) == 1 and "id=e2" in ran[0] and "id=e1" not in ran[0]
    agents._check_new_email(a.id)
    assert len(ran) == 1


def test_assistant_routes_build_and_install_from_store(monkeypatch):
    from routes_agents import router

    app = FastAPI()
    app.include_router(router)
    c = TestClient(app)

    def fake(tier, system, user, schema=None, feature="default", sampling=None):
        if schema is agents.Route:
            return agents.Route(intent="build", agentId=None, reply="")
        return DRAFT
    monkeypatch.setattr(llm, "complete", fake)
    r = c.post("/assistant", json={"message": "make an agent that adds events from my emails"}).json()
    assert r["intent"] == "build" and r["draft"]["name"] == "Email to Calendar"
    saved = c.post("/agents", json={"draft": r["draft"]}).json()
    assert saved["origin"] == {"type": "mine"}
    listing = {"id": "lst_1", "version": 3, "publisherName": "Ana", "spec": agents.publishable(agents.get_agent(saved["id"]))}
    inst = c.post("/agents/install", json={"listing": listing}).json()
    assert inst["origin"]["listingId"] == "lst_1" and inst["name"] == "Email to Calendar"
    assert c.put(f"/agents/{inst['id']}", json={"enabled": False}).json()["enabled"] is False
    assert c.delete(f"/agents/{inst['id']}").json() == {"deleted": True}
    events = [e.text for e in storage.list_events()]
    assert any("Installed Email to Calendar" in t for t in events)   # usage feeds suggestions
