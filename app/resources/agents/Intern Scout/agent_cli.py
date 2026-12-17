"""
agent_cli.py - the scout's command-line interface for the Northstar app.

Every command prints progress lines while it works, then exactly one final line:
    @@RESULT {"ok": true, "reply": "..."}       (or {"ok": false, "error": "..."})

Commands:
    chat                      reads {"history": [...], "message": "..."} JSON on stdin
                              (history = [{"role": "user"|"assistant", "content": str}])
    run [daily|morning|evening]   research run; writes today's digest (daily: 10 picks posted to chat)
    daily-post                today's internships to the chat, with Save
    forget <phrase>           removes remembered items containing the phrase
    status <title-or-url> <interested|applying|applied|interviewing|offer|rejected|not_interested|done>
    memory-sync               two-way sync between memory.json and memory/*.md
    feed-prompt               prints the instructions for building today's feed (no result line)
    feed-save                 reads {"posts": [...]} on stdin, merges it into feed.json
    feed-refresh              builds the feed with the agent's model and saves it
    feed-vote                 reads {"id": "...", "vote": "like"|"dislike"|""} on stdin
"""

import json
import os
import sys

RESULT_MARKER = "@@RESULT "


def _result(ok: bool, **fields) -> None:
    print(RESULT_MARKER + json.dumps(dict(ok=ok, **fields)), flush=True)


def main(argv: list) -> int:
    import intern_agent as oa

    command = argv[0] if argv else ""
    if command == "chat":
        payload = json.loads(sys.stdin.read() or "{}")
        message = str(payload.get("message", "")).strip()
        if not message:
            _result(False, error="Empty message.")
            return 1
        history = [{"role": m["role"], "content": str(m["content"])}
                   for m in payload.get("history", [])
                   if m.get("role") in ("user", "assistant") and m.get("content")]
        history.append({"role": "user", "content": message})
        reply = oa.agent_turn(history, oa.build_chat_prompt())
        oa.after_chat(message, reply)              # chat log + automatic memory
        _result(True, reply=reply)
    elif command == "run":
        focus = argv[1] if len(argv) > 1 else "daily"
        if focus not in oa.RUN_FOCUS:
            _result(False, error=f"Unknown run focus '{focus}'.")
            return 1
        _result(True, reply=oa.run(focus))
    elif command == "model":
        # model [id] - show or set the model used for chat and runs started on this Mac
        if len(argv) > 1:
            if argv[1] not in oa.MODEL_CHOICES:
                _result(False, error="Unknown model. Choose one of: " + ", ".join(oa.MODEL_CHOICES))
                return 1
            with open(oa.MODEL_FILE, "w", encoding="utf-8") as f:
                json.dump({"model": argv[1]}, f, indent=2)
        _result(True, model=oa.current_model(), reply="Now using " + oa.current_model() + ".")
    elif command == "schedule":
        # schedule on | off | status - Autonomy: whether the agent runs itself on its schedule.
        # Chat and runs you start yourself always work; this only saves the daily usage.
        import time
        path = os.path.join(oa.HERE, "schedule.json")
        want = argv[1] if len(argv) > 1 else "status"
        if want in ("on", "off"):
            try:
                with open(path, encoding="utf-8") as f:
                    data = json.load(f)
            except (FileNotFoundError, json.JSONDecodeError):
                data = {}
            data = data if isinstance(data, dict) else {}
            data.update({"enabled": want == "on", "changed": time.strftime("%Y-%m-%d %H:%M:%S")})   # keeps the run times
            with open(path, "w", encoding="utf-8") as f:
                json.dump(data, f, indent=2)
        try:
            with open(path, encoding="utf-8") as f:
                enabled = bool(json.load(f).get("enabled", True))
        except (FileNotFoundError, json.JSONDecodeError):
            enabled = True
        _result(True, enabled=enabled,
                reply="Autonomy is on." if enabled else "Autonomy is off. Chat and manual runs still work.")
    elif command == "feedback":
        # {"vote": "like"|"dislike"|"", "previous": ..., "item": {source, topic, niche}} on stdin
        import feedback
        payload = json.loads(sys.stdin.read() or "{}")
        oa._memory_md("sync")                       # pick up hand edits first
        reply = feedback.apply(oa.MEMORY_FILE, os.path.join(oa.HERE, "feedback.json"),
                               str(payload.get("vote") or ""), payload.get("item") or {},
                               str(payload.get("previous") or ""))
        oa._memory_md("export")
        _result(True, reply=reply)
    elif command == "inbox-post":
        # {"title": ..., "text": ...} on stdin -> shows up in the app's chat for this agent
        payload = json.loads(sys.stdin.read() or "{}")
        _result(True, reply=oa.post_inbox(str(payload.get("title", "")), str(payload.get("text", "")),
                                         str(payload.get("kind", "scheduled")), payload.get("items")))
    elif command == "daily-post":
        # Posts today's internships to the chat with Save (a cloud run calls this at the end)
        _result(True, reply=oa.post_daily_picks("", sys.stdin.read() if not sys.stdin.isatty() else ""))
    elif command == "cloud-prompt":
        # Prints the full instructions for a research run, for a cloud session to follow
        # (see docs/CLOUD.md). No model is called here.
        focus = argv[1] if len(argv) > 1 else "daily"
        if focus not in oa.RUN_FOCUS:
            print("Unknown focus: " + focus)
            return 1
        print(oa.build_digest_prompt())
        print("\n===== YOUR TASK FOR THIS RUN =====\nDo this internship run.\n\n" + oa.RUN_FOCUS[focus])
        if focus == "daily":
            print("\nWhen you are done, pipe your short note into `python3 agent_cli.py daily-post`: it posts "
                  "today's internships to the owner's chat with Save buttons.")
    elif command == "tool" and len(argv) > 1:
        # Runs one of the agent's own tools: JSON arguments on stdin, result on stdout.
        func = oa.TOOL_FUNCTIONS.get(argv[1])
        if func is None:
            print("Unknown tool: " + argv[1] + ". Tools: " + ", ".join(oa.TOOL_FUNCTIONS))
            return 1
        raw = sys.stdin.read().strip() if not sys.stdin.isatty() else ""
        print(func(**(json.loads(raw) if raw else {})))
    elif command == "feed-prompt":
        # Prints the full instructions for building today's feed, for a cloud session to
        # follow (see FEED_SPEC.md at the repo root). Plain text; no model is called here.
        import feed
        print(feed.build_prompt())
        print(feed.submit_instructions())
    elif command == "feed-save":
        # {"posts": [Post, ...]} on stdin -> validated and merged into feed.json
        import feed
        _result(True, **feed.save_from_text(sys.stdin.read()))
    elif command == "feed-refresh":
        # Builds the feed here with the agent's model (subscription) and saves it
        import feed
        _result(True, **feed.refresh())
    elif command == "feed-more":
        # The reader reached the end of the feed: search for another batch and append it
        import feed
        _result(True, **feed.more())
    elif command == "feed-vote":
        # {"id": "...", "vote": "like"|"dislike"|""} on stdin -> vote stored, memory taught
        import feed
        payload = json.loads(sys.stdin.read() or "{}")
        out = feed.vote(payload.get("id"), payload.get("vote"))
        _result(out.pop("ok"), **out)
        if "error" in out:
            return 1
    elif command == "forget" and len(argv) > 1:
        _result(True, reply=oa.forget(argv[1]))
    elif command == "status" and len(argv) > 2:
        _result(True, reply=oa.update_internship(argv[1], argv[2]))
    elif command == "watch" and len(argv) > 1:
        _result(True, reply=oa.add_to_watchlist(" ".join(argv[1:])))
    elif command == "watch-json":
        # {"value": name, "type", "note", "url"} on stdin: the app's Add (and AI search) on the Watchlist
        payload = json.loads(sys.stdin.read() or "{}")
        reply = oa.add_to_watchlist(str(payload.get("value", "") or payload.get("name", "")), payload.get("type", ""),
                                    payload.get("url", ""), payload.get("note", ""))
        ok = reply.startswith("Added")
        _result(ok, **({"reply": reply} if ok else {"error": reply}))
        if not ok:
            return 1
    elif command == "unwatch" and len(argv) > 1:
        reply = oa.update_watchlist(" ".join(argv[1:]), remove=True)
        if reply.startswith("Removed"):
            _result(True, reply=reply)
        else:
            _result(False, error=reply)
            return 1
    elif command == "memory-sync":
        import memory_md
        _result(True, reply=memory_md.sync(oa.MEMORY_FILE, oa.MEMORY_DIR)["message"])
    else:
        _result(False, error=f"Unknown command: {' '.join(argv) or '(none)'}")
        return 1
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except Exception as e:                          # always end with a result line
        _result(False, error=str(e))
        sys.exit(1)
