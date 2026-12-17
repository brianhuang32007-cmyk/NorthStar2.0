"""
feedback.py - learning from like / dislike clicks on the daily message.

Each headline (or item) in a daily message has a source, a topic and a niche. A like
favours all three; a dislike makes all three less favoured; no click changes nothing.
Running totals are kept in feedback.json, and every source / topic / niche whose
likes and dislikes don't cancel out becomes one line in the agent's memory
(likes.md or dislikes.md), which the agent reads before every run. The lines are
ordinary memories: you can edit or delete them in the Markdown files.
"""

import json
import os
from datetime import date

DIMENSIONS = ("source", "topic", "niche")
VOTES = ("like", "dislike")


def _read(path, fallback):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return fallback


def _write(path, data):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
    os.replace(tmp, path)


def _line(dim, t):
    counts = "liked %d, disliked %d" % (t["like"], t["dislike"])
    if t["like"] > t["dislike"]:
        return "like", 'Feedback: favors the %s "%s" - show more like this (%s)' % (dim, t["name"], counts)
    return "dislike", 'Feedback: less interested in the %s "%s" - show less of this (%s)' % (dim, t["name"], counts)


def apply(memory_file, feedback_file, vote, item, previous=""):
    """vote / previous: "like", "dislike" or "" (none). previous is the earlier vote on
    this same item, which is undone first. Returns a short human sentence."""
    tallies = _read(feedback_file, {})
    touched = []
    for dim in DIMENSIONS:
        name = " ".join(str(item.get(dim) or "").split())[:80]
        if not name:
            continue
        t = tallies.setdefault(dim, {}).setdefault(name.lower(), {"name": name, "like": 0, "dislike": 0})
        if previous in VOTES:
            t[previous] = max(0, t[previous] - 1)
        if vote in VOTES:
            t[vote] += 1
        touched.append(name)
    _write(feedback_file, tallies)

    # Rebuild the feedback lines in memory from the totals.
    memory = [m for m in _read(memory_file, []) if not m.get("feedback_key")]
    today = date.today().isoformat()
    for dim in DIMENSIONS:
        for key, t in sorted(tallies.get(dim, {}).items()):
            if t["like"] == t["dislike"]:
                continue
            kind, text = _line(dim, t)
            memory.append({"kind": kind, "text": text, "date": today, "feedback_key": dim + ":" + key})
    _write(memory_file, memory)

    if not touched:
        return "Nothing to learn from: this item has no source, topic or niche."
    names = ", ".join(touched)
    if vote == "like":
        return "Noted: more like this (%s)." % names
    if vote == "dislike":
        return "Noted: less like this (%s)." % names
    return "Feedback removed (%s)." % names
