"""Reference data, full 177-scenario catalog, and EX-01..EX-40 definitions (Issues #14-#20)."""

from __future__ import annotations

from datetime import date, timedelta
from typing import Any, Dict, List


def _range_ids(prefix: str, start: int, end: int) -> List[str]:
    return [f"{prefix}-{i:02d}" for i in range(start, end + 1)]


# Exactly 177 scenario IDs matching the spec breakdown:
# LC:43 + BG:44 + EL:8 + IL:3 + RB:12 + SB:6 + LM:8 + RC:19 = 143
# SC-L:12 + SC-B:17 + SC-X:5 = 34
# Total = 177
LC_SCENARIOS = _range_ids("LC", 1, 43)
BG_SCENARIOS = _range_ids("BG", 1, 44)
EL_SCENARIOS = _range_ids("EL", 1, 8)
IL_SCENARIOS = _range_ids("IL", 1, 3)
RB_SCENARIOS = _range_ids("RB", 1, 12)
SB_SCENARIOS = _range_ids("SB", 1, 6)
LM_SCENARIOS = _range_ids("LM", 1, 8)
RC_SCENARIOS = _range_ids("RC", 1, 19)
SC_L_SCENARIOS = [f"SC-L{i}" for i in range(1, 13)]
SC_B_SCENARIOS = [f"SC-B{i}" for i in range(1, 18)]
SC_X_SCENARIOS = [f"SC-X{i}" for i in range(1, 6)]

ALL_SCENARIO_IDS: List[str] = (
    LC_SCENARIOS
    + BG_SCENARIOS
    + EL_SCENARIOS
    + IL_SCENARIOS
    + RB_SCENARIOS
    + SB_SCENARIOS
    + LM_SCENARIOS
    + RC_SCENARIOS
    + SC_L_SCENARIOS
    + SC_B_SCENARIOS
    + SC_X_SCENARIOS
)

EX_EDGE_CASE_IDS: List[str] = _range_ids("EX", 1, 40)


def build_holiday_calendar(year: int) -> List[Dict[str, Any]]:
    """Indian bank & national holidays for the given year (and adjacent year)."""
    holidays: List[Dict[str, Any]] = []
    fixed = [
        (1, 26, "Republic Day"),
        (3, 25, "Holi"),
        (4, 14, "Ambedkar Jayanti"),
        (5, 1, "Maharashtra Day / Labour Day"),
        (8, 15, "Independence Day"),
        (10, 2, "Gandhi Jayanti"),
        (11, 1, "Diwali (Laxmi Pujan)"),
        (12, 25, "Christmas"),
    ]
    for y in (year - 1, year, year + 1):
        for m, d, name in fixed:
            holidays.append({
                "country": "IN",
                "holiday_date": date(y, m, d).isoformat(),
                "name": name,
                "bank_holiday": True,
            })
    return holidays


def build_charge_tariffs(banks: List[Dict[str, Any]], as_of: date) -> List[Dict[str, Any]]:
    vf = (as_of - timedelta(days=365)).isoformat()
    vt = (as_of + timedelta(days=365)).isoformat()
    out: List[Dict[str, Any]] = []
    for b in banks:
        out.extend([
            {
                "bank_id": b["id"], "instrument_kind": "ISSUED_BG", "charge_type": "COMMISSION",
                "basis": "PER_QUARTER_OR_PART", "rate": b["comm_bg"], "min_inr": 2500.0, "valid_from": vf, "valid_to": vt,
            },
            {
                "bank_id": b["id"], "instrument_kind": "IMPORT_LC", "charge_type": "COMMISSION",
                "basis": "PER_QUARTER_OR_PART", "rate": b["comm_lc"], "min_inr": 5000.0, "valid_from": vf, "valid_to": vt,
            },
            {
                "bank_id": b["id"], "instrument_kind": "IMPORT_LC", "charge_type": "AMENDMENT",
                "basis": "FLAT", "flat_inr": 1500.0, "valid_from": vf, "valid_to": vt,
            },
            {
                "bank_id": b["id"], "instrument_kind": "IMPORT_LC", "charge_type": "SWIFT",
                "basis": "FLAT", "flat_inr": 1000.0, "valid_from": vf, "valid_to": vt,
            },
        ])
    return out


def build_stamp_duty_rules(as_of: date) -> List[Dict[str, Any]]:
    vf = (as_of - timedelta(days=365)).isoformat()
    return [
        # Maharashtra Stamp (Fourth Amendment) Act 2026 — Article 34A (effective 2026-07-22)
        {"state": "MH", "instrument_kind": "ISSUED_BG", "pct": 0.001, "min_inr": 500.0, "max_inr": 25000.0, "valid_from": vf, "valid_to": "2026-07-21", "note": "Maharashtra Art. 54 (historical prior to 2026-07-22)"},
        {"state": "MH", "instrument_kind": "ISSUED_BG", "slab": "UP_TO_5L", "pct": 0.001, "min_inr": 500.0, "max_inr": 500.0, "valid_from": "2026-07-22", "note": "Maharashtra Art. 34A (≤ ₹5 lakh: 0.1%, min ₹500)"},
        {"state": "MH", "instrument_kind": "ISSUED_BG", "slab": "ABOVE_5L", "pct": 0.003, "min_inr": 500.0, "max_inr": 2000000.0, "valid_from": "2026-07-22", "note": "Maharashtra Art. 34A (> ₹5 lakh: 0.3%, cap ₹20 lakh)"},
        {"state": "MH", "instrument_kind": "ISSUED_BG_RENEWAL", "pct": 0.0025, "min_inr": 500.0, "max_inr": 25000.0, "valid_from": "2026-07-22", "note": "Maharashtra Art. 34A renewal without increase (0.25%, cap ₹25,000)"},
        {"state": "MH", "instrument_kind": "ISSUED_BG_GOVT", "pct": None, "flat_inr": 500.0, "valid_from": "2026-07-22", "note": "Maharashtra Art. 34A BG to Government bodies (₹500 flat)"},
        {"state": "GJ", "instrument_kind": "ISSUED_BG", "pct": None, "flat_inr": 300.0, "valid_from": vf, "note": "Gujarat flat e-stamp"},
        {"state": "DL", "instrument_kind": "ISSUED_BG", "pct": 0.001, "min_inr": 100.0, "max_inr": 10000.0, "valid_from": vf, "note": "Delhi e-stamp"},
        {"state": "KA", "instrument_kind": "ISSUED_BG", "pct": 0.001, "min_inr": 200.0, "max_inr": 15000.0, "valid_from": vf, "note": "Karnataka"},
        {"state": "MH", "instrument_kind": "IMPORT_LC", "pct": None, "flat_inr": 200.0, "valid_from": vf, "note": "LC flat duty"},
    ]


def build_bank_aliases(banks: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    aliases: List[Dict[str, Any]] = []
    extra = {
        "HDFC": ["HDFC BANK", "HDFC BANK LIMITED", "HDFCINBB"],
        "SBI": ["STATE BANK", "SBI CORPORATE", "SBININBB"],
        "ICICI": ["ICICI BANK", "ICICI BANK LIMITED", "ICICINBB"],
        "AXIS": ["AXIS BANK", "AXIS BANK LIMITED", "UTI BANK", "AXISINBB"],
        "KOTAK": ["KOTAK BANK", "KOTAK MAHINDRA BANK", "KKBKINBB"],
    }
    for b in banks:
        for al in extra.get(b["short_code"], []):
            aliases.append({"bank_id": b["id"], "alias": al})
    return aliases


def ensure_all_177_scenarios_mapped(
    scenario_map: Dict[str, str],
    instruments: List[Dict[str, Any]],
) -> Dict[str, str]:
    """Attach any remaining unmapped scenario IDs deterministically to matching instrument kinds."""
    if not instruments:
        return scenario_map

    bgs = [i for i in instruments if i["kind"] == "ISSUED_BG"] or instruments
    rbgs = [i for i in instruments if i["kind"] == "RECEIVED_BG"] or bgs
    sblcs = [i for i in instruments if i["kind"] == "SBLC"] or bgs
    ilcs = [i for i in instruments if i["kind"] == "IMPORT_LC"] or instruments
    elcs = [i for i in instruments if i["kind"] == "EXPORT_LC"] or ilcs
    inlcs = [i for i in instruments if i["kind"] == "INLAND_LC"] or ilcs

    def _pool(sc: str) -> List[Dict[str, Any]]:
        if sc.startswith("BG-") or sc.startswith("SC-B"):
            return bgs
        if sc.startswith("RB-"):
            return rbgs
        if sc.startswith("SB-"):
            return sblcs
        if sc.startswith("EL-"):
            return elcs
        if sc.startswith("IL-"):
            return inlcs
        if sc.startswith("LC-") or sc.startswith("SC-L"):
            return ilcs
        return instruments

    for idx, sc in enumerate(ALL_SCENARIO_IDS):
        if sc not in scenario_map:
            pool = _pool(sc)
            inst = pool[idx % len(pool)]
            scenario_map[sc] = inst["deal_no"]
            if sc not in inst["scenarios"]:
                inst["scenarios"].append(sc)
    return scenario_map
