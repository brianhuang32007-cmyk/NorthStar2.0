"""Local sources: the folders the user chose (documents, saved screenshots), read overnight.

Works the same on Windows, macOS and Linux. Nothing is read until the user adds a folder.
Each new or changed file is read once by the "reading" AI route (a local model fits well), filtered,
redacted, and stored as a short summary event. Progress is checkpointed after every file, so an
interrupted run resumes where it stopped and unchanged files are never sent twice.

Config:  <data>/sources.json   {"folders": [{"path", "kind": "files"|"screenshots", "enabled"}]}
State:   <data>/sources_state.json   {"<abs path>": {"mtime", "size", "at", "relevant"}}
"""
from __future__ import annotations

import base64
import json
import logging
import os
import re
import sys
import threading
import zipfile
from datetime import datetime
from pathlib import Path
from typing import Callable, Literal

from pydantic import BaseModel, Field

import config
import models
import storage
import umem_bridge

log = logging.getLogger("memory.sources")

TEXT_EXT = {".md", ".txt", ".markdown", ".csv", ".tsv", ".json", ".html", ".htm", ".rtf", ".tex", ".org", ".ics", ".eml"}
DOC_EXT = {".docx"}
IMAGE_EXT = {".png", ".jpg", ".jpeg", ".webp"}
SKIP_DIRS = {"node_modules", ".git", "__pycache__", ".venv", "venv", "Library", "AppData", ".Trash", "$RECYCLE.BIN"}
MAX_TEXT_BYTES = 2_000_000
MAX_IMAGE_BYTES = 8_000_000
MAX_CHARS = 12_000
MAX_DEPTH = 5
MAX_PER_RUN = 150

_lock = threading.Lock()


# ----------------------------------------------------------------------------- config
class Folder(BaseModel):
    path: str
    kind: Literal["files", "screenshots"] = "files"
    enabled: bool = True


class SourcesConfig(BaseModel):
    folders: list[Folder] = []


def _config_path() -> Path:
    return config.DATA_DIR / "sources.json"


def _state_path() -> Path:
    return config.DATA_DIR / "sources_state.json"


def load_config() -> SourcesConfig:
    try:
        return SourcesConfig.model_validate_json(_config_path().read_text(encoding="utf-8"))
    except (FileNotFoundError, ValueError):
        return SourcesConfig()


def save_config(cfg: SourcesConfig) -> SourcesConfig:
    clean: list[Folder] = []
    seen: set[str] = set()
    for f in cfg.folders:
        p = str(Path(f.path).expanduser().resolve())
        if p in seen:
            continue
        seen.add(p)
        clean.append(Folder(path=p, kind=f.kind, enabled=f.enabled))
    cfg = SourcesConfig(folders=clean)
    _config_path().parent.mkdir(parents=True, exist_ok=True)
    _config_path().write_text(cfg.model_dump_json(indent=2), encoding="utf-8")
    return cfg


def suggested_folders() -> list[dict]:
    """Common places for documents and screenshots on this OS (only those that exist)."""
    home = Path.home()
    cands: list[tuple[Path, str, str]] = [(home / "Documents", "files", "Documents")]
    if sys.platform == "darwin":
        shots = _mac_screenshot_dir()
        cands.append((shots or home / "Desktop", "screenshots", "Screenshots"))
    elif sys.platform == "win32":
        cands.append((home / "Pictures" / "Screenshots", "screenshots", "Screenshots"))
        cands.append((home / "OneDrive" / "Documents", "files", "OneDrive Documents"))
    else:
        cands.append((home / "Pictures" / "Screenshots", "screenshots", "Screenshots"))
    return [{"path": str(p), "kind": k, "label": label} for p, k, label in cands if p.is_dir()]


def _mac_screenshot_dir() -> Path | None:
    try:
        import subprocess

        out = subprocess.run(["defaults", "read", "com.apple.screencapture", "location"],
                             capture_output=True, text=True, timeout=3).stdout.strip()
        p = Path(out).expanduser()
        return p if out and p.is_dir() else None
    except Exception:
        return None


# ----------------------------------------------------------------------------- state
def _load_state() -> dict[str, dict]:
    try:
        return json.loads(_state_path().read_text(encoding="utf-8"))
    except (FileNotFoundError, ValueError):
        return {}


def _save_state(state: dict[str, dict]) -> None:
    p = _state_path()
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(state), encoding="utf-8")
    tmp.replace(p)


# ----------------------------------------------------------------------------- scanning
def _is_screenshot_name(name: str) -> bool:
    return bool(re.search(r"(?i)(screen ?shot|screenshot|capture|bildschirmfoto|captura|snip)", name))


def scan(cfg: SourcesConfig | None = None) -> list[tuple[Path, str]]:
    """New or changed files in the enabled folders: [(path, "text"|"docx"|"image")], newest first."""
    cfg = cfg or load_config()
    state = _load_state()
    found: list[tuple[float, Path, str]] = []
    for folder in cfg.folders:
        root = Path(folder.path)
        if not folder.enabled or not root.is_dir():
            continue
        root_depth = len(root.parts)
        for dirpath, dirnames, filenames in os.walk(root):
            depth = len(Path(dirpath).parts) - root_depth
            dirnames[:] = [d for d in dirnames if not d.startswith(".") and d not in SKIP_DIRS and depth < MAX_DEPTH]
            for name in filenames:
                if name.startswith("."):
                    continue
                p = Path(dirpath) / name
                ext = p.suffix.lower()
                if ext in IMAGE_EXT:
                    # In a screenshots folder every image counts; elsewhere only screenshot-named images.
                    if folder.kind != "screenshots" and not _is_screenshot_name(name):
                        continue
                    kind = "image"
                elif ext in TEXT_EXT and folder.kind == "files":
                    kind = "text"
                elif ext in DOC_EXT and folder.kind == "files":
                    kind = "docx"
                else:
                    continue
                try:
                    st = p.stat()
                except OSError:
                    continue
                limit = MAX_IMAGE_BYTES if kind == "image" else MAX_TEXT_BYTES
                if st.st_size == 0 or st.st_size > limit:
                    continue
                prev = state.get(str(p))
                if prev and prev.get("mtime") == st.st_mtime and prev.get("size") == st.st_size:
                    continue
                found.append((st.st_mtime, p, kind))
    found.sort(key=lambda t: -t[0])
    return [(p, k) for _, p, k in found]


def _docx_text(p: Path) -> str:
    with zipfile.ZipFile(p) as z:
        xml = z.read("word/document.xml").decode("utf-8", "ignore")
    xml = re.sub(r"</w:p>", "\n", xml)
    return re.sub(r"<[^>]+>", "", xml)


def read_text(p: Path, kind: str) -> str:
    raw = _docx_text(p) if kind == "docx" else p.read_text(encoding="utf-8", errors="ignore")
    if p.suffix.lower() in {".html", ".htm"}:
        raw = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", raw)
        raw = re.sub(r"<[^>]+>", " ", raw)
    raw = re.sub(r"[ \t]+", " ", raw)
    return raw[:MAX_CHARS]


# ----------------------------------------------------------------------------- privacy filter
_CARD = re.compile(r"\b(?:\d[ -]?){13,19}\b")
_SSN = re.compile(r"\b\d{3}-\d{2}-\d{4}\b")
_PASSPORT = re.compile(r"passport\D{0,24}\b(?=[A-Z]*\d{6})[A-Z0-9]{6,10}\b", re.IGNORECASE)
_IBAN = re.compile(r"\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){3,7}\b")


def _luhn(digits: str) -> bool:
    total, alt = 0, False
    for ch in reversed(digits):
        d = int(ch)
        if alt:
            d = d * 2 - 9 if d > 4 else d * 2
        total += d
        alt = not alt
    return total % 10 == 0


def scrub(text: str) -> str:
    """Remove common sensitive identifiers (card numbers, SSNs, IBANs) and secrets before anything leaves."""
    text = umem_bridge.redact(text)
    text = _CARD.sub(lambda m: "[CARD]" if _luhn(re.sub(r"\D", "", m.group())) else m.group(), text)
    text = _SSN.sub("[ID]", text)
    return _IBAN.sub("[IBAN]", text)


def has_private_numbers(text: str) -> bool:
    """A card, ID, bank or passport number: an agent with one in it is not published."""
    cards = (re.sub(r"\D", "", m.group()) for m in _CARD.finditer(text))
    return any(map(_luhn, cards)) or any(p.search(text) for p in (_SSN, _IBAN, _PASSPORT))


# ----------------------------------------------------------------------------- reading
class DatedThing(BaseModel):
    what: str
    when: str = Field(description="ISO date or datetime if known, else the words used")


class ItemSummary(BaseModel):
    relevant: bool = Field(description="false for noise: memes, wallpapers, installers, boilerplate, nothing about the user's life or work")
    summary: str = Field(description="2-3 plain sentences: what this is and why it matters to the user")
    people: list[str] = []
    projects: list[str] = []
    dates: list[DatedThing] = []
    openLoops: list[str] = Field(default=[], description="things the user still has to do, reply to, pay, book or decide")


READ_SYSTEM = (
    "You read one item from the user's own computer (a document or a screenshot) for their personal "
    "assistant. Decide whether it says anything useful about the user's life or work: people, projects, "
    "plans, commitments, deadlines, preferences. If not, set relevant=false and keep the summary short. "
    "Never copy passwords, card numbers, ID numbers, keys or other secrets; never quote private messages at "
    "length. Write the summary about the user in the third person."
)


def read_item(p: Path, kind: str) -> ItemSummary:
    import llm

    if kind == "image":
        b64 = base64.b64encode(p.read_bytes()).decode()
        mime = "image/png" if p.suffix.lower() == ".png" else "image/jpeg" if p.suffix.lower() in {".jpg", ".jpeg"} else "image/webp"
        user: str | list = [
            {"type": "input_text", "text": f"Screenshot file: {p.name}"},
            {"type": "input_image", "image_url": f"data:{mime};base64,{b64}"},
        ]
    else:
        user = f"File: {p.name}\n\n{scrub(read_text(p, kind))}"
    out = llm.complete("fast", READ_SYSTEM, user, schema=ItemSummary, feature="reading")
    assert isinstance(out, ItemSummary)
    return out


def _event_for(p: Path, kind: str, s: ItemSummary) -> models.MemoryEvent:
    tags = ["src:screenshot" if kind == "image" else "src:file", f"file:{p.name[:80]}"]
    tags += [f"person:{x[:40]}" for x in s.people[:6]] + [f"project:{x[:40]}" for x in s.projects[:6]]
    for d in s.dates[:3]:
        if re.match(r"^\d{4}-\d{2}-\d{2}", d.when):
            tags.append(f"due:{d.when}")
    text = scrub(s.summary.strip())
    if s.openLoops:
        text += " Open: " + "; ".join(scrub(x) for x in s.openLoops[:4])
    return models.MemoryEvent(
        ts=datetime.now().astimezone().isoformat(timespec="seconds"),
        agent="memory", source="screen" if kind == "image" else "user", kind="observation",
        text=text[:1200], tags=tags,
    )


def run(limit: int = MAX_PER_RUN, should_stop: Callable[[], bool] = lambda: False,
        progress: Callable[[int, int, str], None] = lambda done, total, name: None) -> dict:
    """Read up to `limit` new or changed files. Returns counts. Stops between files when asked."""
    if not _lock.acquire(blocking=False):
        return {"read": 0, "kept": 0, "skipped": 0, "remaining": None, "busy": True}
    try:
        todo = scan()
        total = min(len(todo), limit)
        state = _load_state()
        read = kept = failed = 0
        for i, (p, kind) in enumerate(todo[:limit]):
            if should_stop():
                break
            progress(i, total, p.name)
            try:
                s = read_item(p, kind)
            except Exception as exc:  # LLMUnavailable included: stop, nothing is marked done
                import llm

                if isinstance(exc, llm.LLMUnavailable):
                    log.info("sources: reading model unavailable (%s); stopping", exc)
                    break
                log.warning("sources: could not read %s: %s", p.name, exc)
                failed += 1
                continue
            read += 1
            if s.relevant:
                storage.add_event(_event_for(p, kind, s))
                kept += 1
            st = p.stat()
            state[str(p)] = {"mtime": st.st_mtime, "size": st.st_size, "relevant": s.relevant,
                             "at": datetime.now().astimezone().isoformat(timespec="seconds")}
            _save_state(state)  # checkpoint after every file
        return {"read": read, "kept": kept, "failed": failed, "remaining": max(0, len(todo) - read - failed)}
    finally:
        _lock.release()


def status() -> dict:
    cfg = load_config()
    state = _load_state()
    return {
        "folders": [f.model_dump() | {"exists": Path(f.path).is_dir()} for f in cfg.folders],
        "suggested": suggested_folders(),
        "seen": len(state),
        "relevant": sum(1 for v in state.values() if v.get("relevant")),
        "pending": len(scan(cfg)) if cfg.folders else 0,
    }


def forget(path_prefix: str | None = None) -> int:
    """Forget what was read (all, or under one folder) so it is read again next run."""
    state = _load_state()
    if path_prefix is None:
        n = len(state)
        state = {}
    else:
        root = str(Path(path_prefix).expanduser().resolve())
        keep = {k: v for k, v in state.items() if not k.startswith(root)}
        n = len(state) - len(keep)
        state = keep
    _save_state(state)
    return n
