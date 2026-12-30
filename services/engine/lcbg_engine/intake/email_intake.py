"""Optional email & watched-folder intake pipeline (OFF by default).

Picks up bank advice, LC/BG PDFs, and related attachments from a watched folder
(or configured IMAP/Graph provider once enabled), performs SHA-256 deduplication,
enforces extension & size allow-lists, and stages items into a human review queue.

Safety guarantee: This module NEVER auto-commits records to the database or SAP.
Every accepted file is queued with ``status="NEEDS_HUMAN_REVIEW"``.
"""

from __future__ import annotations

import hashlib
import json
import os
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

ALLOWED_EXTENSIONS = {".pdf", ".png", ".jpg", ".jpeg", ".eml", ".txt", ".xlsx", ".csv"}
MAX_FILE_BYTES = 20 * 1024 * 1024  # 20 MB (matches API upload limit)
SUPPORTED_PROVIDERS = ("folder", "imap", "graph")


class IntakeConfigError(ValueError):
    """Raised when email intake is disabled or misconfigured."""


def _truthy(v: Optional[str]) -> bool:
    return str(v or "").strip().lower() in {"1", "true", "yes", "y", "on"}


@dataclass
class IntakeSettings:
    enabled: bool
    provider: str
    inbox_dir: Path
    queue_dir: Path
    max_file_bytes: int = MAX_FILE_BYTES

    def redacted(self) -> Dict[str, Any]:
        return {
            "enabled": self.enabled,
            "provider": self.provider,
            "inbox_dir": str(self.inbox_dir),
            "queue_dir": str(self.queue_dir),
            "max_file_bytes": self.max_file_bytes,
            "allowed_extensions": sorted(ALLOWED_EXTENSIONS),
        }


def load_intake_settings(
    *,
    inbox_dir: Optional[str | Path] = None,
    queue_dir: Optional[str | Path] = None,
    provider: Optional[str] = None,
    env: Optional[Dict[str, str]] = None,
) -> IntakeSettings:
    env_map = dict(os.environ if env is None else env)
    prov = str(provider or env_map.get("EMAIL_INGEST_PROVIDER") or "folder").strip().lower()
    if prov not in SUPPORTED_PROVIDERS:
        raise IntakeConfigError(
            f"Unsupported EMAIL_INGEST_PROVIDER '{prov}'. Expected one of: {', '.join(SUPPORTED_PROVIDERS)}."
        )
    return IntakeSettings(
        enabled=_truthy(env_map.get("EMAIL_INGEST_ENABLED")),
        provider=prov,
        inbox_dir=Path(inbox_dir or env_map.get("EMAIL_INGEST_DIR") or "./data/inbox/email"),
        queue_dir=Path(queue_dir or env_map.get("EMAIL_INGEST_QUEUE_DIR") or "./data/intake_queue"),
    )


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _load_json_list(path: Path) -> List[Dict[str, Any]]:
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except Exception:
        return []


def _load_manifest(path: Path) -> Dict[str, Dict[str, Any]]:
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


@dataclass
class IntakeItem:
    item_id: str
    filename: str
    source_path: str
    extension: str
    size_bytes: int
    sha256: str
    source: str
    status: str
    auto_committed: bool
    ingested_at: str
    note: str


def run_email_intake(
    settings: IntakeSettings,
    *,
    dry_run: bool = False,
    allow_disabled_dry_run: bool = True,
) -> Dict[str, Any]:
    """Scan inbox and stage valid, deduplicated files into ``review_queue.json``."""
    if not settings.enabled and not (dry_run and allow_disabled_dry_run):
        raise IntakeConfigError(
            "Email intake is disabled (set EMAIL_INGEST_ENABLED=true in .env to run)."
        )

    if settings.provider in {"imap", "graph"}:
        if dry_run:
            return {
                "provider": settings.provider,
                "enabled": settings.enabled,
                "dry_run": True,
                "queued": [],
                "duplicates": [],
                "rejected": [],
                "note": (
                    f"{settings.provider.upper()} adapter is a stub pending client credentials "
                    "(IMAP_HOST/USER/PASSWORD or GRAPH_TENANT_ID/CLIENT_ID/MAILBOX). "
                    "Use provider='folder' for local drop-folder testing."
                ),
            }
        raise IntakeConfigError(
            f"Provider '{settings.provider}' requires live mailbox credentials and Week-1 security approval. "
            "Use provider='folder' until configured."
        )

    manifest_path = settings.queue_dir / "manifest.json"
    queue_path = settings.queue_dir / "review_queue.json"
    manifest = _load_manifest(manifest_path)
    queue = _load_json_list(queue_path)

    queued: List[Dict[str, Any]] = []
    duplicates: List[Dict[str, Any]] = []
    rejected: List[Dict[str, Any]] = []

    if not settings.inbox_dir.exists():
        return {
            "provider": settings.provider,
            "enabled": settings.enabled,
            "dry_run": dry_run,
            "inbox_dir": str(settings.inbox_dir),
            "queued": queued,
            "duplicates": duplicates,
            "rejected": rejected,
            "note": "Inbox directory does not exist yet.",
        }

    now = datetime.now(timezone.utc).isoformat()
    for p in sorted(settings.inbox_dir.iterdir()):
        if not p.is_file():
            continue
        ext = p.suffix.lower()
        size = p.stat().st_size
        if ext not in ALLOWED_EXTENSIONS:
            rejected.append({"filename": p.name, "reason": f"disallowed_extension:{ext or '<none>'}"})
            continue
        if size == 0:
            rejected.append({"filename": p.name, "reason": "empty_file"})
            continue
        if size > settings.max_file_bytes:
            rejected.append({"filename": p.name, "reason": f"exceeds_max_bytes:{size}"})
            continue

        digest = _sha256_file(p)
        if digest in manifest:
            duplicates.append({"filename": p.name, "sha256": digest, "first_seen": manifest[digest].get("ingested_at")})
            continue

        item = asdict(
            IntakeItem(
                item_id=f"intake-{digest[:12]}",
                filename=p.name,
                source_path=str(p),
                extension=ext,
                size_bytes=size,
                sha256=digest,
                source="EMAIL_INTAKE_FOLDER",
                status="NEEDS_HUMAN_REVIEW",
                auto_committed=False,
                ingested_at=now,
                note="Staged for OCR extraction & human verification. Not auto-committed to DB or SAP.",
            )
        )
        queued.append(item)
        if not dry_run:
            manifest[digest] = {"filename": p.name, "item_id": item["item_id"], "ingested_at": now}
            queue.append(item)

    if not dry_run:
        settings.queue_dir.mkdir(parents=True, exist_ok=True)
        manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
        queue_path.write_text(json.dumps(queue, indent=2), encoding="utf-8")

    return {
        "provider": settings.provider,
        "enabled": settings.enabled,
        "dry_run": dry_run,
        "inbox_dir": str(settings.inbox_dir),
        "queue_file": str(queue_path),
        "queued": queued,
        "duplicates": duplicates,
        "rejected": rejected,
    }
