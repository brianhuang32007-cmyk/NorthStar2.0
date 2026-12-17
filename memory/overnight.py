"""Overnight pass: read new local material, organise notes, refresh insights, prepare morning cards.

Runs at the configured time (default 03:00) while Northstar is running, on Windows, macOS and Linux:
    1. sources   read new or changed files and screenshots in the chosen folders (local_sources.py)
    2. notes     fold new summaries into connected notes (notes.py)
    3. digest    the full insight digest (insights.py)
    4. morning   prepare morning cards (proactive.py)
Each step is checkpointed per night, so an interrupted pass resumes at the step it stopped in; file reading
also checkpoints per file. By default it only runs on AC power (battery runs are opt-in, with a minimum
charge) and keeps the computer awake only while it works. The app can also resume an unfinished pass when the
computer is idle and plugged in (POST /overnight/run {"reason": "idle"}).
Waking a sleeping computer is not portable, so a pass that was missed runs at the next idle time.
"""
from __future__ import annotations

import contextlib
import ctypes
import json
import logging
import re
import shutil
import subprocess
import sys
import threading
from datetime import datetime
from pathlib import Path
from typing import Iterator

from pydantic import BaseModel, Field

import config
import storage

log = logging.getLogger("memory.overnight")

STEPS = ("sources", "notes", "digest", "morning")


class OvernightSettings(BaseModel):
    enabled: bool = True
    time: str = Field(default="03:00", pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    allowBattery: bool = False
    minBatteryPercent: int = Field(default=50, ge=10, le=100)


_run_lock = threading.Lock()
_stop = threading.Event()
_progress: dict = {"running": False}


def _settings_path() -> Path:
    return config.DATA_DIR / "overnight.json"


def load_settings() -> OvernightSettings:
    try:
        return OvernightSettings.model_validate_json(_settings_path().read_text(encoding="utf-8"))
    except (FileNotFoundError, ValueError):
        return OvernightSettings()


def save_settings(s: OvernightSettings) -> OvernightSettings:
    _settings_path().parent.mkdir(parents=True, exist_ok=True)
    _settings_path().write_text(s.model_dump_json(indent=2), encoding="utf-8")
    reschedule()
    return s


# ----------------------------------------------------------------------------- power
def power_state() -> dict:
    """{"ac": bool|None, "percent": int|None}. None when the OS does not say (desktops: treated as AC)."""
    try:
        if sys.platform == "darwin":
            out = subprocess.run(["pmset", "-g", "batt"], capture_output=True, text=True, timeout=3).stdout
            pct = re.search(r"(\d+)%", out)
            return {"ac": "AC Power" in out, "percent": int(pct.group(1)) if pct else None}
        if sys.platform == "win32":
            class SPS(ctypes.Structure):
                _fields_ = [("ACLineStatus", ctypes.c_byte), ("BatteryFlag", ctypes.c_byte),
                            ("BatteryLifePercent", ctypes.c_byte), ("SystemStatusFlag", ctypes.c_byte),
                            ("BatteryLifeTime", ctypes.c_ulong), ("BatteryFullLifeTime", ctypes.c_ulong)]
            s = SPS()
            if ctypes.windll.kernel32.GetSystemPowerStatus(ctypes.byref(s)):  # type: ignore[attr-defined]
                pct = s.BatteryLifePercent & 0xFF
                return {"ac": s.ACLineStatus == 1 or s.BatteryFlag & 0x80 == 0x80, "percent": None if pct == 255 else pct}
        else:
            supplies = Path("/sys/class/power_supply")
            online = [p for p in supplies.glob("*/online")] if supplies.exists() else []
            if online:
                ac = any(p.read_text().strip() == "1" for p in online)
                caps = [int(p.read_text()) for p in supplies.glob("BAT*/capacity")]
                return {"ac": ac, "percent": caps[0] if caps else None}
    except Exception as exc:
        log.debug("power state unknown: %s", exc)
    return {"ac": None, "percent": None}


def power_ok(s: OvernightSettings | None = None) -> tuple[bool, str | None]:
    s = s or load_settings()
    p = power_state()
    if p["ac"] is None or p["ac"]:
        return True, None
    if not s.allowBattery:
        return False, "on battery (battery runs are off)"
    if p["percent"] is not None and p["percent"] < s.minBatteryPercent:
        return False, f"battery at {p['percent']}% (minimum {s.minBatteryPercent}%)"
    return True, None


@contextlib.contextmanager
def keep_awake() -> Iterator[None]:
    """Stop idle sleep while the pass runs (bounded: released as soon as it ends)."""
    proc = None
    try:
        if sys.platform == "darwin" and shutil.which("caffeinate"):
            proc = subprocess.Popen(["caffeinate", "-i", "-s"])
        elif sys.platform == "win32":
            ES_CONTINUOUS, ES_SYSTEM_REQUIRED = 0x80000000, 0x00000001
            ctypes.windll.kernel32.SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)  # type: ignore[attr-defined]
        elif shutil.which("systemd-inhibit"):
            proc = subprocess.Popen(["systemd-inhibit", "--what=sleep:idle", "--why=Northstar overnight pass",
                                     "sleep", "infinity"])
    except Exception as exc:
        log.debug("keep_awake unavailable: %s", exc)
    try:
        yield
    finally:
        if proc is not None:
            proc.terminate()
        if sys.platform == "win32":
            with contextlib.suppress(Exception):
                ctypes.windll.kernel32.SetThreadExecutionState(0x80000000)  # type: ignore[attr-defined]


# ----------------------------------------------------------------------------- checkpoint
def _night(now: datetime | None = None) -> str:
    """The pass a run belongs to: before noon counts as the previous night's pass."""
    now = now or datetime.now().astimezone()
    if now.hour < 12:
        from datetime import timedelta

        now -= timedelta(days=1)
    return now.date().isoformat()


def _checkpoint() -> dict:
    try:
        return json.loads(storage.get_meta("overnight_checkpoint") or "{}")
    except ValueError:
        return {}


def _save_checkpoint(cp: dict) -> None:
    storage.set_meta("overnight_checkpoint", json.dumps(cp))


def unfinished() -> bool:
    cp = _checkpoint()
    return cp.get("night") == _night() and not cp.get("finished")


# ----------------------------------------------------------------------------- run
def _step(name: str) -> dict:
    import insights
    import llm
    import local_sources
    import notes
    import proactive

    if name == "sources":
        return local_sources.run(should_stop=_stop.is_set,
                                 progress=lambda done, total, file: _progress.update(detail=f"{file} ({done + 1} of {total})"))
    if name == "notes":
        if not llm.available("knowledge"):
            return {"skipped": "no knowledge AI provider"}
        return notes.consolidate()
    if name == "digest":
        r = insights.run_digest(full=True)
        return {"next": r.nextThing.title, "cards": len(r.cards)}
    if name == "morning":
        if not llm.available("knowledge"):
            return {"skipped": "no knowledge AI provider"}
        return {"cards": len(proactive.generate())}
    raise ValueError(name)


def run(reason: str = "manual", force: bool = False) -> dict:
    """Run (or resume) tonight's pass. Returns the checkpoint. Only one pass at a time."""
    s = load_settings()
    if reason != "manual" and not force:
        ok, why = power_ok(s)
        if not ok:
            log.info("overnight: skipped (%s)", why)
            return {"skipped": why}
    if not _run_lock.acquire(blocking=False):
        return {"busy": True, **_progress}
    _stop.clear()
    try:
        night = _night()
        cp = _checkpoint()
        if cp.get("night") != night or force:
            cp = {"night": night, "done": {}, "startedAt": datetime.now().astimezone().isoformat(timespec="seconds")}
        cp["reason"] = reason
        _progress.update(running=True, step=None, detail=None, reason=reason)
        with keep_awake():
            for name in STEPS:
                if name in cp["done"]:
                    continue
                if _stop.is_set():
                    break
                _progress.update(step=name, detail=None)
                try:
                    result = _step(name)
                except Exception as exc:
                    log.warning("overnight step %s failed: %s", name, exc)
                    cp.setdefault("errors", {})[name] = str(exc)[:300]
                    _save_checkpoint(cp)
                    continue
                # Stopped mid-way: leave the step open so the next run (or an idle resume) continues it.
                if _stop.is_set():
                    break
                # Files over the per-run cap are read on the next pass.
                if name == "sources" and (result.get("remaining") or 0) > 0:
                    cp["sourcesLeft"] = result["remaining"]
                cp["done"][name] = result
                cp.get("errors", {}).pop(name, None)
                _save_checkpoint(cp)
        cp["finished"] = all(n in cp["done"] for n in STEPS)
        if cp["finished"]:
            cp["finishedAt"] = datetime.now().astimezone().isoformat(timespec="seconds")
            try:
                import vault

                vault.sync()  # refresh the encrypted copy when folder sync is on
            except Exception as exc:
                log.warning("overnight: vault sync failed: %s", exc)
        _save_checkpoint(cp)
        return cp
    finally:
        _progress.update(running=False, step=None, detail=None)
        _run_lock.release()


def run_in_background(reason: str = "manual", force: bool = False) -> bool:
    if _run_lock.locked():
        return False
    threading.Thread(target=run, kwargs={"reason": reason, "force": force}, daemon=True, name="overnight").start()
    return True


def stop() -> None:
    _stop.set()


def scheduled_run() -> None:
    if load_settings().enabled:
        run(reason="schedule")


def reschedule() -> None:
    """Move the nightly job to the configured time (insights owns the scheduler)."""
    import insights

    sched = getattr(insights, "_scheduler", None)
    if sched is None:
        return
    s = load_settings()
    h, m = (int(x) for x in s.time.split(":"))
    with contextlib.suppress(Exception):
        sched.remove_job("digest-overnight")
    sched.add_job(scheduled_run, "cron", hour=h, minute=m, id="digest-overnight")


def status() -> dict:
    s = load_settings()
    ok, why = power_ok(s)
    cp = _checkpoint()
    return {"settings": s.model_dump(), "power": power_state(), "canRun": ok, "blockedBy": why,
            "progress": dict(_progress), "last": cp, "unfinished": unfinished()}
