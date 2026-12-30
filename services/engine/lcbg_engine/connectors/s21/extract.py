"""Pull S21 datasets and write them as CSV files the existing Excel/CSV loader already reads.

Design: the pipeline does not need a second code path. S21 rows are mapped to our column
names and written with the first synonym from config/sap_columns.yaml as header, so
``ExcelSapLoader`` picks them up exactly like a manual SAP export.
"""

from __future__ import annotations

import csv
import json
import re
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from lcbg_engine.connectors.s21.client import S21ReadOnlyClient
from lcbg_engine.connectors.s21.config import Dataset, S21Settings
from lcbg_engine.extract.excel_loader import load_column_config

# our dataset name -> section name in sap_columns.yaml / DEFAULT maps
LOADER_SECTION = {"deals": "deals", "flows": "flows", "postings": "postings", "partners": "partners",
                  "po_links": "po", "so_links": "so", "fx_rates": "fx"}

_V2_DATE = re.compile(r"^/Date\((-?\d+)([+-]\d+)?\)/$")


def normalise_value(v: Any) -> Any:
    """Convert OData v2 '/Date(ms)/' to YYYY-MM-DD, booleans to X/blank, None to ''."""
    if v is None:
        return ""
    if isinstance(v, bool):
        return "X" if v else ""
    if isinstance(v, str):
        m = _V2_DATE.match(v.strip())
        if m:
            return datetime.fromtimestamp(int(m.group(1)) / 1000, tz=timezone.utc).date().isoformat()
        if re.match(r"^\d{4}-\d{2}-\d{2}T", v):
            return v[:10]
    return v


def header_for(dataset: str, our_col: str, col_cfg: Dict[str, Dict[str, List[str]]]) -> str:
    section = LOADER_SECTION.get(dataset)
    syns = (col_cfg.get(section) or {}).get(our_col) if section else None
    return syns[0] if syns else our_col


def map_rows(ds: Dataset, rows: List[Dict[str, Any]], col_cfg: Dict[str, Dict[str, List[str]]]) -> tuple[List[str], List[Dict[str, Any]]]:
    headers = [header_for(ds.name, our, col_cfg) for our in ds.fields.values()]
    out: List[Dict[str, Any]] = []
    for r in rows:
        rec: Dict[str, Any] = {}
        for sap_field, our in ds.fields.items():
            rec[header_for(ds.name, our, col_cfg)] = normalise_value(r.get(sap_field))
        out.append(rec)
    return headers, out


def pull_all(
    settings: S21Settings,
    out_dir: str | Path,
    since: Optional[str] = None,
    only: Optional[List[str]] = None,
    max_rows: Optional[int] = None,
    dry_run: bool = False,
    client: Optional[S21ReadOnlyClient] = None,
    stamp: Optional[str] = None,
    as_of: Optional[str] = None,
) -> Dict[str, Any]:
    """Read every configured dataset and write CSV files. Returns a run summary."""
    out = Path(out_dir)
    stamp = stamp or date.today().strftime("%Y%m%d")
    names = only or list(settings.datasets)
    summary: Dict[str, Any] = {"since": since, "dry_run": dry_run, "datasets": {}}

    if dry_run:
        # No network call at all: show what would be requested.
        for n in names:
            ds = settings.datasets[n]
            summary["datasets"][n] = {
                "url": f"{settings.base_url or '<S21_BASE_URL>'}/{ds.service}/{ds.entity_set}",
                "select": list(ds.fields.keys()),
                "filter": _dry_filter(settings, ds, since),
                "output": f"{ds.output_prefix}_s21_{stamp}.csv",
            }
        return summary

    cli = client or S21ReadOnlyClient(settings)
    col_cfg = load_column_config()
    out.mkdir(parents=True, exist_ok=True)
    for n in names:
        ds = settings.datasets.get(n)
        if ds is None:
            summary["datasets"][n] = {"status": "SKIPPED", "reason": "dataset not configured"}
            continue
        try:
            rows = list(cli.iter_rows(ds, since=since, max_rows=max_rows, as_of=as_of))
        except Exception as e:  # noqa: BLE001 — optional datasets may not exist yet
            if ds.optional:
                summary["datasets"][n] = {"status": "SKIPPED", "reason": str(e)[:200]}
                continue
            raise
        headers, mapped = map_rows(ds, rows, col_cfg)
        path = out / f"{ds.output_prefix}_s21_{stamp}.csv"
        with path.open("w", newline="", encoding="utf-8") as f:
            w = csv.DictWriter(f, fieldnames=headers)
            w.writeheader()
            w.writerows(mapped)
        summary["datasets"][n] = {"status": "OK", "rows": len(mapped), "file": path.name}

    (out / f"s21_pull_{stamp}.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    return summary


def _dry_filter(settings: S21Settings, ds: Dataset, since: Optional[str]) -> Optional[str]:
    parts = []
    if ds.company_code_field and settings.company_codes:
        parts.append("(" + " or ".join(f"{ds.company_code_field} eq '{c}'" for c in settings.company_codes) + ")")
    if ds.product_type_field and settings.all_product_types():
        parts.append("(" + " or ".join(f"{ds.product_type_field} eq '{p}'" for p in settings.all_product_types()) + ")")
    if since and ds.delta_field:
        parts.append(f"{ds.delta_field} ge {since}")
    return " and ".join(parts) or None
