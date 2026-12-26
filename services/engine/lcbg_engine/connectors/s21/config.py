"""Configuration for the read-only SAP S21 connector.

Two sources:
- ``config/s21_connection.yaml``  -> datasets, services, field mapping (no secrets)
- environment / ``.env``          -> URL, user, password, switches (secrets)

The connector is OFF unless S21_ENABLED=true AND S21_READ_ONLY_ACK=true.
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional

import yaml

REPO_ROOT = Path(__file__).resolve().parents[5]
DEFAULT_YAML = REPO_ROOT / "config" / "s21_connection.yaml"


class S21ConfigError(ValueError):
    """Raised when the connector is disabled or misconfigured."""


def _truthy(v: Optional[str]) -> bool:
    return str(v or "").strip().lower() in {"1", "true", "yes", "y", "on"}


@dataclass
class Dataset:
    name: str
    service: str
    entity_set: str
    output_prefix: str
    fields: Dict[str, str]
    delta_field: Optional[str] = None
    company_code_field: Optional[str] = None
    product_type_field: Optional[str] = None
    optional: bool = False


@dataclass
class S21Settings:
    enabled: bool
    read_only_ack: bool
    base_url: str
    username: str
    password: str
    sap_client: str
    company_codes: List[str]
    odata_version: str
    page_size: int
    timeout_seconds: int
    max_retries: int
    verify_tls: bool
    ca_bundle: Optional[str]
    product_types: Dict[str, List[str]]
    datasets: Dict[str, Dataset] = field(default_factory=dict)

    # ---- safety -----------------------------------------------------------------
    def require_enabled(self) -> None:
        if not self.enabled:
            raise S21ConfigError("S21 connector is disabled (set S21_ENABLED=true in .env when approved).")
        if not self.read_only_ack:
            raise S21ConfigError(
                "Set S21_READ_ONLY_ACK=true to confirm the S21 user is a read-only technical user "
                "(display authorisations only)."
            )
        if not self.base_url:
            raise S21ConfigError("S21_BASE_URL is empty.")
        if not self.base_url.lower().startswith("https://") and not _truthy(os.getenv("S21_ALLOW_HTTP")):
            raise S21ConfigError("S21_BASE_URL must use https:// (set S21_ALLOW_HTTP=true only for a local mock).")
        if not self.username or not self.password:
            raise S21ConfigError("S21_USER / S21_PASSWORD are empty (put them in .env, never in git).")

    def all_product_types(self) -> List[str]:
        out: List[str] = []
        for v in self.product_types.values():
            out.extend(str(x) for x in (v or []))
        return out

    def redacted(self) -> Dict[str, Any]:
        """Settings safe to print or log (no password)."""
        return {
            "enabled": self.enabled,
            "read_only_ack": self.read_only_ack,
            "base_url": self.base_url,
            "username": self.username,
            "password": "***" if self.password else "",
            "sap_client": self.sap_client,
            "company_codes": self.company_codes,
            "odata_version": self.odata_version,
            "product_types": self.product_types,
            "datasets": sorted(self.datasets),
        }


def load_settings(yaml_path: Optional[str | Path] = None, env: Optional[Dict[str, str]] = None) -> S21Settings:
    env = dict(os.environ if env is None else env)
    path = Path(yaml_path or env.get("S21_CONFIG") or DEFAULT_YAML)
    if not path.exists():
        raise S21ConfigError(f"S21 config file not found: {path}")
    cfg = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    system = cfg.get("system") or {}

    datasets: Dict[str, Dataset] = {}
    for name, d in (cfg.get("datasets") or {}).items():
        if not d.get("fields"):
            raise S21ConfigError(f"Dataset '{name}' has no field mapping.")
        datasets[name] = Dataset(
            name=name,
            service=str(d["service"]),
            entity_set=str(d["entity_set"]),
            output_prefix=str(d["output_prefix"]),
            fields={str(k): str(v) for k, v in d["fields"].items()},
            delta_field=d.get("delta_field"),
            company_code_field=d.get("company_code_field"),
            product_type_field=d.get("product_type_field"),
            optional=bool(d.get("optional", False)),
        )

    return S21Settings(
        enabled=_truthy(env.get("S21_ENABLED")),
        read_only_ack=_truthy(env.get("S21_READ_ONLY_ACK")),
        base_url=str(env.get("S21_BASE_URL") or "").rstrip("/"),
        username=str(env.get("S21_USER") or ""),
        password=str(env.get("S21_PASSWORD") or ""),
        sap_client=str(env.get("S21_SAP_CLIENT") or system.get("sap_client") or ""),
        company_codes=[str(c) for c in (system.get("company_codes") or [])],
        odata_version=str(system.get("odata_version") or "v2").lower(),
        page_size=int(system.get("page_size") or 1000),
        timeout_seconds=int(system.get("timeout_seconds") or 60),
        max_retries=int(system.get("max_retries") or 2),
        verify_tls=not _truthy(env.get("S21_TLS_INSECURE")),
        ca_bundle=env.get("S21_CA_BUNDLE") or None,
        product_types={k: [str(x) for x in (v or [])] for k, v in (cfg.get("product_types") or {}).items()},
        datasets=datasets,
    )
