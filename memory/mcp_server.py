"""MCP server: lets other AI apps (Claude Desktop, Claude Code, ChatGPT desktop, Cursor...) read the knowledge.

Read-only tools over the Knowledge folder and memory. Two ways in:
  stdio  (local apps):  cd memory && uv run python mcp_server.py
         Claude Code:   claude mcp add northstar -- uv --directory <repo>/memory run python mcp_server.py
  HTTP   (any MCP client on this computer): http://127.0.0.1:7701/mcp/ with "Authorization: Bearer <token>".
         Off until a token is created (POST /sharing/mcp/token); DELETE /sharing/mcp/token turns it off.
"""
from __future__ import annotations

import hmac
import secrets
from pathlib import Path

from mcp.server.fastmcp import FastMCP

import config
import knowledge
import notes
import storage

INSTRUCTIONS = (
    "Northstar keeps a personal knowledge base about the user in Markdown: core files (goals, classes, "
    "deadlines, routines, people, writing style) and connected notes about people, projects, plans, places, "
    "organisations and preferences. Use search_knowledge first, then read_note for detail. The data is "
    "private: use it only to help the user."
)

server = FastMCP("northstar-knowledge", instructions=INSTRUCTIONS, stateless_http=True, json_response=True,
                 streamable_http_path="/")


@server.tool()
def list_notes() -> list[dict]:
    """List every knowledge file with its kind (core, person, project, plan, place, org, pref) and title."""
    out = []
    for n in knowledge.names():
        if knowledge.exists(n):
            out.append({"name": n, "kind": notes.kind_of(n), "title": notes.title_of(n, knowledge.read(n)),
                        "updatedAt": knowledge.updated_at(n)})
    return out


@server.tool()
def read_note(name: str) -> str:
    """Full Markdown of one knowledge file, e.g. 'goals.md' or 'person-jordan-lee.md'."""
    if not knowledge.valid_name(name) or not knowledge.exists(name):
        return f"No note named {name!r}. Call list_notes to see the names."
    return knowledge.read(name)


@server.tool()
def search_knowledge(query: str, k: int = 8) -> dict:
    """Search notes and recent memory for a topic. Returns the best matching note excerpts and memory snippets."""
    k = max(1, min(k, 30))
    return {
        "notes": [knowledge.excerpt(kf, query) for kf in knowledge.relevant(query, n=5)],
        "memory": [{"ts": e.ts, "text": e.text} for e in storage.search_events(query, k=k)],
    }


@server.tool()
def related_notes(name: str) -> list[dict]:
    """Notes connected to the given note by links or mentions (the constellation around it)."""
    g = notes.graph()
    titles = {n["id"]: n["title"] for n in g["nodes"]}
    out = []
    for e in g["edges"]:
        other = e["target"] if e["source"] == name else e["source"] if e["target"] == name else None
        if other:
            out.append({"name": other, "title": titles.get(other, other), "via": e["type"]})
    return out


# ----------------------------------------------------------------------------- HTTP access token
def _token_path() -> Path:
    return config.DATA_DIR / "mcp_token"


def get_token() -> str | None:
    try:
        t = _token_path().read_text(encoding="utf-8").strip()
        return t or None
    except FileNotFoundError:
        return None


def new_token() -> str:
    t = secrets.token_urlsafe(32)
    _token_path().parent.mkdir(parents=True, exist_ok=True)
    _token_path().write_text(t, encoding="utf-8")
    return t


def revoke_token() -> None:
    _token_path().unlink(missing_ok=True)


_inner = None


def start_http():
    """A fresh session manager for each app start (one can only run once). Use: async with start_http().run()."""
    global _inner
    server._session_manager = None
    _inner = server.streamable_http_app()
    return server.session_manager


def http_app():
    """ASGI app for the /mcp mount, guarded by the bearer token (403 while sharing is off)."""
    async def app(scope, receive, send):
        if scope["type"] == "http":
            token = get_token()
            auth = dict(scope.get("headers") or []).get(b"authorization", b"").decode()
            if not token or not hmac.compare_digest(auth, f"Bearer {token}"):
                body = b'{"error":"MCP sharing is off or the token is wrong"}'
                await send({"type": "http.response.start", "status": 403 if not token else 401,
                            "headers": [(b"content-type", b"application/json")]})
                await send({"type": "http.response.body", "body": body})
                return
        if _inner is None:
            await send({"type": "http.response.start", "status": 503, "headers": []})
            await send({"type": "http.response.body", "body": b""})
            return
        await _inner(scope, receive, send)

    return app


if __name__ == "__main__":
    storage.init(seed_fixtures=False)
    server.run()  # stdio
