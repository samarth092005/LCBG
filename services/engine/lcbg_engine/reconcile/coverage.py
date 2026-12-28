"""P5 — Bank x Month coverage calendar & cross-source statement dedupe."""

from __future__ import annotations

import hashlib
from typing import Any, Dict, Iterable, List, Set, Tuple


def build_coverage_calendar(
    banks: Iterable[str],
    periods: Iterable[str],
    received_pairs: Iterable[Tuple[str, str]],
) -> List[Dict[str, Any]]:
    """Return Bank x Month grid showing RECEIVED vs MISSING statements (never silently miss a bank)."""
    seen: Set[Tuple[str, str]] = {(b.upper().strip(), p.strip()) for b, p in received_pairs}
    rows: List[Dict[str, Any]] = []
    for bank in banks:
        b_norm = bank.upper().strip()
        row_periods = {
            p.strip(): ("RECEIVED" if (b_norm, p.strip()) in seen else "MISSING")
            for p in periods
        }
        missing_count = sum(1 for v in row_periods.values() if v == "MISSING")
        rows.append({"bank": b_norm, "periods": row_periods, "missing_count": missing_count})
    return rows


def line_dedupe_key(line: Dict[str, Any]) -> str:
    """Stable hash across upload vs SAP EBS line so duplicates are merged safely."""
    raw = "|".join([
        str(line.get("bank") or "").upper().strip(),
        str(line.get("value_date") or "").strip()[:10],
        str(line.get("reference") or "").upper().strip(),
        f"{float(line.get('amount') or 0):.2f}",
    ])
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:24]


def dedupe_statement_lines(lines: List[Dict[str, Any]]) -> Tuple[List[Dict[str, Any]], int]:
    """Keep first occurrence of each line key and return (unique_lines, duplicate_count)."""
    seen: Set[str] = set()
    unique: List[Dict[str, Any]] = []
    dups = 0
    for ln in lines:
        k = line_dedupe_key(ln)
        if k in seen:
            dups += 1
            continue
        seen.add(k)
        unique.append({**ln, "dedupe_key": k})
    return unique, dups
