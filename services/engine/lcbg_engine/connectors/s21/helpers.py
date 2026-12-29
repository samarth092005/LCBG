"""P2 — S21 parameterized OData URL builder & field-availability report (read-only)."""

from __future__ import annotations

from datetime import date
from typing import Any, Dict, List


def build_parameterized_entity_url(
    base_url: str,
    service: str,
    entity_set: str,
    params: Dict[str, Any],
    *,
    sap_client: str = "200",
    results_nav: str = "Results",
) -> str:
    """Build a read-only SAP Gateway OData V2 URL for parameterized CDS views (e.g. P_KeyDate)."""
    clean_base = base_url.rstrip("/")
    # Avoid duplicating /sap/opu/odata/sap when base_url already includes the OData root path.
    if "/sap/opu/odata/" in clean_base.lower():
        service_root = clean_base
    else:
        service_root = f"{clean_base}/sap/opu/odata/sap"
    formatted = []
    for k, v in params.items():
        if isinstance(v, date):
            formatted.append(f"{k}=datetime'{v.isoformat()}T00:00:00'")
        elif isinstance(v, bool):
            formatted.append(f"{k}={'true' if v else 'false'}")
        else:
            formatted.append(f"{k}='{v}'")
    param_str = ",".join(formatted)
    return f"{service_root}/{service}/{entity_set}({param_str})/{results_nav}?sap-client={sap_client}&$format=json"


def build_field_availability_report(
    rows: List[Dict[str, Any]],
    mapped_fields: List[str],
) -> Dict[str, Dict[str, Any]]:
    """Summarize each mapped S21 field as present / empty / missing across fetched rows."""
    total = len(rows)
    report: Dict[str, Dict[str, Any]] = {}
    for field in mapped_fields:
        if total == 0:
            report[field] = {"status": "NO_ROWS", "present": 0, "empty": 0, "missing": 0, "coverage_pct": 0.0}
            continue
        present = 0
        empty = 0
        missing = 0
        for r in rows:
            if field not in r:
                missing += 1
            elif r[field] is None or str(r[field]).strip() == "":
                empty += 1
            else:
                present += 1
        status = "PRESENT" if present == total else ("MISSING" if missing == total else "PARTIAL")
        report[field] = {
            "status": status,
            "present": present,
            "empty": empty,
            "missing": missing,
            "coverage_pct": round((present / total) * 100.0, 1),
        }
    return report
