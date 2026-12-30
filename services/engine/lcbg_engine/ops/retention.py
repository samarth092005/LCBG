"""Dry-run data retention & archival policy checker (never deletes files)."""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

import yaml

REPO_ROOT = Path(__file__).resolve().parents[4]
DEFAULT_RETENTION_YAML = REPO_ROOT / "config" / "retention.yaml"

DEFAULT_POLICY: Dict[str, int] = {
    "audit_event_log_years": 8,
    "uploaded_docs_years": 8,
    "email_intake_queue_days": 90,
    "dlq_resolved_days": 30,
}


def load_retention_policy(yaml_path: Optional[str | Path] = None) -> Dict[str, int]:
    path = Path(yaml_path or DEFAULT_RETENTION_YAML)
    policy = dict(DEFAULT_POLICY)
    if path.exists():
        data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        if isinstance(data, dict):
            for k in DEFAULT_POLICY:
                if k in data:
                    policy[k] = int(data[k])
    return policy


def _parse_iso(ts: Optional[str]) -> Optional[datetime]:
    if not ts:
        return None
    try:
        dt = datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def check_retention(
    *,
    queue_dir: str | Path = "./data/intake_queue",
    yaml_path: Optional[str | Path] = None,
    now: Optional[datetime] = None,
) -> Dict[str, Any]:
    """Report archival candidates strictly in dry-run mode (zero deletions)."""
    policy = load_retention_policy(yaml_path)
    ref_now = now or datetime.now(timezone.utc)
    qdir = Path(queue_dir)

    queue_cutoff = ref_now - timedelta(days=policy["email_intake_queue_days"])
    dlq_cutoff = ref_now - timedelta(days=policy["dlq_resolved_days"])

    old_intake: List[str] = []
    queue_path = qdir / "review_queue.json"
    if queue_path.exists():
        for item in json.loads(queue_path.read_text(encoding="utf-8")):
            ts = _parse_iso(item.get("ingested_at"))
            if ts and ts < queue_cutoff:
                old_intake.append(str(item.get("item_id") or item.get("filename")))

    old_dlq: List[str] = []
    dlq_path = qdir / "dlq.json"
    if dlq_path.exists():
        for entry in json.loads(dlq_path.read_text(encoding="utf-8")):
            if str(entry.get("status") or "").upper() != "RESOLVED":
                continue
            ts = _parse_iso(entry.get("resolved_at"))
            if ts and ts < dlq_cutoff:
                old_dlq.append(str(entry.get("job_id")))

    return {
        "dry_run": True,
        "policy": policy,
        "checked_at": ref_now.isoformat(),
        "candidates": {
            "email_intake_queue": old_intake,
            "dlq_resolved": old_dlq,
        },
        "note": "Dry-run report only. Audit event_log and uploaded docs are never auto-deleted.",
    }
