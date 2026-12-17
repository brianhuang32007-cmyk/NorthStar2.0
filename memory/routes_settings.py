"""Endpoints for AI provider choice, local sources, the overnight pass, notes graph, morning cards and sharing.

GET  /settings/ai                 provider routes + readiness       PUT /settings/ai  {default, features, ...}
GET  /sources                     folders, suggestions, counts      PUT /sources      {folders: [...]}
POST /sources/forget              {path?} read again next pass
GET  /overnight                   settings, power, progress, last   PUT /overnight    {enabled, time, allowBattery, minBatteryPercent}
POST /overnight/run               {reason?: "manual"|"idle", force?}  POST /overnight/stop
GET  /knowledge-graph             nodes + edges for the constellation
POST /notes/consolidate           fold new material into notes now
GET  /morning                     today's morning cards             POST /morning/run  prepare them now
GET  /sharing                     vault + MCP status
POST /sharing/export              {dir} encrypted copy + key        POST /sharing/import {file, key, overwrite?}
POST /sharing/sync                {dir} turn on folder sync         DELETE /sharing/sync
POST /sharing/mcp/token           create (or rotate) the MCP token  DELETE /sharing/mcp/token
"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

import ai_settings
import llm
import local_sources
import mcp_server
import notes
import overnight
import proactive
import vault

router = APIRouter()


# --- AI providers -------------------------------------------------------------
@router.get("/settings/ai")
def get_ai() -> dict:
    return ai_settings.status()


@router.put("/settings/ai")
def put_ai(body: ai_settings.AiSettings) -> dict:
    ai_settings.save(body)
    return ai_settings.status()


# --- local sources ------------------------------------------------------------
@router.get("/sources")
def get_sources() -> dict:
    return local_sources.status()


@router.put("/sources")
def put_sources(body: local_sources.SourcesConfig) -> dict:
    local_sources.save_config(body)
    return local_sources.status()


class ForgetBody(BaseModel):
    path: str | None = None


@router.post("/sources/forget")
def forget_sources(body: ForgetBody | None = None) -> dict:
    return {"forgotten": local_sources.forget(body.path if body else None)}


# --- overnight ----------------------------------------------------------------
@router.get("/overnight")
def get_overnight() -> dict:
    return {**overnight.status(), "vault": vault.status()}


@router.put("/overnight")
def put_overnight(body: overnight.OvernightSettings) -> dict:
    overnight.save_settings(body)
    return overnight.status()


class RunBody(BaseModel):
    reason: str = "manual"
    force: bool = False


@router.post("/overnight/run")
def run_overnight(body: RunBody | None = None) -> dict:
    body = body or RunBody()
    if body.reason not in ("manual", "idle"):
        raise HTTPException(400, "reason must be manual or idle")
    if body.reason == "idle" and not overnight.unfinished():
        return {"started": False, "why": "nothing unfinished tonight"}
    if body.reason == "idle":
        ok, why = overnight.power_ok()
        if not ok:
            return {"started": False, "why": why}
    return {"started": overnight.run_in_background(body.reason, body.force)}


@router.post("/overnight/stop")
def stop_overnight() -> dict:
    overnight.stop()
    return {"ok": True}


# --- notes --------------------------------------------------------------------
@router.get("/knowledge-graph")
def knowledge_graph() -> dict:
    return notes.graph()


@router.post("/notes/consolidate")
def consolidate_notes() -> dict:
    try:
        return notes.consolidate()
    except llm.LLMUnavailable as exc:
        raise HTTPException(503, str(exc))


# --- morning cards ------------------------------------------------------------
@router.get("/morning")
def get_morning() -> list[dict]:
    return proactive.list_cards()


@router.post("/morning/run")
def run_morning() -> list[dict]:
    try:
        proactive.generate()
    except llm.LLMUnavailable as exc:
        raise HTTPException(503, str(exc))
    return proactive.list_cards()


# --- sharing ------------------------------------------------------------------
@router.get("/sharing")
def get_sharing() -> dict:
    return {**vault.status(), "mcp": {"http": mcp_server.get_token() is not None, "url": "http://127.0.0.1:7701/mcp/",
                                      "stdio": "uv --directory <repo>/memory run python mcp_server.py"}}


class DirBody(BaseModel):
    dir: str


class ImportBody(BaseModel):
    file: str
    key: str
    overwrite: bool = False


@router.post("/sharing/export")
def export_vault(body: DirBody) -> dict:
    return vault.export(body.dir)


@router.post("/sharing/import")
def import_vault(body: ImportBody) -> dict:
    try:
        return vault.import_file(body.file, body.key, body.overwrite)
    except FileNotFoundError:
        raise HTTPException(404, "vault file not found")
    except Exception as exc:  # wrong key, corrupt file
        raise HTTPException(400, f"could not open the vault: {type(exc).__name__}")


@router.post("/sharing/sync")
def enable_sync(body: DirBody) -> dict:
    return vault.enable_sync(body.dir)


@router.delete("/sharing/sync")
def disable_sync() -> dict:
    return vault.disable_sync()


@router.post("/sharing/mcp/token")
def mcp_token() -> dict:
    return {"token": mcp_server.new_token(), "url": "http://127.0.0.1:7701/mcp/"}


@router.delete("/sharing/mcp/token")
def revoke_mcp_token() -> dict:
    mcp_server.revoke_token()
    return {"ok": True}
