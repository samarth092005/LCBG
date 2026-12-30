"""Dual-mode SAP read-only adapter layer (onprem_s21 | public_cloud | excel_fallback).

Keeps the 9-step TradeDesk pipeline, DB schema, rules, and UI unchanged by
normalising connector status/pull calls behind a single read-only interface.
All live SAP adapters remain strictly GET-only and disabled by default.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Protocol

import yaml

from lcbg_engine.connectors.s21.config import (
    DEFAULT_YAML as DEFAULT_S21_YAML,
    S21ConfigError,
    _truthy,
    load_settings as load_s21_settings,
)
from lcbg_engine.connectors.s21.extract import pull_all as pull_s21_all

REPO_ROOT = Path(__file__).resolve().parents[4]
DEFAULT_PUBLIC_CLOUD_YAML = REPO_ROOT / "config" / "public_cloud_connection.yaml"

SUPPORTED_EDITIONS = ("onprem_s21", "public_cloud", "excel_fallback")


class SapAdapterError(ValueError):
    """Raised when an adapter is misconfigured, disabled, or given an unsupported edition."""


class SapAdapter(Protocol):
    edition: str

    def status(self) -> Dict[str, Any]:
        """Return safe, redacted status info (never includes secrets)."""

    def pull(
        self,
        out_dir: str | Path,
        *,
        since: Optional[str] = None,
        only: Optional[List[str]] = None,
        max_rows: Optional[int] = None,
        dry_run: bool = False,
        as_of: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Pull read-only data into ``out_dir`` as pipeline-compatible CSV/Excel files."""


class OnPremS21Adapter:
    """Adapter wrapping the existing strictly GET-only SAP S21 TRM connector."""

    edition = "onprem_s21"

    def __init__(self, config_path: Optional[str | Path] = None, env: Optional[Dict[str, str]] = None) -> None:
        self._config_path = config_path or DEFAULT_S21_YAML
        self._env = env

    def status(self) -> Dict[str, Any]:
        try:
            st = load_s21_settings(self._config_path, env=self._env)
            return {
                "edition": self.edition,
                "mode": "read_only_get",
                "configured": True,
                "enabled": st.enabled,
                "read_only_ack": st.read_only_ack,
                "settings": st.redacted(),
            }
        except S21ConfigError as exc:
            return {
                "edition": self.edition,
                "mode": "read_only_get",
                "configured": False,
                "enabled": False,
                "error": str(exc),
            }

    def pull(
        self,
        out_dir: str | Path,
        *,
        since: Optional[str] = None,
        only: Optional[List[str]] = None,
        max_rows: Optional[int] = None,
        dry_run: bool = False,
        as_of: Optional[str] = None,
    ) -> Dict[str, Any]:
        st = load_s21_settings(self._config_path, env=self._env)
        summary = pull_s21_all(
            st,
            out_dir,
            since=since,
            only=only,
            max_rows=max_rows,
            dry_run=dry_run,
            as_of=as_of,
        )
        return {"edition": self.edition, "read_only": True, "summary": summary}


@dataclass
class PublicCloudSettings:
    enabled: bool
    read_only_ack: bool
    base_url: str
    comm_arrangement: str
    username: str
    password: str
    reference_app: str
    scope_items: List[str]
    odata_version: str
    company_codes: List[str]
    datasets: Dict[str, Dict[str, Any]]

    def has_unconfirmed_placeholders(self) -> List[str]:
        placeholders: List[str] = []
        for name, ds in self.datasets.items():
            for key in ("service", "entity_set"):
                val = str(ds.get(key) or "")
                if not val or "CONFIRM_WITH_CLIENT" in val.upper():
                    placeholders.append(f"{name}.{key}={val or '<empty>'}")
        return placeholders

    def redacted(self) -> Dict[str, Any]:
        return {
            "enabled": self.enabled,
            "read_only_ack": self.read_only_ack,
            "base_url": self.base_url,
            "comm_arrangement": self.comm_arrangement,
            "username": self.username,
            "password": "***" if self.password else "",
            "reference_app": self.reference_app,
            "scope_items": self.scope_items,
            "odata_version": self.odata_version,
            "company_codes": self.company_codes,
            "datasets": sorted(self.datasets),
            "unconfirmed_placeholders": self.has_unconfirmed_placeholders(),
        }


def load_public_cloud_settings(
    yaml_path: Optional[str | Path] = None,
    env: Optional[Dict[str, str]] = None,
) -> PublicCloudSettings:
    env_map = dict(os.environ if env is None else env)
    path = Path(yaml_path or env_map.get("SAP_PUBLIC_CLOUD_CONFIG") or DEFAULT_PUBLIC_CLOUD_YAML)
    if not path.exists():
        raise SapAdapterError(f"Public Cloud config file not found: {path}")
    cfg = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    system = cfg.get("system") or {}
    datasets = {str(k): dict(v or {}) for k, v in (cfg.get("datasets") or {}).items()}
    return PublicCloudSettings(
        enabled=_truthy(env_map.get("SAP_PUBLIC_CLOUD_ENABLED")),
        read_only_ack=_truthy(env_map.get("SAP_PUBLIC_CLOUD_READ_ONLY_ACK")),
        base_url=str(env_map.get("SAP_PUBLIC_CLOUD_BASE_URL") or "").rstrip("/"),
        comm_arrangement=str(env_map.get("SAP_PUBLIC_CLOUD_COMM_ARRANGEMENT") or ""),
        username=str(env_map.get("SAP_PUBLIC_CLOUD_USER") or ""),
        password=str(env_map.get("SAP_PUBLIC_CLOUD_PASSWORD") or ""),
        reference_app=str(system.get("reference_app") or "FTRTLC00"),
        scope_items=[str(x) for x in (system.get("scope_items") or ["49D", "2NZ"])],
        odata_version=str(system.get("odata_version") or "v4").lower(),
        company_codes=[str(x) for x in (system.get("company_codes") or [])],
        datasets=datasets,
    )


class PublicCloudAdapter:
    """Read-only adapter scaffold for SAP S/4HANA Cloud Public Edition (FTRTLC00 / 49D / 2NZ).

    Refuses to run live calls until enabled, acknowledged read-only, and all
    ``CONFIRM_WITH_CLIENT`` API placeholders are replaced with verified tenant APIs.
    """

    edition = "public_cloud"

    def __init__(self, config_path: Optional[str | Path] = None, env: Optional[Dict[str, str]] = None) -> None:
        self._config_path = config_path or DEFAULT_PUBLIC_CLOUD_YAML
        self._env = env

    def status(self) -> Dict[str, Any]:
        st = load_public_cloud_settings(self._config_path, env=self._env)
        return {
            "edition": self.edition,
            "mode": "read_only_released_api",
            "configured": len(st.has_unconfirmed_placeholders()) == 0,
            "enabled": st.enabled,
            "read_only_ack": st.read_only_ack,
            "settings": st.redacted(),
        }

    def pull(
        self,
        out_dir: str | Path,
        *,
        since: Optional[str] = None,
        only: Optional[List[str]] = None,
        max_rows: Optional[int] = None,
        dry_run: bool = False,
        as_of: Optional[str] = None,
    ) -> Dict[str, Any]:
        st = load_public_cloud_settings(self._config_path, env=self._env)
        selected = [d for d in (only or list(st.datasets.keys())) if d in st.datasets]
        if dry_run:
            requests = []
            for name in selected:
                ds = st.datasets[name]
                requests.append(
                    {
                        "dataset": name,
                        "method": "GET",
                        "service": ds.get("service"),
                        "entity_set": ds.get("entity_set"),
                        "since": since,
                        "max_rows": max_rows,
                        "out_dir": str(out_dir),
                        "as_of": as_of,
                    }
                )
            return {
                "edition": self.edition,
                "read_only": True,
                "dry_run": True,
                "unconfirmed_placeholders": st.has_unconfirmed_placeholders(),
                "planned_requests": requests,
            }

        if not st.enabled:
            raise SapAdapterError(
                "Public Cloud adapter is disabled (set SAP_PUBLIC_CLOUD_ENABLED=true after Week-1 discovery)."
            )
        if not st.read_only_ack:
            raise SapAdapterError(
                "Set SAP_PUBLIC_CLOUD_READ_ONLY_ACK=true to confirm the communication user is display-only."
            )
        placeholders = st.has_unconfirmed_placeholders()
        if placeholders:
            raise SapAdapterError(
                "Unconfirmed Public Cloud API placeholders remain in config/public_cloud_connection.yaml: "
                + ", ".join(placeholders)
            )
        if not st.base_url.lower().startswith("https://"):
            raise SapAdapterError("SAP_PUBLIC_CLOUD_BASE_URL must use https://.")
        if not st.username or not st.password:
            raise SapAdapterError("SAP_PUBLIC_CLOUD_USER / SAP_PUBLIC_CLOUD_PASSWORD are empty.")

        raise SapAdapterError(
            "Public Cloud live HTTP execution requires verified tenant OData v4 metadata & communication arrangement "
            "mapping. Use --dry-run during discovery or switch SAP_EDITION=excel_fallback."
        )


class ExcelFallbackAdapter:
    """Fallback adapter reading already-exported CSV/XLSX files from the local inbox directory."""

    edition = "excel_fallback"

    def __init__(self, inbox_dir: str | Path = "./data/inbox/sap") -> None:
        self._inbox_dir = Path(inbox_dir)

    def _list_files(self, directory: Path) -> List[str]:
        if not directory.exists():
            return []
        return sorted(
            p.name
            for p in directory.iterdir()
            if p.is_file() and p.suffix.lower() in {".csv", ".xlsx", ".xls"}
        )

    def status(self) -> Dict[str, Any]:
        files = self._list_files(self._inbox_dir)
        return {
            "edition": self.edition,
            "mode": "local_file_inbox",
            "configured": True,
            "enabled": True,
            "read_only_ack": True,
            "inbox_dir": str(self._inbox_dir),
            "file_count": len(files),
            "files": files,
        }

    def pull(
        self,
        out_dir: str | Path,
        *,
        since: Optional[str] = None,
        only: Optional[List[str]] = None,
        max_rows: Optional[int] = None,
        dry_run: bool = False,
        as_of: Optional[str] = None,
    ) -> Dict[str, Any]:
        target = Path(out_dir) if out_dir else self._inbox_dir
        files = self._list_files(target)
        return {
            "edition": self.edition,
            "read_only": True,
            "dry_run": dry_run,
            "inbox_dir": str(target),
            "file_count": len(files),
            "files": files,
        }


def resolve_edition(edition: Optional[str] = None, env: Optional[Dict[str, str]] = None) -> str:
    env_map = dict(os.environ if env is None else env)
    raw = str(edition or env_map.get("SAP_EDITION") or "onprem_s21").strip().lower()
    if raw not in SUPPORTED_EDITIONS:
        raise SapAdapterError(f"Unsupported SAP_EDITION '{raw}'. Expected one of: {', '.join(SUPPORTED_EDITIONS)}.")
    return raw


def get_sap_adapter(
    edition: Optional[str] = None,
    *,
    config_path: Optional[str | Path] = None,
    inbox_dir: str | Path = "./data/inbox/sap",
    env: Optional[Dict[str, str]] = None,
) -> SapAdapter:
    resolved = resolve_edition(edition, env=env)
    if resolved == "onprem_s21":
        return OnPremS21Adapter(config_path=config_path, env=env)
    if resolved == "public_cloud":
        return PublicCloudAdapter(config_path=config_path, env=env)
    return ExcelFallbackAdapter(inbox_dir=inbox_dir)
