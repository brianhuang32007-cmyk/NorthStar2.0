"""Offline tests for provider choice, local sources, notes, morning cards, the overnight pass, vault and MCP."""
from __future__ import annotations

import json
import os
import sys
from datetime import datetime
from pathlib import Path

import pytest

os.environ.setdefault("MOCK", "1")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import ai_settings  # noqa: E402
import config  # noqa: E402
import knowledge  # noqa: E402
import llm  # noqa: E402
import local_sources  # noqa: E402
import models  # noqa: E402
import notes  # noqa: E402
import overnight  # noqa: E402
import proactive  # noqa: E402
import storage  # noqa: E402
import vault  # noqa: E402
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402


@pytest.fixture(autouse=True)
def fresh_store(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "UMEM_ENABLED", False)
    monkeypatch.setattr(config, "FIXTURES_DIR", tmp_path / "no-fixtures")
    storage.reset_for_tests(tmp_path / "data")
    yield
    storage.close()


@pytest.fixture
def live(monkeypatch):
    """MOCK off with a fake OpenAI key: llm.available() is true, but every test replaces llm.complete."""
    monkeypatch.setattr(config, "MOCK", False)
    monkeypatch.setattr(config, "OPENAI_API_KEY", "sk-test-not-real")


def client():
    from routes_settings import router

    app = FastAPI()
    app.include_router(router)
    return TestClient(app)


# ----------------------------------------------------------------------------- AI settings
def test_ai_settings_default_is_openai_and_features_inherit():
    s = ai_settings.load()
    assert s.default.provider == "openai"
    assert ai_settings.route_for("reply").provider == "openai"


def test_ai_settings_save_and_route_per_feature(monkeypatch):
    ai_settings.save(ai_settings.AiSettings(
        default=ai_settings.Route(provider="openai"),
        features={"reading": ai_settings.Route(provider="local", fast="qwen3"), "bogus": ai_settings.Route()},
    ))
    s = ai_settings.load()
    assert "bogus" not in s.features
    r = ai_settings.route_for("reading")
    assert r.provider == "local" and ai_settings.model_for(r, "smart") == "qwen3"  # smart falls back to fast
    assert ai_settings.route_ready(r) == (True, None)
    assert ai_settings.route_ready(ai_settings.Route(provider="openrouter", fast="x"))[0] is False


def test_claude_route_needs_the_cli(monkeypatch, tmp_path):
    monkeypatch.setenv("CLAUDE_BIN", str(tmp_path / "missing"))
    assert ai_settings.route_ready(ai_settings.Route(provider="claude"))[0] is False
    fake = tmp_path / "claude"
    fake.write_text("#!/bin/sh\n")
    monkeypatch.setenv("CLAUDE_BIN", str(fake))
    r = ai_settings.Route(provider="claude")
    assert ai_settings.route_ready(r) == (True, None)
    assert ai_settings.model_for(r, "fast") == "haiku" and ai_settings.model_for(r, "smart") == "sonnet"


def test_llm_uses_claude_cli_with_schema(monkeypatch, live):
    from pydantic import BaseModel

    class Out(BaseModel):
        greeting: str

    ai_settings.save(ai_settings.AiSettings(default=ai_settings.Route(provider="claude")))
    monkeypatch.setattr(ai_settings, "claude_bin", lambda: "/bin/true")
    seen = {}

    def fake_call(system, prompt, **kw):
        seen.update(kw, system=system, prompt=prompt)
        return '{"greeting": "hi"}', {"greeting": "hi"}
    monkeypatch.setattr(ai_settings, "claude_call", fake_call)
    out = llm.complete("fast", "sys", [{"type": "input_text", "text": "hello"},
                                       {"type": "input_image", "image_url": "data:image/png;base64,AAAA"}], schema=Out)
    assert out.greeting == "hi"
    assert seen["model"] == "haiku" and seen["images"] == ["data:image/png;base64,AAAA"]
    assert seen["json_schema"]["properties"]["greeting"]["type"] == "string"


def test_extract_json_handles_fences_and_chatter():
    assert ai_settings.extract_json('```json\n{"a": 1}\n```') == {"a": 1}
    assert ai_settings.extract_json('Sure! {"a": 2} hope that helps') == {"a": 2}


def test_settings_routes_round_trip():
    c = client()
    r = c.put("/settings/ai", json={"default": {"provider": "local", "fast": "llama"}, "features": {}})
    assert r.status_code == 200
    body = c.get("/settings/ai").json()
    assert body["routes"]["default"]["provider"] == "local" and body["routes"]["quick"]["inherited"] is True
    assert set(body["providers"]) == {"app", "chatgpt", "grok", "openai", "claude", "openrouter", "local"}


def test_routes_through_the_apps_ai_engine(tmp_path, monkeypatch):
    monkeypatch.setenv("NORTHSTAR_AI_SETTINGS", str(tmp_path / "ai.json"))
    monkeypatch.setattr(ai_settings.config, "OPENAI_API_KEY", "")
    Route = ai_settings.Route
    assert ai_settings.load().default.provider == "openai" and ai_settings.cli_for(Route(provider="app")) is None
    state = {"active": "chatgpt", "gateway": {"url": "http://127.0.0.1:1", "token": "t"}, "openrouter": True,
             "accounts": {"chatgpt": {"label": "Your ChatGPT plan", "ready": True, "upstream": "chatgpt"}, "key:openai": {"label": "k", "ready": False, "upstream": "openai"}}}
    (tmp_path / "state.json").write_text(json.dumps(state))
    (tmp_path / "engine.json").write_text(json.dumps({"bin": "/x/northstar-ai", "state": str(tmp_path / "state.json")}))
    assert ai_settings.load().default.provider == "app"                     # the app has run: follow its account
    assert ai_settings.cli_for(Route(provider="app")) == ("/x/northstar-ai", "chatgpt")
    assert ai_settings.route_ready(Route(provider="app")) == (True, None)
    assert ai_settings.route_ready(Route(provider="grok"))[0] is False       # not connected
    assert ai_settings.cli_for(Route(provider="openai")) is None             # no key in the app, none in .env
    assert ai_settings.compatible_client_options(Route(provider="openrouter")) == {"base_url": "http://127.0.0.1:1/openrouter/api/v1", "api_key": "t"}
    (tmp_path / "state.json").write_text(json.dumps({**state, "gateway": None}))
    assert "while the Northstar app is open" in ai_settings.route_ready(Route(provider="app"))[1]


# ----------------------------------------------------------------------------- local sources
def test_scrub_removes_cards_ids_and_secrets():
    out = local_sources.scrub("card 4111 1111 1111 1111, ssn 123-45-6789, api_key=sk-abcdef123456, order 1234 5678")
    assert "[CARD]" in out and "[ID]" in out and "sk-abcdef123456" not in out and "1234 5678" in out


def _folder(tmp_path):
    docs = tmp_path / "docs"
    (docs / "sub").mkdir(parents=True)
    (docs / "plan.md").write_text("Trip to Denver with Jordan, book hotel by Friday")
    (docs / "sub" / "notes.txt").write_text("Robotics club: finish nav stack")
    (docs / "random.png").write_bytes(b"\x89PNG fake")            # not a screenshot name: skipped in a files folder
    (docs / "Screenshot 2026-11-17.png").write_bytes(b"\x89PNG fake")
    (docs / ".hidden.md").write_text("x")
    (docs / "node_modules").mkdir()
    (docs / "node_modules" / "x.md").write_text("x")
    return docs


def test_scan_finds_new_files_and_skips_noise(tmp_path):
    docs = _folder(tmp_path)
    local_sources.save_config(local_sources.SourcesConfig(folders=[local_sources.Folder(path=str(docs))]))
    names = sorted(p.name for p, _ in local_sources.scan())
    assert names == ["Screenshot 2026-11-17.png", "notes.txt", "plan.md"]


def test_run_reads_once_checkpoints_and_stores_relevant(tmp_path, monkeypatch, live):
    docs = _folder(tmp_path)
    local_sources.save_config(local_sources.SourcesConfig(folders=[local_sources.Folder(path=str(docs))]))
    calls = []

    def fake_complete(tier, system, user, schema=None, feature="default"):
        calls.append((feature, user if isinstance(user, str) else "image"))
        relevant = isinstance(user, str) and "Denver" in user
        return schema(relevant=relevant, summary="Plans a Denver trip with Jordan.", people=["Jordan"],
                      openLoops=["book hotel"] if relevant else [])
    monkeypatch.setattr(llm, "complete", fake_complete)
    r = local_sources.run()
    assert r["read"] == 3 and r["kept"] == 1 and r["remaining"] == 0
    assert {f for f, _ in calls} == {"reading"}
    evs = storage.list_events()
    assert len(evs) == 1 and "Open: book hotel" in evs[0].text and "person:Jordan" in evs[0].tags
    calls.clear()
    assert local_sources.run()["read"] == 0 and not calls  # unchanged files are never read twice
    (docs / "plan.md").write_text("Trip to Denver moved to March")
    assert local_sources.run()["read"] == 1


def test_run_stops_without_marking_when_model_is_missing(tmp_path):
    docs = _folder(tmp_path)
    local_sources.save_config(local_sources.SourcesConfig(folders=[local_sources.Folder(path=str(docs))]))
    r = local_sources.run()  # MOCK=1: LLMUnavailable
    assert r["read"] == 0 and len(local_sources.scan()) == 3


# ----------------------------------------------------------------------------- notes + graph
def test_consolidate_writes_linked_notes_and_graph(monkeypatch, live):
    storage.add_event(models.MemoryEvent(ts="2026-11-17T10:00:00-08:00", agent="memory", source="user",
                                         kind="observation", text="Plans a Denver trip with Jordan Lee.",
                                         tags=["person:Jordan Lee"]))

    def fake_complete(tier, system, user, schema=None, feature="default"):
        assert feature == "knowledge" and "Denver" in user
        return schema(notes=[
            notes.NoteUpdate(kind="person", name="Jordan Lee", content="# Jordan Lee\nFriend.\n- Going on [[plan-denver-trip]]"),
            notes.NoteUpdate(kind="plan", name="Denver trip", content="# Denver trip\n- With Jordan Lee\n- Book hotel"),
        ])
    monkeypatch.setattr(llm, "complete", fake_complete)
    r = notes.consolidate()
    assert r["written"] == ["person-jordan-lee.md", "plan-denver-trip.md"]
    assert notes.consolidate()["events"] == 0  # watermark moved
    g = notes.graph()
    ids = {n["id"]: n for n in g["nodes"]}
    assert ids["person-jordan-lee.md"]["kind"] == "person"
    pairs = {(e["source"], e["target"], e["type"]) for e in g["edges"]}
    assert ("person-jordan-lee.md", "plan-denver-trip.md", "link") in pairs


def test_note_names_are_strict():
    assert notes.is_note("person-jordan-lee.md") and not notes.is_note("goals.md") and not notes.is_note("person-.md")


# ----------------------------------------------------------------------------- morning cards
def test_morning_cards_survive_insight_refresh_and_expire_next_day(monkeypatch, live):
    def fake_complete(tier, system, user, schema=None, feature="default"):
        return schema(cards=[proactive.Card(title="Reply to Jordan about Denver", why="plan-denver-trip.md",
                                            kind="reply", prepared="Hi Jordan, ...", sidekick="Draft the reply in Gmail",
                                            urgency=2)])
    monkeypatch.setattr(llm, "complete", fake_complete)
    day1 = datetime(2026, 11, 17, 3, 0).astimezone()
    proactive.generate(now=day1)
    storage.replace_pending_proposals("memory", [])  # the 30-minute insight refresh
    cards = proactive.list_cards()
    assert [c["id"] for c in cards] == ["morning-20261117-1"] and cards[0]["payload"]["prepared"].startswith("Hi")
    proactive.generate(now=datetime(2026, 11, 18, 3, 0).astimezone())
    assert [c["id"] for c in proactive.list_cards()] == ["morning-20261118-1"]
    assert storage.get_proposal("morning-20261117-1").status == "rejected"


def test_approving_a_morning_card_starts_sidekick(monkeypatch, live):
    started = []
    monkeypatch.setattr(proactive, "_drain_sidekick", lambda text: started.append(text))
    monkeypatch.setattr(proactive.threading, "Thread", lambda target, args, **k: type("T", (), {"start": lambda self: target(*args)})())
    p = models.Proposal(id="morning-20261117-1", agent="memory", createdAt="2026-11-17T03:00:00-08:00", type="task",
                        title="t", why="w", urgency=2, payload={"sidekick": "Fill the form", "prepared": "Name: X"})
    storage.add_proposal(p)
    from routes_storage import router

    app = FastAPI()
    app.include_router(router)
    r = TestClient(app).post("/proposals/morning-20261117-1/approve")
    assert r.status_code == 200 and r.json()["status"] == "approved"
    assert started and started[0].startswith("Fill the form") and "Name: X" in started[0]


# ----------------------------------------------------------------------------- overnight
def test_overnight_runs_steps_in_order_and_resumes(monkeypatch):
    done = []
    fail_once = {"notes": True}

    def fake_step(name):
        if fail_once.get(name):
            fail_once[name] = False
            raise RuntimeError("boom")
        done.append(name)
        return {"ok": True}
    monkeypatch.setattr(overnight, "_step", fake_step)
    monkeypatch.setattr(overnight, "power_state", lambda: {"ac": True, "percent": 90})
    cp = overnight.run(reason="schedule")
    assert done == ["sources", "digest", "morning"] and not cp["finished"] and "notes" in cp["errors"]
    assert overnight.unfinished()
    cp = overnight.run(reason="idle")
    assert done[-1] == "notes" and cp["finished"] and not overnight.unfinished()


def test_overnight_respects_battery_setting(monkeypatch):
    monkeypatch.setattr(overnight, "power_state", lambda: {"ac": False, "percent": 40})
    assert overnight.run(reason="schedule") == {"skipped": "on battery (battery runs are off)"}
    overnight.save_settings(overnight.OvernightSettings(allowBattery=True, minBatteryPercent=50))
    assert overnight.power_ok() == (False, "battery at 40% (minimum 50%)")


def test_overnight_settings_validate_time():
    c = client()
    assert c.put("/overnight", json={"time": "25:00"}).status_code == 422
    assert c.put("/overnight", json={"time": "04:30"}).json()["settings"]["time"] == "04:30"


# ----------------------------------------------------------------------------- vault + MCP
def test_vault_round_trip_and_wrong_key(tmp_path):
    knowledge.write("goals.md", "# Goals\n- Ship nav stack\n")
    knowledge.write("person-jordan-lee.md", "# Jordan Lee\n")
    res = vault.export(str(tmp_path / "out"))
    blob = Path(res["file"]).read_bytes()
    assert blob[:4] == b"NSV1" and b"Ship nav stack" not in blob
    knowledge.write("goals.md", "")
    r = vault.import_file(res["file"], res["key"])
    assert "goals.md" in r["written"] and "person-jordan-lee.md" in r["kept"]
    assert "Ship nav stack" in knowledge.read("goals.md")
    with pytest.raises(Exception):
        vault.import_file(res["file"], vault.new_key())


def test_vault_sync_folder(tmp_path):
    knowledge.write("goals.md", "# Goals\n")
    out = vault.enable_sync(str(tmp_path / "drive"))
    assert out["synced"] and Path(out["file"]).exists() and vault.status()["sync"]
    assert vault.disable_sync()["removedCopy"] and not vault.status()["sync"]


def test_mcp_tools_and_http_guard():
    import asyncio

    import mcp_server

    knowledge.write("goals.md", "# Goals\n- Land a summer internship\n")
    names = [t["name"] for t in mcp_server.list_notes()]
    assert "goals.md" in names
    assert "internship" in mcp_server.read_note("goals.md")
    assert "No note" in mcp_server.read_note("../etc/passwd")
    tools = asyncio.run(mcp_server.server.list_tools())
    assert {t.name for t in tools} == {"list_notes", "read_note", "search_knowledge", "related_notes"}

    app = FastAPI()
    app.mount("/mcp", mcp_server.http_app())
    c = TestClient(app)
    assert c.post("/mcp/", json={}).status_code == 403  # sharing off
    token = mcp_server.new_token()
    assert c.post("/mcp/", json={}, headers={"Authorization": "Bearer nope"}).status_code == 401
    mcp_server.revoke_token()
    assert mcp_server.get_token() is None and token


def test_overnight_reads_the_chosen_folders(tmp_path, monkeypatch):
    seen = []
    monkeypatch.setattr(local_sources, "run", lambda should_stop, progress: (progress(0, 2, "a.md"), seen.append(dict(overnight._progress)), {"read": 2, "kept": 1, "remaining": 0})[-1])
    assert overnight._step("sources") == {"read": 2, "kept": 1, "remaining": 0}
    assert seen[0]["detail"] == "a.md (1 of 2)"


def test_private_numbers_are_found():
    found = local_sources.has_private_numbers
    assert found("pay with 4242 4242 4242 4242") and found("my number is 219-09-9999")
    assert found("Passport no. K04881237") and found("DE89 3704 0044 0532 0130 00")
    assert not found("order 1234 5678 9012 3456") and not found("bring your passport on 2026-12-20") and not found("call at 3 pm, room 204")
