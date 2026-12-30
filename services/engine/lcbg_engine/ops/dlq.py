"""Lightweight persistent Dead-Letter Queue (DLQ) for failed background jobs.

Tracks failed ``sap-pull``, ``email-intake``, and ``ocr-extract`` jobs so failures
never disappear silently. Jobs transition ``RETRYING -> DEAD_LETTER -> RESOLVED``.
"""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

DEFAULT_DLQ_PATH = Path("./data/intake_queue/dlq.json")


def _load_entries(path: Path) -> List[Dict[str, Any]]:
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except Exception:
        return []


def _save_entries(path: Path, entries: List[Dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(entries, indent=2), encoding="utf-8")


def _job_id(job_type: str, source_ref: str) -> str:
    digest = hashlib.sha256(f"{job_type}:{source_ref}".encode("utf-8")).hexdigest()[:12]
    return f"dlq-{digest}"


def record_job_failure(
    job_type: str,
    source_ref: str,
    error_message: str,
    *,
    max_attempts: int = 3,
    dlq_path: str | Path = DEFAULT_DLQ_PATH,
) -> Dict[str, Any]:
    path = Path(dlq_path)
    entries = _load_entries(path)
    jid = _job_id(job_type, source_ref)
    now = datetime.now(timezone.utc).isoformat()

    for entry in entries:
        if entry.get("job_id") == jid and entry.get("status") != "RESOLVED":
            entry["attempt_count"] = int(entry.get("attempt_count", 1)) + 1
            entry["error_message"] = str(error_message)
            entry["last_attempt_at"] = now
            entry["status"] = "DEAD_LETTER" if entry["attempt_count"] >= int(entry.get("max_attempts", max_attempts)) else "RETRYING"
            _save_entries(path, entries)
            return entry

    status = "DEAD_LETTER" if max_attempts <= 1 else "RETRYING"
    new_entry = {
        "job_id": jid,
        "job_type": str(job_type),
        "source_ref": str(source_ref),
        "error_message": str(error_message),
        "attempt_count": 1,
        "max_attempts": int(max_attempts),
        "status": status,
        "first_failed_at": now,
        "last_attempt_at": now,
        "resolved_at": None,
    }
    entries.append(new_entry)
    _save_entries(path, entries)
    return new_entry


def list_dlq(
    *,
    status: Optional[str] = None,
    dlq_path: str | Path = DEFAULT_DLQ_PATH,
) -> List[Dict[str, Any]]:
    entries = _load_entries(Path(dlq_path))
    if status:
        want = status.strip().upper()
        return [e for e in entries if str(e.get("status") or "").upper() == want]
    return entries


def retry_dlq_job(job_id: str, *, dlq_path: str | Path = DEFAULT_DLQ_PATH) -> Optional[Dict[str, Any]]:
    path = Path(dlq_path)
    entries = _load_entries(path)
    now = datetime.now(timezone.utc).isoformat()
    for entry in entries:
        if entry.get("job_id") == job_id:
            entry["status"] = "RETRYING"
            entry["last_attempt_at"] = now
            _save_entries(path, entries)
            return entry
    return None


def mark_dlq_resolved(job_id: str, *, dlq_path: str | Path = DEFAULT_DLQ_PATH) -> Optional[Dict[str, Any]]:
    path = Path(dlq_path)
    entries = _load_entries(path)
    now = datetime.now(timezone.utc).isoformat()
    for entry in entries:
        if entry.get("job_id") == job_id:
            entry["status"] = "RESOLVED"
            entry["resolved_at"] = now
            _save_entries(path, entries)
            return entry
    return None
