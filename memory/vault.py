"""Encrypted knowledge copies (AES-256-GCM), for backup or for reading the knowledge on another device.

The knowledge folder is zipped and encrypted on this computer before it is written anywhere. The key is
random (32 bytes), shown to the user once as a share key, and only kept locally (<data>/vault.json) when
automatic sync to a folder is on, because each sync has to encrypt again. A sync folder can be any folder a
cloud drive already syncs (OneDrive, iCloud Drive, Dropbox, Google Drive): Northstar never uploads anything
itself. writingstyle.md and any file the user adds to the folder are included, like every other note.

File format (.nsvault): b"NSV1" + 12-byte nonce + AES-256-GCM(ciphertext + tag) of a zip, with the
header bytes as associated data.
"""
from __future__ import annotations

import base64
import io
import json
import logging
import os
import zipfile
from datetime import datetime
from pathlib import Path

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from pydantic import BaseModel

import config
import knowledge

log = logging.getLogger("memory.vault")

MAGIC = b"NSV1"


class VaultSettings(BaseModel):
    syncDir: str | None = None
    key: str | None = None          # base64url; present only while sync is on
    lastSyncAt: str | None = None


def _path() -> Path:
    return config.DATA_DIR / "vault.json"


def load() -> VaultSettings:
    try:
        return VaultSettings.model_validate_json(_path().read_text(encoding="utf-8"))
    except (FileNotFoundError, ValueError):
        return VaultSettings()


def _save(s: VaultSettings) -> None:
    _path().parent.mkdir(parents=True, exist_ok=True)
    _path().write_text(s.model_dump_json(indent=2), encoding="utf-8")
    try:
        os.chmod(_path(), 0o600)
    except OSError:
        pass


def new_key() -> str:
    return base64.urlsafe_b64encode(AESGCM.generate_key(bit_length=256)).decode().rstrip("=")


def _key_bytes(key: str) -> bytes:
    raw = base64.urlsafe_b64decode(key + "=" * (-len(key) % 4))
    if len(raw) != 32:
        raise ValueError("share key must be 32 bytes (base64url)")
    return raw


def _zip_knowledge() -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for name in knowledge.names():
            if knowledge.exists(name):
                z.writestr(name, knowledge.read(name))
        z.writestr("_manifest.json", json.dumps({"createdAt": datetime.now().astimezone().isoformat(timespec="seconds"),
                                                 "files": [n for n in knowledge.names() if knowledge.exists(n)]}))
    return buf.getvalue()


def encrypt(data: bytes, key: str) -> bytes:
    nonce = os.urandom(12)
    return MAGIC + nonce + AESGCM(_key_bytes(key)).encrypt(nonce, data, MAGIC)


def decrypt(blob: bytes, key: str) -> bytes:
    if blob[:4] != MAGIC:
        raise ValueError("not a Northstar vault file")
    return AESGCM(_key_bytes(key)).decrypt(blob[4:16], blob[16:], MAGIC)


def export(dest_dir: str, key: str | None = None) -> dict:
    """Write an encrypted copy to dest_dir. Returns the file path and the key (shown to the user once)."""
    key = key or new_key()
    d = Path(dest_dir).expanduser().resolve()
    d.mkdir(parents=True, exist_ok=True)
    out = d / "northstar-knowledge.nsvault"
    tmp = out.with_suffix(".tmp")
    tmp.write_bytes(encrypt(_zip_knowledge(), key))
    tmp.replace(out)
    return {"file": str(out), "key": key, "files": len([n for n in knowledge.names() if knowledge.exists(n)])}


def import_file(file: str, key: str, overwrite: bool = False) -> dict:
    """Restore notes from a vault file. Existing files are kept unless overwrite is set."""
    data = decrypt(Path(file).expanduser().read_bytes(), key)
    written, kept = [], []
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        for name in z.namelist():
            if name.startswith("_") or not knowledge.valid_name(name):
                continue
            if knowledge.exists(name) and knowledge.read(name).strip() and not overwrite:
                kept.append(name)
                continue
            knowledge.write(name, z.read(name).decode("utf-8", "ignore"))
            written.append(name)
    return {"written": written, "kept": kept}


def enable_sync(sync_dir: str) -> dict:
    s = load()
    s.syncDir = str(Path(sync_dir).expanduser().resolve())
    s.key = s.key or new_key()
    _save(s)
    res = sync()
    return {**res, "key": s.key}


def disable_sync(delete_copy: bool = True) -> dict:
    s = load()
    removed = False
    if delete_copy and s.syncDir:
        f = Path(s.syncDir) / "northstar-knowledge.nsvault"
        if f.exists():
            f.unlink()
            removed = True
    _save(VaultSettings())
    return {"ok": True, "removedCopy": removed}


def sync() -> dict:
    """Re-encrypt into the sync folder (after the overnight pass, or on demand). No-op when sync is off."""
    s = load()
    if not s.syncDir or not s.key:
        return {"synced": False}
    res = export(s.syncDir, s.key)
    s.lastSyncAt = datetime.now().astimezone().isoformat(timespec="seconds")
    _save(s)
    return {"synced": True, "file": res["file"], "at": s.lastSyncAt}


def status() -> dict:
    s = load()
    return {"sync": bool(s.syncDir and s.key), "syncDir": s.syncDir, "lastSyncAt": s.lastSyncAt}
