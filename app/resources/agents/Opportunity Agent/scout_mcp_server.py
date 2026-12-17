"""
scout_mcp_server.py - exposes the scout's own tools (seen list, watchlist, memory,
calendar) to Claude Code as a tiny MCP server over stdio.

Claude Code starts this automatically (see call_claude in opportunity_agent.py);
you never run it by hand. No extra packages needed - it speaks the MCP JSON-RPC
protocol directly. stdout is reserved for protocol messages.
"""

import json
import sys

from opportunity_agent import TOOL_FUNCTIONS, TOOLS


def _reply(msg_id, result=None, error=None) -> None:
    out = {"jsonrpc": "2.0", "id": msg_id}
    if error is not None:
        out["error"] = error
    else:
        out["result"] = result
    sys.stdout.write(json.dumps(out) + "\n")
    sys.stdout.flush()


def _call_tool(name: str, args: dict) -> dict:
    func = TOOL_FUNCTIONS.get(name)
    if func is None:
        return {"content": [{"type": "text", "text": f"Unknown tool: {name}"}], "isError": True}
    try:
        text = str(func(**(args or {})))
        return {"content": [{"type": "text", "text": text}], "isError": False}
    except Exception as e:
        return {"content": [{"type": "text", "text": f"Error: {e}"}], "isError": True}


def main() -> None:
    tool_list = [{"name": t["name"], "description": t["description"],
                  "inputSchema": t["input_schema"]} for t in TOOLS]
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except json.JSONDecodeError:
            continue
        method, msg_id = msg.get("method"), msg.get("id")
        if msg_id is None:                      # notification - no reply
            continue
        if method == "initialize":
            version = msg.get("params", {}).get("protocolVersion", "2025-06-18")
            _reply(msg_id, {"protocolVersion": version,
                            "capabilities": {"tools": {}},
                            "serverInfo": {"name": "scout", "version": "1.0"}})
        elif method == "tools/list":
            _reply(msg_id, {"tools": tool_list})
        elif method == "tools/call":
            params = msg.get("params", {})
            _reply(msg_id, _call_tool(params.get("name", ""), params.get("arguments", {})))
        elif method == "ping":
            _reply(msg_id, {})
        else:
            _reply(msg_id, error={"code": -32601, "message": f"Method not found: {method}"})


if __name__ == "__main__":
    main()
