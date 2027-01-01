"""P1 (DAT-01, DAT-02, DAT-03, DAT-07): Curated 100-scenario dataset generator.

Reads `config/demo_scenarios.yaml` (S001-S100) and produces deterministic
instruments where lifecycle `status` is strictly separated from `attention_flag`
warnings, every deal carries `source_mode="MOCK"`, and each scenario can emit
readable plain-text PDFs (no ASCII85 compression).

The legacy 216-deal random generator remains available behind `DEMO_DATA=legacy`.
"""

from __future__ import annotations

import os
from datetime import date, timedelta
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path
from typing import Any, Dict, List, Optional

import yaml

# Canonical FX defaults used solely for MOCK scenario INR conversion
_MOCK_FX_INR: Dict[str, Decimal] = {
    "INR": Decimal("1"),
    "USD": Decimal("84.50"),
    "EUR": Decimal("91.80"),
    "GBP": Decimal("107.20"),
    "JPY": Decimal("0.56"),
    "AED": Decimal("23.01"),
}

_STATUS_NORMALISE: Dict[str, str] = {
    "requested": "REQUESTED",
    "in approval": "IN_APPROVAL",
    "approved - create in sap": "APPROVED_CREATE_IN_SAP",
    "imported - checking": "IMPORTED_CHECKING",
    "issued - awaiting advice": "ISSUED_AWAITING_ADVICE",
    "active": "ACTIVE",
    "amended": "AMENDED",
    "extended": "EXTENDED",
    "reduced": "REDUCED",
    "utilised": "UTILISED",
    "invoked": "INVOKED",
    "released": "RELEASED",
    "expired": "EXPIRED",
    "closed": "CLOSED",
    "on hold": "ON_HOLD",
}

_DISALLOWED_WARNING_STATUSES = {
    "EXPIRING_SOON",
    "PAYMENT_DUE",
    "OVERDUE",
    "OVERDUE_FOR_CLOSURE",
}


def find_scenarios_yaml(path: Optional[str | Path] = None) -> Path:
    if path:
        p = Path(path)
        if p.exists():
            return p
    candidates = [
        Path(__file__).resolve().parents[4] / "config" / "demo_scenarios.yaml",
        Path(__file__).resolve().parents[3] / "config" / "demo_scenarios.yaml",
        Path.cwd() / "config" / "demo_scenarios.yaml",
    ]
    for c in candidates:
        if c.exists():
            return c
    raise FileNotFoundError("config/demo_scenarios.yaml not found")


def load_scenarios(path: Optional[str | Path] = None) -> List[Dict[str, Any]]:
    yaml_path = find_scenarios_yaml(path)
    raw = yaml.safe_load(yaml_path.read_text(encoding="utf-8")) or {}
    scenarios = raw.get("scenarios") or []
    return [dict(s) for s in scenarios]


def normalise_status(raw_status: str) -> str:
    key = " ".join(str(raw_status or "").strip().lower().split())
    mapped = _STATUS_NORMALISE.get(key)
    if mapped:
        return mapped
    upper = key.replace(" ", "_").replace("-", "_").upper()
    if upper in _DISALLOWED_WARNING_STATUSES:
        raise ValueError(f"Warning '{raw_status}' must be stored as attention_flag, not status (DAT-02).")
    return upper or "ACTIVE"


def _to_inr(amount: Decimal, currency: str) -> Decimal:
    rate = _MOCK_FX_INR.get(currency.upper(), Decimal("1"))
    return (amount * rate).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def generate_curated_scenarios(
    as_of: date = date(2027, 3, 24),
    yaml_path: Optional[str | Path] = None,
) -> Dict[str, Any]:
    """Generate the exact S001-S100 curated scenario dataset."""
    scenarios = load_scenarios(yaml_path)
    instruments: List[Dict[str, Any]] = []

    for idx, sc in enumerate(scenarios, start=1):
        sid = str(sc.get("id") or f"S{idx:03d}")
        currency = str(sc.get("currency") or "INR").upper()
        amount = Decimal(str(sc.get("amount") or 0)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        amount_inr = _to_inr(amount, currency)
        start_offset = int(sc.get("start_offset_days") or 0)
        expiry_offset = int(sc.get("expiry_offset_days") or 90)
        claim_offset = sc.get("claim_expiry_offset_days")

        start_date = as_of + timedelta(days=start_offset)
        end_date = as_of + timedelta(days=expiry_offset)
        claim_expiry_date = (as_of + timedelta(days=int(claim_offset))) if claim_offset is not None else None

        kind = str(sc.get("kind") or "IMPORT_LC").upper()
        direction = "RECEIVED" if kind in ("RECEIVED_BG", "EXPORT_LC") else "ISSUED"
        status = normalise_status(str(sc.get("status") or "Active"))
        attention_flag = str(sc.get("attention_flag") or "").strip()

        instruments.append({
            "id": idx,
            "scenario_id": sid,
            "group": int(sc.get("group") or 0),
            "group_name": str(sc.get("group_name") or ""),
            "uc": str(sc.get("uc") or ""),
            "company_code": "1000",
            "deal_no": f"SC-{sid}",
            "kind": kind,
            "direction": direction,
            "bank_short": str(sc.get("bank") or "SBI").upper(),
            "bank_ref_no": sc.get("bank_ref") or None,
            "counterparty_name": str(sc.get("counterparty") or "Unknown Counterparty"),
            "currency": currency,
            "amount": float(amount),
            "amount_inr": float(amount_inr),
            "start_date": start_date.isoformat(),
            "end_date": end_date.isoformat(),
            "claim_expiry_date": claim_expiry_date.isoformat() if claim_expiry_date else None,
            "status": status,
            "attention_flag": attention_flag,
            "rules": str(sc.get("rules") or "").strip().split() if sc.get("rules") else [],
            "docs_correct": str(sc.get("docs_correct") or ""),
            "docs_wrong": str(sc.get("docs_wrong") or ""),
            "open_item": str(sc.get("open_item") or ""),
            "owner": str(sc.get("owner") or ""),
            "demo_point": str(sc.get("demo_point") or ""),
            "next_status": normalise_status(str(sc.get("next_status"))) if sc.get("next_status") else None,
            "source_mode": "MOCK",
            "source": "SCENARIO_YAML",
            "as_of": as_of.isoformat(),
        })

    return {
        "as_of": as_of.isoformat(),
        "mode": "curated_100",
        "count": len(instruments),
        "instruments": instruments,
    }


def _pdf_escape(text: str) -> str:
    return text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def build_plain_text_pdf(title: str, lines: List[str]) -> bytes:
    """DAT-03: Minimal uncompressed text-layer PDF (zero ASCII85/Flate encoding).

    Guaranteed readable by both simple byte scanners and PDF text extractors.
    """
    stream_lines = ["BT", "/F1 11 Tf", "50 760 Td", f"({_pdf_escape(title)}) Tj", "0 -22 Td"]
    for line in lines:
        stream_lines.append(f"({_pdf_escape(line)}) Tj")
        stream_lines.append("0 -16 Td")
    stream_lines.append("ET")
    stream_data = "\n".join(stream_lines).encode("latin-1", errors="replace")

    objs = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n",
        f"4 0 obj\n<< /Length {len(stream_data)} >>\nstream\n".encode("ascii") + stream_data + b"\nendstream\nendobj\n",
        b"5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    ]

    out = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for obj in objs:
        offsets.append(len(out))
        out.extend(obj)

    xref_pos = len(out)
    out.extend(f"xref\n0 {len(offsets)}\n".encode("ascii"))
    out.extend(b"0000000000 65535 f \n")
    for off in offsets[1:]:
        out.extend(f"{off:010d} 00000 n \n".encode("ascii"))
    out.extend(
        f"trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("ascii")
    )
    return bytes(out)


def is_legacy_demo_mode() -> bool:
    return os.environ.get("DEMO_DATA", "").strip().lower() == "legacy"
