"""Agents API (the orb chat + the store window).

GET  /agents                      my agents             POST /agents {draft, origin?} create from a draft
POST /agents/build {prompt, agentId?}  → a draft (not saved)     PUT /agents/{id} {enabled? or draft fields}
DELETE /agents/{id}               POST /agents/{id}/run   GET /agents/{id}/runs
GET  /agents/approvals            POST /agents/approvals/{id} {approve: bool}
GET  /agents/chat?since=          agent messages for the orb chat
POST /assistant {message}         what the orb chat does with a typed message
GET  /agents/suggestions          agent ideas from the deep scan + how Northstar is used
POST /agents/install {listing}    install a store listing (spec included)
POST /agents/{id}/publish-draft   a generalized, shareable spec for the store
"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

import agents
import llm
import local_sources

router = APIRouter()


def _need_llm() -> None:
    if not llm.available():
        raise HTTPException(503, "Set up an AI model first (Settings → AI models).")


@router.get("/agents")
def list_agents() -> list[dict]:
    return [a.model_dump() for a in agents.list_agents()]


class BuildBody(BaseModel):
    prompt: str
    agentId: str | None = None


@router.post("/agents/build")
def build(body: BuildBody) -> dict:
    _need_llm()
    base = agents.get_agent(body.agentId) if body.agentId else None
    return agents.build(body.prompt, base).model_dump()


class CreateBody(BaseModel):
    draft: agents.AgentDraft
    agentId: str | None = None        # set when saving an edit


@router.post("/agents")
def create(body: CreateBody) -> dict:
    if body.agentId:
        cur = agents.get_agent(body.agentId)
        if cur is None:
            raise HTTPException(404, "unknown agent")
        updated = cur.model_copy(update=body.draft.model_dump())
        return agents.save_agent(updated).model_dump()
    return agents.create_from_draft(body.draft).model_dump()


@router.put("/agents/{agent_id}")
def update(agent_id: str, body: dict) -> dict:
    cur = agents.get_agent(agent_id)
    if cur is None:
        raise HTTPException(404, "unknown agent")
    allowed = set(agents.AgentDraft.model_fields) | {"enabled", "color"}
    merged = agents.Agent.model_validate({**cur.model_dump(), **{k: v for k, v in body.items() if k in allowed}})
    return agents.save_agent(merged).model_dump()


@router.delete("/agents/{agent_id}")
def delete(agent_id: str) -> dict:
    return {"deleted": agents.delete_agent(agent_id)}


@router.post("/agents/{agent_id}/run")
def run(agent_id: str) -> dict:
    _need_llm()
    if agents.get_agent(agent_id) is None:
        raise HTTPException(404, "unknown agent")
    agents.run_async(agent_id, "manual")
    return {"started": True}


@router.get("/agents/{agent_id}/runs")
def agent_runs(agent_id: str) -> list[dict]:
    return agents.runs(agent_id)


@router.get("/agents-approvals")
def pending_approvals() -> list[dict]:
    return agents.approvals("pending")


class Decision(BaseModel):
    approve: bool


@router.post("/agents-approvals/{approval_id}")
def decide(approval_id: str, body: Decision) -> dict:
    try:
        return agents.decide(approval_id, body.approve)
    except KeyError:
        raise HTTPException(404, "unknown approval")


@router.get("/agents-chat")
def chat(since: str | None = None) -> list[dict]:
    return agents.chat_messages(since)


class Message(BaseModel):
    message: str


@router.post("/assistant")
def assistant(body: Message) -> dict:
    """Route a message from the orb chat. build/edit return a draft to confirm; task tells the app to run Sidekick."""
    msg = body.message.strip()[:2000]
    if not msg:
        raise HTTPException(400, "empty message")
    r = agents.route(msg)
    agents.track("chat", f"Asked Northstar: {msg[:200]}")
    if r.intent in ("build", "edit"):
        _need_llm()
        base = agents.get_agent(r.agentId) if r.intent == "edit" and r.agentId else None
        draft = agents.build(msg, base)
        return {"intent": r.intent, "agentId": base.id if base else None, "draft": draft.model_dump()}
    if r.intent == "run" and r.agentId:
        agents.run_async(r.agentId, "manual")
        return {"intent": "run", "agentId": r.agentId, "reply": r.reply or "Running it now."}
    if r.intent == "list":
        names = [f"{a.name}: {a.tagline}" for a in agents.list_agents()]
        return {"intent": "list", "reply": "\n".join(names) or "You don't have any agents yet. Describe one and I'll build it."}
    if r.intent == "task":
        return {"intent": "task"}
    return {"intent": "chat", "reply": r.reply}


@router.get("/agents-suggestions")
def suggestions() -> list[str]:
    try:
        return agents.suggestions()
    except Exception:
        return []


class InstallBody(BaseModel):
    listing: dict


@router.post("/agents/install")
def install(body: InstallBody) -> dict:
    if "spec" not in body.listing or "id" not in body.listing:
        raise HTTPException(400, "listing with spec required")
    try:
        return agents.from_store(body.listing).model_dump()
    except Exception as exc:
        raise HTTPException(400, f"this listing's agent could not be installed: {type(exc).__name__}")


class Generalized(BaseModel):
    tagline: str
    description: str
    instructions: str


@router.post("/agents/{agent_id}/publish-draft")
def publish_draft(agent_id: str) -> dict:
    """Rewrite the agent so it works for anyone: personal names, places and details are removed."""
    a = agents.get_agent(agent_id)
    if a is None:
        raise HTTPException(404, "unknown agent")
    spec = agents.publishable(a)
    if llm.available():
        g = llm.complete("smart", "Make this personal agent shareable: keep what it does, but remove the owner's names, people, "
                         "places, classes, accounts and any private detail. Write for any user.", str(spec), schema=Generalized)
        assert isinstance(g, Generalized)
        spec.update(g.model_dump())
    if any(local_sources.has_private_numbers(str(v)) for v in spec.values()):
        raise HTTPException(400, "this agent contains private numbers; edit it before publishing")
    return spec


# --- store identity ---------------------------------------------------------------
# Each install has a random key the store uses instead of an account (the store keeps only its hash).
import os as _os
import secrets as _secrets

import config as _config


@router.get("/store/identity")
def store_identity() -> dict:
    p = _config.DATA_DIR / "store_identity.json"
    try:
        import json as _json

        d = _json.loads(p.read_text(encoding="utf-8"))
    except (FileNotFoundError, ValueError):
        import json as _json

        d = {"key": _secrets.token_urlsafe(32)}
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(_json.dumps(d), encoding="utf-8")
        try:
            _os.chmod(p, 0o600)
        except OSError:
            pass
    return {"key": d["key"], "storeUrl": _os.environ.get("NORTHSTAR_STORE_URL", "http://127.0.0.1:7710")}
