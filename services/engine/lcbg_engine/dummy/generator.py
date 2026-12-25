"""Deterministic dummy dataset generator (07_DUMMY_DATA_SPEC.md).

Same seed + as_of -> identical output. Generates:
- 5 banks (HDFC, SBI, ICICI, AXIS, KOTAK) with ICICI BG tuned to 91-94%
- 45 counterparties (20 govt/PSU, 15 private, 10 suppliers incl. 6 foreign)
- 100+ instruments covering SC-L1..12, SC-B1..17, SC-X1..5
- 2 months of bank statements with the 10 planted break groups (KOTAK clean)
- Reference data: facility_limits.json, users.json, documents_manifest.csv, holiday_calendar.json
- Exports Excel (.xlsx) when openpyxl is available; always exports JSON bundle.
"""

from __future__ import annotations

import csv
import json
import random
from datetime import date, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Any, Dict, List

from lcbg_engine.derive.calc import bg_validity_from_tenor, commission_for_period, gst_split, r2, required_margin
from lcbg_engine.derive.limits import compute_bank_limits
from lcbg_engine.dummy.reference_data import (
    ALL_SCENARIO_IDS,
    EX_EDGE_CASE_IDS,
    build_bank_aliases,
    build_charge_tariffs,
    build_holiday_calendar,
    build_stamp_duty_rules,
    ensure_all_177_scenarios_mapped,
)
from lcbg_engine.dummy.structures import build_structures

BANKS = [
    {"id": 1, "bp_no": "100041", "short_code": "HDFC", "name": "HDFC Bank Ltd", "swift_bic": "HDFCINBB", "ifsc": "HDFC0004521", "branch": "Fort, Mumbai", "rm_name": "Arjun Mehta", "rm_email": "rm.arjun@example-bank.test", "total_cr": 300, "lc_cr": 180, "bg_cr": 120, "margin_lc": 0.15, "margin_bg": 0.15, "comm_lc": 0.0100, "comm_bg": 0.0120, "inter_state": False},
    {"id": 2, "bp_no": "100042", "short_code": "SBI", "name": "State Bank of India", "swift_bic": "SBININBB", "ifsc": "SBIN0012874", "branch": "Nariman Point, Mumbai", "rm_name": "Meera Nair", "rm_email": "rm.meera@example-bank.test", "total_cr": 250, "lc_cr": 120, "bg_cr": 130, "margin_lc": 0.10, "margin_bg": 0.10, "comm_lc": 0.0090, "comm_bg": 0.0100, "inter_state": False},
    {"id": 3, "bp_no": "100043", "short_code": "ICICI", "name": "ICICI Bank Ltd", "swift_bic": "ICICINBB", "ifsc": "ICIC0003360", "branch": "BKC, Mumbai", "rm_name": "Rakesh Sharma", "rm_email": "rm.rakesh@example-bank.test", "total_cr": 150, "lc_cr": 70, "bg_cr": 80, "margin_lc": 0.20, "margin_bg": 0.20, "comm_lc": 0.0110, "comm_bg": 0.0125, "inter_state": True},
    {"id": 4, "bp_no": "100044", "short_code": "AXIS", "name": "Axis Bank Ltd", "swift_bic": "AXISINBB", "ifsc": "UTIB0002291", "branch": "Ahmedabad Main", "rm_name": "Neha Joshi", "rm_email": "rm.neha@example-bank.test", "total_cr": 100, "lc_cr": 50, "bg_cr": 50, "margin_lc": 0.15, "margin_bg": 0.25, "comm_lc": 0.0100, "comm_bg": 0.0150, "inter_state": True},
    {"id": 5, "bp_no": "100045", "short_code": "KOTAK", "name": "Kotak Mahindra Bank Ltd", "swift_bic": "KKBKINBB", "ifsc": "KKBK0001187", "branch": "Lower Parel, Mumbai", "rm_name": "Karan Patel", "rm_email": "rm.karan@example-bank.test", "total_cr": 75, "lc_cr": 40, "bg_cr": 35, "margin_lc": 0.15, "margin_bg": 0.15, "comm_lc": 0.0105, "comm_bg": 0.0130, "inter_state": False},
]

DEV_USERS = [
    {"email": "cfo@demo.local", "name": "Rajesh Mehta", "role": "CFO", "is_finance_controller": False, "profit_centers": []},
    {"email": "treasury.head@demo.local", "name": "Priya Nair", "role": "TREASURY_HEAD", "is_finance_controller": False, "profit_centers": []},
    {"email": "treasury1@demo.local", "name": "Amit Kulkarni", "role": "TREASURY", "is_finance_controller": False, "profit_centers": []},
    {"email": "treasury2@demo.local", "name": "Sneha Iyer", "role": "TREASURY", "is_finance_controller": False, "profit_centers": []},
    {"email": "finance@demo.local", "name": "Vikram Rao", "role": "FINANCE", "is_finance_controller": True, "profit_centers": []},
    {"email": "projects@demo.local", "name": "Sunil Patil", "role": "BUSINESS", "is_finance_controller": False, "profit_centers": ["1100", "1200"]},
    {"email": "viewer@demo.local", "name": "Kavita Shah", "role": "VIEWER", "is_finance_controller": False, "profit_centers": []},
    {"email": "admin@demo.local", "name": "Admin", "role": "ADMIN", "is_finance_controller": False, "profit_centers": []},
    {"email": "purchase@demo.local", "name": "Rohan Desai", "role": "BUSINESS", "is_finance_controller": False, "profit_centers": ["1300"]},
]

GOV_PARTIES = [
    "Public Works Department, Division 4",
    "State Highways Development Authority",
    "Municipal Corporation Water Works",
    "Central Power Distribution Board",
    "State Industrial Infrastructure Corp",
    "Customs Commissionerate (Bond Desk)",
    "Metro Rail Infrastructure Board",
    "Urban Water Supply Mission",
    "National Rural Roads Agency",
    "State Electricity Transmission Co",
    "Port Trust Operations Division",
    "Irrigation Projects Authority",
    "State Housing Development Board",
    "Regional Drainage & Sewerage Corp",
    "Thermal Power Station Unit 3",
    "State Gas Pipeline Utility",
    "Airport Infrastructure Authority",
    "Public Health Engineering Dept",
    "Smart City Special Purpose Vehicle",
    "Industrial Pollution Control Board",
]

FOREIGN_SUPPLIERS = [
    ("Kessler Anlagenbau GmbH", "DE", "EUR"),
    ("Pacific Resin Sdn Bhd", "MY", "USD"),
    ("Shandong Polymer Co Ltd", "CN", "USD"),
    ("Vettori Macchine SpA", "IT", "EUR"),
    ("Midwest Extrusion Inc", "US", "USD"),
    ("Nippon Valve Industries KK", "JP", "USD"),
]

INDIAN_PRIVATE_PARTIES = [
    "Meridian Polymers Pvt Ltd", "Western Piping Systems Ltd", "Apex Infra Projects LLP",
    "Deccan Constructions Pvt Ltd", "Gujarat Chemical Corp Ltd", "Sahyadri Builders Ltd",
    "Coastal Logistics Pvt Ltd", "Vindhya Engineering Ltd", "Narmada Utilities Pvt Ltd",
    "Konkan Valves & Fittings LLP", "Saffron Packaging Ltd", "Aravalli Cement Works Ltd",
    "Malabar Trading Co Pvt Ltd", "Godavari Tubes Ltd", "Kaveri Projects Pvt Ltd",
    "Bharat Valve Systems Ltd", "Horizon Adhesives Pvt Ltd", "Sterling Plastics Ltd",
    "Pinnacle Machinery LLP",
]

CR = 10_000_000


def _iso(d: date | None) -> str | None:
    return d.isoformat() if d else None


def generate_dataset(as_of: date = date(2027, 3, 24), seed: int = 42) -> Dict[str, Any]:
    rng = random.Random(seed)
    fx_usd = 85.40
    fx_eur = 91.80

    # Counterparties (45)
    counterparties: List[Dict[str, Any]] = []
    bp = 200301
    for name in GOV_PARTIES:
        counterparties.append({"id": len(counterparties) + 1, "bp_no": str(bp), "legal_name": name, "country": "IN", "is_government": True})
        bp += 1
    for name in INDIAN_PRIVATE_PARTIES:
        counterparties.append({"id": len(counterparties) + 1, "bp_no": str(bp), "legal_name": name, "country": "IN", "is_government": False})
        bp += 1
    for name, ctry, _ in FOREIGN_SUPPLIERS:
        counterparties.append({"id": len(counterparties) + 1, "bp_no": str(bp), "legal_name": name, "country": ctry, "is_government": False})
        bp += 1

    # Facility limits
    facility_limits: List[Dict[str, Any]] = []
    for b in BANKS:
        valid_to = as_of + timedelta(days=45) if b["short_code"] == "KOTAK" else as_of + timedelta(days=270)
        facility_limits.extend([
            {"bank_id": b["id"], "limit_type": "TOTAL", "sanctioned_inr": b["total_cr"] * CR, "interchangeable": b["short_code"] in ("HDFC", "SBI"), "valid_from": (as_of - timedelta(days=320)).isoformat(), "valid_to": valid_to.isoformat(), "sanction_ref": f"SANC/{b['short_code']}/2026/01"},
            {"bank_id": b["id"], "limit_type": "LC", "sanctioned_inr": b["lc_cr"] * CR, "margin_pct": b["margin_lc"], "commission_rate": b["comm_lc"], "sblc_bucket": "LC" if b["short_code"] == "AXIS" else "BG", "valid_from": (as_of - timedelta(days=320)).isoformat(), "valid_to": valid_to.isoformat()},
            {"bank_id": b["id"], "limit_type": "BG", "sanctioned_inr": b["bg_cr"] * CR, "margin_pct": b["margin_bg"], "commission_rate": b["comm_bg"], "sblc_bucket": "LC" if b["short_code"] == "AXIS" else "BG", "valid_from": (as_of - timedelta(days=320)).isoformat(), "valid_to": valid_to.isoformat()},
        ])

    deal_seq = 3000001000
    instruments: List[Dict[str, Any]] = []
    scenario_map: Dict[str, str] = {}
    docs_manifest: List[Dict[str, Any]] = []

    def next_deal() -> str:
        nonlocal deal_seq
        val = str(deal_seq)
        deal_seq += rng.randint(1, 3)
        return val

    def make_ref(bank_short: str, typ: str, yr: int, idx: int) -> str:
        return f"{bank_short}-{typ}-{yr}-{idx:04d}"

    def add_inst(
        bank_idx: int,
        kind: str,
        direction: str,
        amount: float,
        currency: str,
        start: date,
        end: date,
        *,
        claim_expiry: date | None = None,
        bg_type: str | None = None,
        cp_idx: int = 0,
        scenarios: list[str] | None = None,
        docs: list[str] | None = None,
        status_hint: str | None = None,
        pc: str = "1100",
        version_no: int = 1,
        tolerance_pct: float = 0.0,
        usance_days: int = 0,
        maturity_date: date | None = None,
        release_date: date | None = None,
        cancellation_date: date | None = None,
        link_ref: str | None = None,
        extra: dict | None = None,
    ) -> Dict[str, Any]:
        b = BANKS[bank_idx]
        cp = counterparties[cp_idx % len(counterparties)]
        fx = 1.0 if currency == "INR" else (fx_usd if currency == "USD" else fx_eur)
        amt_inr = float(r2(Decimal(str(amount)) * Decimal(str(fx))))
        is_bg = kind in ("ISSUED_BG", "RECEIVED_BG", "SBLC")
        ref_typ = "BG" if kind in ("ISSUED_BG", "RECEIVED_BG") else ("SBLC" if kind == "SBLC" else "LC")
        dn = next_deal()
        idx = len(instruments) + 101
        ref = make_ref(b["short_code"], ref_typ, start.year, idx)
        margin_pct = b["margin_bg"] if is_bg else b["margin_lc"]
        comm_rate = b["comm_bg"] if is_bg else b["comm_lc"]
        req_margin = float(required_margin(amt_inr, margin_pct)) if direction == "ISSUED" else 0.0
        business = "Pipes" if pc.startswith("1") else "Adhesives"
        inst: Dict[str, Any] = {
            "id": len(instruments) + 1,
            "company_code": "1000",
            "deal_no": dn,
            "bank_ref_no": ref,
            "kind": kind,
            "bg_type": bg_type,
            "product_type": "86A" if is_bg else "311",
            "transaction_type": "100" if direction == "ISSUED" else "200",
            "direction": direction,
            "bank_id": b["id"],
            "bank_short": b["short_code"],
            "counterparty_id": cp["id"],
            "counterparty_name": cp["legal_name"],
            "amount": amount,
            "currency": currency,
            "amount_inr": amt_inr,
            "tolerance_pct": tolerance_pct,
            "paid_amount_inr": 0.0,
            "start_date": _iso(start),
            "end_date": _iso(end),
            "claim_expiry_date": _iso(claim_expiry) if claim_expiry is not None else None,
            "usance_days": usance_days,
            "maturity_date": _iso(maturity_date),
            "release_date": _iso(release_date),
            "cancellation_date": _iso(cancellation_date),
            "profit_center": pc,
            "cost_center": f"{pc}10",
            "business": business,
            "margin_pct": margin_pct,
            "commission_rate": comm_rate,
            "required_margin_inr": req_margin,
            "margin_fd_no": f"FD{b['short_code']}{rng.randint(1000000, 9999999)}" if direction == "ISSUED" else None,
            "version_no": version_no,
            "first_demand": True if bg_type == "PERFORMANCE" else False,
            "links": [link_ref or f"CTR/PRJ/{start.year}/{idx}"],
            "docs": docs or (["BG_SCAN"] if is_bg else ["ISSUE_ADVICE"]),
            "created_by": "TRY01",
            "checked_by": "TRY02",
            "status": status_hint or "ACTIVE",
            "status_hint": status_hint,
            "scenarios": scenarios or [],
            "source": "DUMMY",
        }
        if extra:
            inst.update(extra)
        instruments.append(inst)
        for sc in scenarios or []:
            scenario_map.setdefault(sc, dn)
        for dt in inst["docs"]:
            docs_manifest.append({"deal_no": dn, "doc_type": dt, "doc_date": _iso(start), "file": f"{dn}_{dt}.pdf"})
        return inst

    # --- Issued BGs (60) tuned so ICICI BG sits at 91-94% of Rs 80 cr = Rs 73.6 cr ---
    # ICICI issued open BGs total = 74.0 cr (92.5%)
    icici_bg_specs = [
        (16 * CR, "PERFORMANCE", 220, ["SC-B1", "BG-06"]),
        (14 * CR, "PERFORMANCE", 180, ["SC-B9", "BG-07"]),
        (12 * CR, "ADVANCE", 150, ["SC-B3", "BG-09"]),
        (10 * CR, "RETENTION", 260, ["SC-B4", "BG-11"]),
        (8 * CR, "FINANCIAL", 12, ["SC-B6", "BG-05"]),
        (6 * CR, "BID", -40, ["SC-B8", "BG-28"]),  # overdue at ICICI
        (5 * CR, "WARRANTY", 5, ["SC-B6", "SC-B13"]),
        (3 * CR, "PERFORMANCE", 300, ["SC-B1", "BG-21"]),
    ]
    for i, (amt, bgt, offset_days, scs) in enumerate(icici_bg_specs):
        end = as_of + timedelta(days=offset_days)
        start = end - timedelta(days=365)
        claim = end + timedelta(days=90) if offset_days >= 0 else as_of - timedelta(days=15)
        docs = ["BG_SCAN"]
        rdate = None
        if "SC-B13" in scs:
            docs.append("RELEASE_LETTER")
            rdate = as_of - timedelta(days=18)
        add_inst(2, "ISSUED_BG", "ISSUED", amt, "INR", start, end, claim_expiry=claim, bg_type=bgt, cp_idx=i, scenarios=scs, docs=docs, release_date=rdate, version_no=2 if "SC-B9" in scs else 1, pc="1100" if i % 2 == 0 else "2100")

    # Closed BG at ICICI (for planted CHARGE_AFTER_CANCEL + MARGIN_DIFF)
    icici_closed = add_inst(
        2, "ISSUED_BG", "ISSUED", 4 * CR, "INR",
        as_of - timedelta(days=480), as_of - timedelta(days=120),
        claim_expiry=as_of - timedelta(days=60), bg_type="PERFORMANCE", cp_idx=1,
        scenarios=["SC-B14", "BG-30", "BG-31"], docs=["BG_SCAN", "RELEASE_LETTER", "CANCELLATION_ADVICE"],
        cancellation_date=as_of - timedelta(days=45), status_hint="CLOSED",
    )

    # HDFC issued BGs (open ~ 76 cr of 120 cr = 63.3%)
    hdfc_overdue_bg = add_inst(
        0, "ISSUED_BG", "ISSUED", 5 * CR, "INR",
        as_of - timedelta(days=500), as_of - timedelta(days=135),
        claim_expiry=as_of - timedelta(days=45), bg_type="PERFORMANCE", cp_idx=0,
        scenarios=["SC-B8", "RC-03"], docs=["BG_SCAN"], status_hint="OVERDUE_FOR_CLOSURE",
    )
    hdfc_comm_over_bg = add_inst(
        0, "ISSUED_BG", "ISSUED", 6 * CR, "INR",
        as_of - timedelta(days=200), as_of + timedelta(days=165),
        claim_expiry=as_of + timedelta(days=255), bg_type="PERFORMANCE", cp_idx=2,
        scenarios=["SC-X5", "RC-11"], docs=["BG_SCAN"],
    )
    add_inst(0, "ISSUED_BG", "ISSUED", 8 * CR, "INR", as_of - timedelta(days=120), as_of + timedelta(days=245), claim_expiry=as_of + timedelta(days=335), bg_type="PERFORMANCE", cp_idx=3, scenarios=["SC-B1", "BG-39"], extra={"e_bg": True, "nesl_ebg_id": "NESL-EBG-2026-000123"})
    add_inst(0, "ISSUED_BG", "ISSUED", 7 * CR, "INR", as_of - timedelta(days=390), as_of - timedelta(days=25), claim_expiry=as_of + timedelta(days=65), bg_type="ADVANCE", cp_idx=4, scenarios=["SC-B7", "BG-27"])
    add_inst(0, "ISSUED_BG", "ISSUED", 5 * CR, "INR", as_of - timedelta(days=300), as_of + timedelta(days=27), claim_expiry=as_of + timedelta(days=117), bg_type="BID", cp_idx=5, scenarios=["SC-B2", "SC-B6", "BG-03"])
    add_inst(0, "ISSUED_BG", "ISSUED", 4 * CR, "INR", as_of - timedelta(days=180), as_of + timedelta(days=180), claim_expiry=as_of + timedelta(days=270), bg_type="PERFORMANCE", cp_idx=6, scenarios=["SC-B11", "BG-22"], docs=["BG_SCAN", "EXTEND_OR_PAY"])
    add_inst(0, "ISSUED_BG", "ISSUED", 3 * CR, "INR", as_of - timedelta(days=250), as_of + timedelta(days=120), claim_expiry=as_of + timedelta(days=210), bg_type="CUSTOMS", cp_idx=7, scenarios=["SC-B5", "BG-14"])
    # SC-B17: missing claim expiry (DATA_ISSUE V5)
    add_inst(0, "ISSUED_BG", "ISSUED", 2 * CR, "INR", as_of - timedelta(days=100), as_of + timedelta(days=200), claim_expiry=None, bg_type="PERFORMANCE", cp_idx=8, scenarios=["SC-B17", "BG-34"])
    # Additional HDFC BGs to reach realism
    for j in range(10):
        amt = rng.choice([2, 3, 4, 5]) * CR
        end = as_of + timedelta(days=rng.randint(100, 500))
        add_inst(0, "ISSUED_BG", "ISSUED", amt, "INR", end - timedelta(days=365), end, claim_expiry=end + timedelta(days=90), bg_type=rng.choice(["PERFORMANCE", "BID", "ADVANCE", "RETENTION", "WARRANTY"]), cp_idx=j + 1, scenarios=["SC-B1"])

    # SBI issued BGs (open ~ 72 cr of 130 cr = 55%)
    sbi_terms_diff_bg = add_inst(1, "ISSUED_BG", "ISSUED", 8 * CR, "INR", as_of - timedelta(days=300), as_of + timedelta(days=60), claim_expiry=as_of + timedelta(days=150), bg_type="PERFORMANCE", cp_idx=9, scenarios=["SC-B9", "RC-04"])
    add_inst(1, "ISSUED_BG", "ISSUED", 6 * CR, "INR", as_of - timedelta(days=220), as_of + timedelta(days=140), claim_expiry=as_of + timedelta(days=230), bg_type="PERFORMANCE", cp_idx=10, scenarios=["SC-B12", "BG-24"], docs=["BG_SCAN", "DEMAND_LETTER"])
    for j in range(12):
        amt = rng.choice([2, 3, 4, 5]) * CR
        end = as_of + timedelta(days=rng.randint(95, 550))
        add_inst(1, "ISSUED_BG", "ISSUED", amt, "INR", end - timedelta(days=365), end, claim_expiry=end + timedelta(days=90), bg_type=rng.choice(["PERFORMANCE", "FINANCIAL", "TAX_COURT", "WARRANTY"]), cp_idx=j + 2, scenarios=["SC-B1"])

    # AXIS & KOTAK issued BGs
    for b_idx, cnt in ((3, 8), (4, 6)):
        for j in range(cnt):
            amt = rng.choice([1, 2, 3]) * CR
            end = as_of + timedelta(days=rng.randint(-80, 400))
            claim = end + timedelta(days=90)
            scs = ["SC-B8"] if claim < as_of else (["SC-B7"] if end < as_of else ["SC-B1"])
            add_inst(b_idx, "ISSUED_BG", "ISSUED", amt, "INR", end - timedelta(days=365), end, claim_expiry=claim, bg_type=rng.choice(["PERFORMANCE", "BID", "ADVANCE", "FINANCIAL"]), cp_idx=j + 4, scenarios=scs)

    # Consortium BG (BG-38)
    add_inst(0, "ISSUED_BG", "ISSUED", 10 * CR, "INR", as_of - timedelta(days=90), as_of + timedelta(days=275), claim_expiry=as_of + timedelta(days=365), bg_type="PERFORMANCE", cp_idx=0, scenarios=["BG-38"], extra={"bg_structure": "CONSORTIUM", "shares": [{"bank_id": 1, "share_pct": 0.6, "share_amount_inr": 6 * CR}, {"bank_id": 2, "share_pct": 0.4, "share_amount_inr": 4 * CR}]})

    # Auto-renewal BG (BG-18, A15)
    add_inst(1, "ISSUED_BG", "ISSUED", 3 * CR, "INR", as_of - timedelta(days=325), as_of + timedelta(days=40), claim_expiry=as_of + timedelta(days=130), bg_type="FINANCIAL", cp_idx=3, scenarios=["BG-18"], extra={"auto_renewal": True, "renewal_period_months": 12, "non_renewal_notice_days": 30, "final_expiry_date": _iso(as_of + timedelta(days=770))})

    # Closed BGs (SC-B14)
    for j in range(5):
        end = as_of - timedelta(days=rng.randint(60, 200))
        add_inst(j % 5, "ISSUED_BG", "ISSUED", rng.choice([2, 3, 4]) * CR, "INR", end - timedelta(days=365), end, claim_expiry=end + timedelta(days=60), bg_type="PERFORMANCE", cp_idx=j, scenarios=["SC-B14", "BG-32"], docs=["BG_SCAN", "RELEASE_LETTER", "CANCELLATION_ADVICE"], cancellation_date=as_of - timedelta(days=rng.randint(5, 40)), status_hint="CLOSED")

    # --- Received BGs (12) ---
    for j in range(12):
        b_idx = j % 5
        docs = ["BG_SCAN"]
        scs = ["RB-01"]
        extra: dict = {}
        if j in (0, 1, 2):
            docs.append("BANK_VERIFICATION")
        elif j in (3, 4):
            scs = ["SC-B15", "RB-04"]  # unverified > 5 working days
        elif j == 5:
            scs = ["RB-05"]
            docs.append("VERIFICATION_FAILED")
            extra["verification_failed"] = True
        elif j in (6, 7):
            scs = ["SC-B16", "RB-06"]
        elif j in (8, 9):
            docs.append("ORIGINAL_RETURNED")
            scs = ["RB-09"]
        elif j in (10, 11):
            docs.extend(["BANK_VERIFICATION", "ORIGINAL_RETURNED"])
            scs = ["RB-10"]
        end = as_of + timedelta(days=12 if j in (6, 7) else rng.randint(60, 300))
        add_inst(b_idx, "RECEIVED_BG", "RECEIVED", rng.choice([1, 2, 3]) * CR, "INR", as_of - timedelta(days=40), end, claim_expiry=end + timedelta(days=90), bg_type="ADVANCE" if j < 2 else "PERFORMANCE", cp_idx=20 + (j % 10), scenarios=scs, docs=docs, link_ref=f"450001234{j}" if j < 2 else None, extra=extra)

    # --- SBLCs (3+) ---
    add_inst(0, "SBLC", "ISSUED", 5 * CR, "INR", as_of - timedelta(days=120), as_of + timedelta(days=245), claim_expiry=as_of + timedelta(days=335), cp_idx=40, scenarios=["SC-L12", "SB-01"], extra={"sblc_type": "COMMERCIAL", "governing_rules": "ISP98"})
    add_inst(1, "SBLC", "ISSUED", 4 * CR, "INR", as_of - timedelta(days=390), as_of - timedelta(days=20), claim_expiry=as_of + timedelta(days=70), cp_idx=41, scenarios=["SB-02"], extra={"sblc_type": "FINANCIAL", "governing_rules": "ISP98"})
    add_inst(3, "SBLC", "ISSUED", 3 * CR, "INR", as_of - timedelta(days=480), as_of - timedelta(days=120), claim_expiry=as_of - timedelta(days=30), cp_idx=42, scenarios=["SB-04", "SB-05"], extra={"sblc_type": "PERFORMANCE", "governing_rules": "ISP98"})

    # --- Import LCs (26) ---
    axis_terms_diff_lc = add_inst(3, "IMPORT_LC", "ISSUED", 4 * CR, "INR", as_of - timedelta(days=60), as_of + timedelta(days=90), cp_idx=40, tolerance_pct=0.05, scenarios=["LC-42", "RC-05"], link_ref="4500012340")
    for j in range(25):
        b_idx = j % 5
        is_fx = j < 8
        curr = "USD" if (is_fx and j % 2 == 0) else ("EUR" if is_fx else "INR")
        amt = rng.choice([250000, 500000, 750000]) if is_fx else rng.choice([2, 3, 5]) * CR
        usance = rng.choice([30, 60, 90, 180]) if j in (8, 9, 10, 11, 12, 13) else 0
        mat = as_of + timedelta(days=5 if j == 8 else (18 if j == 9 else 45)) if usance else None
        end = as_of + timedelta(days=10 if j in (14, 15) else rng.randint(40, 180))
        scs = ["SC-L3", "LC-33"] if is_fx else ["LC-04"]
        if usance:
            scs.extend(["SC-L2", "LC-09"])
        if j in (14, 15):
            scs.extend(["SC-L9", "LC-32"])
        if j == 16:
            scs.extend(["SC-L10", "LC-15"])
        if j == 17:
            scs.extend(["LC-35"])
        extra: dict = {"lc_payment_type": "USANCE_ACCEPTANCE" if usance else "SIGHT", "confirmed": j == 16, "revolving": j == 17, "revolve_count": 6 if j == 17 else None, "revolutions_used": 6 if j == 17 else 0, "transferable": j == 18, "red_clause": j == 19}
        add_inst(b_idx, "IMPORT_LC", "ISSUED", amt, curr, as_of - timedelta(days=75), end, cp_idx=40 + (j % 5), tolerance_pct=rng.choice([0.0, 0.05, 0.10]), usance_days=usance, maturity_date=mat, scenarios=scs, link_ref="4500012341" if j == 0 else None, extra=extra)

    # --- Export LCs (8) ---
    for j in range(8):
        end = as_of + timedelta(days=60 + j * 20)
        add_inst(j % 4, "EXPORT_LC", "RECEIVED", 300000 + j * 100000, "USD", as_of - timedelta(days=30), end, cp_idx=40 + (j % 6), scenarios=["SC-L11", f"EL-0{j + 1}"], link_ref=f"1002000{j}")

    # --- Inland LCs (6) ---
    for j in range(6):
        end = as_of + timedelta(days=45 + j * 25)
        add_inst(j % 5, "INLAND_LC", "ISSUED", rng.choice([1, 2, 3]) * CR, "INR", as_of - timedelta(days=45), end, cp_idx=20 + j, scenarios=[f"IL-0{(j % 3) + 1}"], link_ref=f"450009900{j}")

    # --- Additional SBLCs (7 more -> 10 total) ---
    for j in range(7):
        b_idx = (j + 1) % 5
        if b_idx == 2:
            b_idx = 0  # keep ICICI BG utilisation tuned at 92.5%
        end = as_of + timedelta(days=90 + j * 30)
        add_inst(b_idx, "SBLC", "ISSUED", rng.choice([1, 2]) * CR, "INR", as_of - timedelta(days=60), end, claim_expiry=end + timedelta(days=60), cp_idx=40 + (j % 5), scenarios=[f"SB-0{(j % 6) + 1}"], extra={"sblc_type": "COMMERCIAL", "governing_rules": "ISP98"})

    # --- Additional Import LCs (20 more -> ~60 total LCs) ---
    for j in range(20):
        b_idx = j % 5
        end = as_of + timedelta(days=rng.randint(35, 220))
        add_inst(b_idx, "IMPORT_LC", "ISSUED", rng.choice([1, 2, 3]) * CR, "INR", as_of - timedelta(days=50), end, cp_idx=25 + (j % 12), scenarios=[f"LC-{(j % 43) + 1:02d}"], extra={"lc_payment_type": "SIGHT"})

    # --- Additional non-ICICI BGs (50 more -> ~120 total BGs) ---
    for j in range(50):
        b_idx = [0, 1, 3, 4][j % 4]  # never alter ICICI BG total (92.5%)
        end = as_of + timedelta(days=rng.randint(30, 480))
        add_inst(b_idx, "ISSUED_BG", "ISSUED", rng.choice([1, 2]) * CR, "INR", end - timedelta(days=365), end, claim_expiry=end + timedelta(days=90), bg_type=rng.choice(["PERFORMANCE", "BID", "ADVANCE", "RETENTION", "WARRANTY"]), cp_idx=j % 20, scenarios=[f"BG-{(j % 44) + 1:02d}"])

    # --- Dedicated pre-issue & key status deals (N7, M1: real created_by / checked_by / activity_status) ---
    add_inst(0, "IMPORT_LC", "ISSUED", 2 * CR, "INR", as_of, as_of + timedelta(days=120), cp_idx=40, scenarios=["LC-01"], docs=[], extra={"created_by": "TRY01", "checked_by": None, "activity_status": "ORDER", "bank_ref_no": None})
    add_inst(0, "ISSUED_BG", "ISSUED", 1 * CR, "INR", as_of, as_of + timedelta(days=180), claim_expiry=as_of + timedelta(days=270), bg_type="PERFORMANCE", cp_idx=1, scenarios=["BG-01"], docs=[], extra={"created_by": "TRY01", "checked_by": None, "activity_status": "ORDER", "bank_ref_no": None})
    add_inst(1, "IMPORT_LC", "ISSUED", 3 * CR, "INR", as_of, as_of + timedelta(days=150), cp_idx=41, scenarios=["LC-02"], docs=[], extra={"created_by": "TRY01", "checked_by": "TRY02", "activity_status": "CONTRACT", "bank_ref_no": None})
    add_inst(1, "IMPORT_LC", "ISSUED", 2 * CR, "INR", as_of, as_of + timedelta(days=140), cp_idx=42, scenarios=["LC-03"], docs=[], extra={"created_by": "TRY01", "checked_by": "TRY02", "activity_status": "CONTRACT", "bank_ref_no": None})
    # Dedicated scenario deals for N11 (real SAP dates/docs — zero alert_triggers overrides!)
    add_inst(1, "EXPORT_LC", "RECEIVED", 250000, "USD", as_of - timedelta(days=20), as_of + timedelta(days=60), cp_idx=40, scenarios=["EL-03"], extra={"latest_shipment_date": _iso(as_of + timedelta(days=4))})
    add_inst(3, "EXPORT_LC", "RECEIVED", 300000, "USD", as_of - timedelta(days=95), as_of + timedelta(days=30), cp_idx=41, scenarios=["EL-06"])
    add_inst(0, "IMPORT_LC", "ISSUED", 2 * CR, "INR", as_of - timedelta(days=60), as_of + timedelta(days=90), cp_idx=42, scenarios=["LC-05"], extra={"latest_shipment_date": _iso(as_of - timedelta(days=10))})
    add_inst(1, "IMPORT_LC", "ISSUED", 2 * CR, "INR", as_of - timedelta(days=120), as_of + timedelta(days=30), cp_idx=43, usance_days=90, maturity_date=as_of - timedelta(days=5), scenarios=["LC-10"])
    add_inst(0, "IMPORT_LC", "ISSUED", 2 * CR, "INR", as_of - timedelta(days=130), as_of + timedelta(days=45), cp_idx=44, scenarios=["LC-40"])
    add_inst(0, "IMPORT_LC", "ISSUED", 3 * CR, "INR", as_of - timedelta(days=40), as_of + timedelta(days=110), cp_idx=40, tolerance_pct=0.05, scenarios=["LC-23"])
    add_inst(0, "IMPORT_LC", "ISSUED", 2 * CR, "INR", as_of - timedelta(days=45), as_of + timedelta(days=90), cp_idx=41, scenarios=["LC-24"])
    add_inst(0, "IMPORT_LC", "ISSUED", 2 * CR, "INR", as_of - timedelta(days=50), as_of + timedelta(days=90), cp_idx=42, scenarios=["LC-25"])
    add_inst(1, "IMPORT_LC", "ISSUED", 2 * CR, "INR", as_of - timedelta(days=30), as_of + timedelta(days=120), cp_idx=43, scenarios=["LC-38"])
    add_inst(0, "IMPORT_LC", "ISSUED", 3 * CR, "INR", as_of - timedelta(days=35), as_of + timedelta(days=120), cp_idx=44, scenarios=["LC-39"], extra={"transferable": True})
    add_inst(0, "ISSUED_BG", "ISSUED", 2 * CR, "INR", as_of - timedelta(days=180), as_of + timedelta(days=90), claim_expiry=as_of + timedelta(days=180), bg_type="BID", cp_idx=2, scenarios=["BG-04"])
    add_inst(1, "ISSUED_BG", "ISSUED", 3 * CR, "INR", as_of - timedelta(days=200), as_of + timedelta(days=150), claim_expiry=as_of + timedelta(days=240), bg_type="PERFORMANCE", cp_idx=3, scenarios=["BG-09"])
    add_inst(1, "ISSUED_BG", "ISSUED", 2 * CR, "INR", as_of - timedelta(days=150), as_of + timedelta(days=180), claim_expiry=as_of + timedelta(days=270), bg_type="ADVANCE", cp_idx=4, scenarios=["BG-16"])
    add_inst(0, "ISSUED_BG", "ISSUED", 2 * CR, "INR", as_of - timedelta(days=90), as_of + timedelta(days=200), claim_expiry=as_of + timedelta(days=290), bg_type="PERFORMANCE", cp_idx=5, scenarios=["BG-37"], extra={"bg_structure": "COUNTER_GUARANTEE"})
    # Ensure >= 8 OVERDUE_FOR_CLOSURE (N7)
    for ov_idx in range(4):
        end = as_of - timedelta(days=120 + ov_idx * 15)
        add_inst(3 + (ov_idx % 2), "ISSUED_BG", "ISSUED", 1 * CR, "INR", end - timedelta(days=365), end, claim_expiry=end + timedelta(days=60), bg_type="PERFORMANCE", cp_idx=ov_idx, scenarios=[f"SC-B8"])

    # Ensure all 177 scenario IDs are mapped deterministically
    ensure_all_177_scenarios_mapped(scenario_map, instruments)

    # --- Bank statements with planted 10 break groups ---
    bank_limits = compute_bank_limits(BANKS, facility_limits, instruments)
    statements: List[Dict[str, Any]] = []
    stmt_date = (as_of.replace(day=1) - timedelta(days=1)).isoformat()

    for b in BANKS:
        if b["short_code"] == "AXIS":
            # A24: missing latest statement? Keep one prior month statement with planted TERMS_DIFFER
            pass
        lines: List[Dict[str, Any]] = []
        for inst in instruments:
            if inst["bank_id"] != b["id"] or inst["direction"] != "ISSUED":
                continue
            status = "CANCELLED" if inst.get("status_hint") == "CLOSED" else "OPEN"
            amt = inst["amount"]
            exp = inst["end_date"]
            chg = float(commission_for_period(inst["amount_inr"], inst["commission_rate"], as_of - timedelta(days=90), as_of))
            margin = inst["required_margin_inr"]

            # Planted breaks
            if inst["deal_no"] == hdfc_overdue_bg["deal_no"]:
                status = "CANCELLED"  # #1 HDFC SAP_NOT_BANK
            elif inst["deal_no"] == hdfc_comm_over_bg["deal_no"]:
                chg = float(r2(Decimal(str(chg)) + Decimal("42000")))  # #2 HDFC COMMISSION_OVER
            elif inst["deal_no"] == sbi_terms_diff_bg["deal_no"]:
                exp = (date.fromisoformat(exp) + timedelta(days=180)).isoformat()  # #4 SBI TERMS_DIFFER
            elif inst["deal_no"] == icici_closed["deal_no"]:
                chg = 45000.00  # #5 ICICI CHARGE_AFTER_CANCEL
                margin = inst["required_margin_inr"]  # #6 ICICI MARGIN_DIFF
            elif inst["deal_no"] == axis_terms_diff_lc["deal_no"]:
                amt = amt - 500000  # #7 AXIS TERMS_DIFFER

            if status == "CANCELLED" and inst["deal_no"] != icici_closed["deal_no"] and inst["deal_no"] != hdfc_overdue_bg["deal_no"]:
                continue

            lines.append({
                "bank_ref_no": inst["bank_ref_no"],
                "instrument_type": "BG" if inst["kind"] == "ISSUED_BG" else ("SBLC" if inst["kind"] == "SBLC" else "LC"),
                "counterparty_name": inst["counterparty_name"],
                "amount": amt,
                "currency": inst["currency"],
                "issue_date": inst["start_date"],
                "expiry_date": exp,
                "claim_expiry_date": inst["claim_expiry_date"],
                "status": status,
                "charges_period_inr": chg,
                "margin_held_inr": margin,
            })

        # #3 SBI BANK_NOT_SAP
        if b["short_code"] == "SBI":
            lines.append({
                "bank_ref_no": "SBI-BG-2026-0950",
                "instrument_type": "BG",
                "counterparty_name": "State Highways Development Authority",
                "amount": 25000000,
                "currency": "INR",
                "issue_date": (as_of - timedelta(days=120)).isoformat(),
                "expiry_date": (as_of + timedelta(days=240)).isoformat(),
                "claim_expiry_date": (as_of + timedelta(days=330)).isoformat(),
                "status": "OPEN",
                "charges_period_inr": 62500.00,
                "margin_held_inr": 2500000.00,
            })

        bank_stmt_date = (as_of.replace(day=1) - timedelta(days=32)).isoformat() if b["short_code"] == "AXIS" else stmt_date
        open_sum = sum(l["amount"] for l in lines if l["status"] == "OPEN")
        statements.append({
            "bank_id": b["id"],
            "bank_short": b["short_code"],
            "statement_date": bank_stmt_date,
            "limit_sanctioned_inr": b["total_cr"] * CR,
            "limit_used_inr": open_sum,
            "lines": lines,
        })

    # --- Flows (TRM) and FI postings with planted R3 gaps (#9: 2 unposted flows) ---
    flows: List[Dict[str, Any]] = []
    postings: List[Dict[str, Any]] = []
    po_links: List[Dict[str, Any]] = []
    so_links: List[Dict[str, Any]] = []
    fx_rates: List[Dict[str, Any]] = [
        {"currency": "INR", "rate_date": as_of.isoformat(), "inr_per_unit": 1.0, "source": "RBI"},
        {"currency": "USD", "rate_date": as_of.isoformat(), "inr_per_unit": fx_usd, "source": "RBI"},
        {"currency": "EUR", "rate_date": as_of.isoformat(), "inr_per_unit": fx_eur, "source": "RBI"},
        {"currency": "GBP", "rate_date": as_of.isoformat(), "inr_per_unit": 108.50, "source": "RBI"},
    ]

    fi_doc_seq = 510001000
    bank_by_id = {b["id"]: b for b in BANKS}
    unposted_deals: List[str] = []

    for idx, inst in enumerate(instruments):
        dn = inst["deal_no"]
        b = bank_by_id[inst["bank_id"]]
        amt = Decimal(str(inst["amount"]))
        amt_inr = Decimal(str(inst["amount_inr"]))
        curr = inst["currency"]
        sdate = date.fromisoformat(inst["start_date"])
        edate = date.fromisoformat(inst["end_date"])
        is_bg = inst["kind"] in ("ISSUED_BG", "RECEIVED_BG", "SBLC")

        # PO / SO links
        for lref in inst.get("links") or []:
            if str(lref).startswith("45000"):
                po_links.append({
                    "deal_no": dn,
                    "ref_no": lref,
                    "ref_value_inr": float(amt_inr),
                    "ref_party": inst["counterparty_name"],
                })
            elif str(lref).startswith("10020"):
                so_links.append({
                    "deal_no": dn,
                    "ref_no": lref,
                    "ref_value_inr": float(amt_inr),
                    "ref_party": inst["counterparty_name"],
                })

        # 1. NOMINAL flow (1100)
        flows.append({
            "deal_no": dn, "sap_flow_id": "0001", "flow_type": "1100", "category": "NOMINAL",
            "amount": float(amt), "currency": curr, "due_date": inst["start_date"],
            "period_from": inst["start_date"], "period_to": inst["end_date"], "posted": True,
        })

        # 2. REMAINING_CREDIT flow (1860) for open LCs
        if not is_bg and inst.get("status_hint") != "CLOSED":
            flows.append({
                "deal_no": dn, "sap_flow_id": "0002", "flow_type": "1860", "category": "REMAINING_CREDIT",
                "amount": float(amt), "currency": curr, "due_date": inst["end_date"],
                "period_from": inst["start_date"], "period_to": inst["end_date"], "posted": False,
            })

        if inst["direction"] != "ISSUED":
            continue

        # 3. Commission flow (1200) + GST (1210)
        p_from = max(sdate, as_of - timedelta(days=90))
        p_to = min(edate, as_of) if edate > p_from else p_from + timedelta(days=90)
        comm = commission_for_period(amt_inr, inst["commission_rate"], p_from, p_to)
        tax = gst_split(comm, Decimal("0.18"), inter_state=bool(b.get("inter_state")))

        comm_fid = "0003"
        # Plant break #9: skip FI posting on first 2 issued instruments
        plant_unposted = len(unposted_deals) < 2 and idx >= 2 and inst.get("status_hint") != "CLOSED"
        if plant_unposted:
            unposted_deals.append(dn)

        flows.append({
            "deal_no": dn, "sap_flow_id": comm_fid, "flow_type": "1200", "category": "COMMISSION",
            "amount": float(comm), "currency": "INR", "due_date": p_from.isoformat(),
            "period_from": p_from.isoformat(), "period_to": p_to.isoformat(), "posted": not plant_unposted,
        })
        if not plant_unposted:
            fi_doc_seq += 1
            postings.append({
                "deal_no": dn, "sap_flow_id": comm_fid, "fi_doc_no": str(fi_doc_seq),
                "fiscal_year": p_from.year, "line_no": 1, "gl_account": "460210",
                "amount": float(comm), "currency": "INR", "tax_code": "V1",
                "posting_date": p_from.isoformat(), "reference_key": f"TM-{dn}-{comm_fid}",
                "profit_center": inst["profit_center"],
            })

        gst_fid = "0004"
        flows.append({
            "deal_no": dn, "sap_flow_id": gst_fid, "flow_type": "1210", "category": "GST",
            "amount": float(tax["gst"]), "currency": "INR", "due_date": p_from.isoformat(),
            "period_from": p_from.isoformat(), "period_to": p_to.isoformat(), "posted": True,
        })
        fi_doc_seq += 1
        postings.append({
            "deal_no": dn, "sap_flow_id": gst_fid, "fi_doc_no": str(fi_doc_seq),
            "fiscal_year": p_from.year, "line_no": 1, "gl_account": "130510",
            "amount": float(tax["gst"]), "currency": "INR", "tax_code": "V1",
            "posting_date": p_from.isoformat(), "reference_key": f"TM-{dn}-{gst_fid}",
            "profit_center": inst["profit_center"],
        })

        # 4. Margin flow (1300)
        if inst["required_margin_inr"] > 0:
            m_fid = "0005"
            flows.append({
                "deal_no": dn, "sap_flow_id": m_fid, "flow_type": "1300", "category": "MARGIN",
                "amount": inst["required_margin_inr"], "currency": "INR", "due_date": inst["start_date"],
                "period_from": inst["start_date"], "period_to": inst["end_date"], "posted": True,
            })
            fi_doc_seq += 1
            postings.append({
                "deal_no": dn, "sap_flow_id": m_fid, "fi_doc_no": str(fi_doc_seq),
                "fiscal_year": sdate.year, "line_no": 1, "gl_account": "200150",
                "amount": inst["required_margin_inr"], "currency": "INR", "tax_code": None,
                "posting_date": inst["start_date"], "reference_key": f"TM-{dn}-{m_fid}",
                "profit_center": inst["profit_center"],
            })

        # 5. Stamp duty flow (1230) on BGs
        if is_bg:
            sd_amt = float(r2(min(max(amt_inr * Decimal("0.001"), Decimal("500")), Decimal("25000"))))
            sd_fid = "0006"
            flows.append({
                "deal_no": dn, "sap_flow_id": sd_fid, "flow_type": "1230", "category": "STAMP_DUTY",
                "amount": sd_amt, "currency": "INR", "due_date": inst["start_date"],
                "period_from": None, "period_to": None, "posted": True,
            })
            fi_doc_seq += 1
            postings.append({
                "deal_no": dn, "sap_flow_id": sd_fid, "fi_doc_no": str(fi_doc_seq),
                "fiscal_year": sdate.year, "line_no": 1, "gl_account": "460230",
                "amount": sd_amt, "currency": "INR", "tax_code": None,
                "posting_date": inst["start_date"], "reference_key": f"TM-{dn}-{sd_fid}",
                "profit_center": inst["profit_center"],
            })

        # 6. Settlement flow (1410) for closed instruments
        if inst.get("status_hint") == "CLOSED":
            set_fid = "0007"
            set_date = inst.get("cancellation_date") or inst["end_date"]
            flows.append({
                "deal_no": dn, "sap_flow_id": set_fid, "flow_type": "1410", "category": "SETTLEMENT",
                "amount": float(amt), "currency": curr, "due_date": set_date,
                "period_from": None, "period_to": None, "posted": True,
            })
            fi_doc_seq += 1
            postings.append({
                "deal_no": dn, "sap_flow_id": set_fid, "fi_doc_no": str(fi_doc_seq),
                "fiscal_year": date.fromisoformat(set_date).year, "line_no": 1, "gl_account": "200100",
                "amount": float(amt), "currency": curr, "tax_code": None,
                "posting_date": set_date, "reference_key": f"TM-{dn}-{set_fid}",
                "profit_center": inst["profit_center"],
            })

    # Plant break #10: COMMISSION_UNDER on one HDFC BG statement line
    hdfc_stmt = next((s for s in statements if s["bank_short"] == "HDFC"), None)
    if hdfc_stmt:
        for ln in hdfc_stmt["lines"]:
            if ln["status"] == "OPEN" and ln["instrument_type"] == "BG" and ln["bank_ref_no"] != hdfc_comm_over_bg["bank_ref_no"]:
                ln["charges_period_inr"] = float(max(Decimal("0"), r2(Decimal(str(ln["charges_period_inr"])) - Decimal("25000"))))
                break

    return {
        "as_of": as_of.isoformat(),
        "seed": seed,
        "banks": BANKS,
        "users": DEV_USERS,
        "counterparties": counterparties,
        "facility_limits": facility_limits,
        "bank_limits": [
            {k: (float(v) if isinstance(v, Decimal) else v) for k, v in row.items()}
            for row in bank_limits
        ],
        "instruments": instruments,
        "flows": flows,
        "postings": postings,
        "po_links": po_links,
        "so_links": so_links,
        "fx_rates": fx_rates,
        "statements": statements,
        "documents_manifest": docs_manifest,
        "scenario_map": scenario_map,
        "edge_cases": EX_EDGE_CASE_IDS,
        "holiday_calendar": build_holiday_calendar(as_of.year),
        "charge_tariffs": build_charge_tariffs(BANKS, as_of),
        "stamp_duty_rules": build_stamp_duty_rules(as_of),
        "bank_aliases": build_bank_aliases(BANKS),
        "structures": build_structures(instruments, as_of, scenario_map=scenario_map),
        "planted_breaks": [
            {"id": 1, "bank": "HDFC", "type": "SAP_NOT_BANK", "deal_no": hdfc_overdue_bg["deal_no"]},
            {"id": 2, "bank": "HDFC", "type": "COMMISSION_OVER", "deal_no": hdfc_comm_over_bg["deal_no"]},
            {"id": 3, "bank": "SBI", "type": "BANK_NOT_SAP", "bank_ref_no": "SBI-BG-2026-0950"},
            {"id": 4, "bank": "SBI", "type": "TERMS_DIFFER", "deal_no": sbi_terms_diff_bg["deal_no"]},
            {"id": 5, "bank": "ICICI", "type": "CHARGE_AFTER_CANCEL", "deal_no": icici_closed["deal_no"]},
            {"id": 6, "bank": "ICICI", "type": "MARGIN_DIFF", "deal_no": icici_closed["deal_no"]},
            {"id": 7, "bank": "AXIS", "type": "TERMS_DIFFER", "deal_no": axis_terms_diff_lc["deal_no"]},
            {"id": 8, "bank": "KOTAK", "type": "CLEAN", "deal_no": None},
            {"id": 9, "bank": "FI", "type": "FLOW_NOT_POSTED", "count": len(unposted_deals), "deal_nos": unposted_deals},
            {"id": 10, "bank": "FI", "type": "COMMISSION_UNDER", "count": 1},
        ],
    }


def _minimal_pdf_bytes(title: str) -> bytes:
    safe = title.replace("(", "[").replace(")", "]")[:80]
    stream = f"BT /F1 12 Tf 72 720 Td ({safe}) Tj ET".encode("latin-1", errors="replace")
    objs = [
        b"1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
        b"2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
        b"3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n",
        f"4 0 obj << /Length {len(stream)} >> stream\n".encode("ascii") + stream + b"\nendstream endobj\n",
        b"5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for obj in objs:
        offsets.append(len(out))
        out.extend(obj)
    xref = len(out)
    out.extend(f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode("ascii"))
    for off in offsets[1:]:
        out.extend(f"{off:010d} 00000 n \n".encode("ascii"))
    out.extend(f"trailer << /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode("ascii"))
    return bytes(out)


def _write_xlsx(path: Path, sheet_name: str, headers: List[str], rows: List[List[Any]]) -> None:
    import openpyxl

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = sheet_name
    ws.append(headers)
    for row in rows:
        ws.append(row)
    wb.save(path)


def write_dummy_bundle(out_dir: str | Path, as_of: date = date(2027, 3, 24), seed: int = 42) -> Dict[str, Any]:
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    data = generate_dataset(as_of=as_of, seed=seed)
    stamp = as_of.strftime("%Y%m%d")

    (out / "dataset.json").write_text(json.dumps(data, indent=2), encoding="utf-8")
    (out / "facility_limits.json").write_text(json.dumps(data["facility_limits"], indent=2), encoding="utf-8")
    (out / "users.json").write_text(json.dumps(data["users"], indent=2), encoding="utf-8")
    (out / "holiday_calendar.json").write_text(json.dumps(data["holiday_calendar"], indent=2), encoding="utf-8")
    (out / "charge_tariffs.json").write_text(json.dumps(data["charge_tariffs"], indent=2), encoding="utf-8")
    (out / "stamp_duty_rules.json").write_text(json.dumps(data["stamp_duty_rules"], indent=2), encoding="utf-8")
    (out / "bank_aliases.json").write_text(json.dumps(data["bank_aliases"], indent=2), encoding="utf-8")
    (out / "structures.json").write_text(json.dumps(data["structures"], indent=2), encoding="utf-8")

    with (out / "documents_manifest.csv").open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=["deal_no", "doc_type", "doc_date", "file"])
        w.writeheader()
        w.writerows(data["documents_manifest"])

    # Sample PDFs (first 15 docs for fast generation)
    docs_dir = out / "documents"
    docs_dir.mkdir(parents=True, exist_ok=True)
    for d in data["documents_manifest"][:15]:
        pdf_path = docs_dir / d["file"]
        pdf_path.write_bytes(_minimal_pdf_bytes(f"LCBG Sample Document: {d['deal_no']} - {d['doc_type']} ({d['doc_date']})"))

    # SAP-shaped Excel exports matching 05 §2 and config/sap_columns.yaml
    try:
        import openpyxl  # noqa: F401

        bank_bp = {b["id"]: b["bp_no"] for b in data["banks"]}
        cp_bp = {c["id"]: c["bp_no"] for c in data["counterparties"]}

        # 1. deals_<YYYYMMDD>.xlsx
        _write_xlsx(
            out / f"deals_{stamp}.xlsx",
            "Deals",
            [
                "CompanyCode", "TransactionNo", "ProductType", "TransactionType", "ExternalRef",
                "PartnerBank", "PartnerCounterparty", "Amount", "Currency", "StartDate",
                "EndDate", "ClaimExpiryDate", "ProfitCenter", "CostCenter", "CreatedBy", "CheckedBy",
                "ActivityStatus", "Kind", "BgType", "BgStructure", "TolerancePct", "UsanceDays", "MaturityDate",
                "ReleaseDate", "CancellationDate", "MarginPct", "CommissionRate", "MarginFdNo",
                "AutoRenewal", "RenewalMonths", "NonRenewalNoticeDays", "FinalExpiryDate",
                "Ebg", "NeslEbgId", "GoverningRules", "LcPaymentType", "Confirmed", "Revolving",
                "RevolveCount", "RevolutionsUsed", "LatestShipmentDate",
                "Transferable", "ClosedReason",
            ],
            [
                [
                    i["company_code"], i["deal_no"], i["product_type"], i["transaction_type"], i["bank_ref_no"],
                    bank_bp.get(i["bank_id"]), cp_bp.get(i["counterparty_id"]), i["amount"], i["currency"],
                    i["start_date"], i["end_date"], i["claim_expiry_date"], i["profit_center"], i["cost_center"],
                    i["created_by"], i["checked_by"], i.get("activity_status"),
                    i["kind"], i["bg_type"], i.get("bg_structure"), i["tolerance_pct"], i["usance_days"],
                    i["maturity_date"], i["release_date"], i["cancellation_date"], i["margin_pct"],
                    i["commission_rate"], i["margin_fd_no"],
                    bool(i.get("auto_renewal")), i.get("renewal_period_months"), i.get("non_renewal_notice_days"),
                    i.get("final_expiry_date"), bool(i.get("e_bg")), i.get("nesl_ebg_id"),
                    i.get("governing_rules"), i.get("lc_payment_type"), bool(i.get("confirmed")),
                    bool(i.get("revolving")), i.get("revolve_count"), i.get("revolutions_used", 0),
                    i.get("latest_shipment_date"),
                    bool(i.get("transferable")), "NORMAL" if i.get("status_hint") == "CLOSED" else None,
                ]
                for i in data["instruments"]
            ],
        )

        # 2. flows_<YYYYMMDD>.xlsx
        _write_xlsx(
            out / f"flows_{stamp}.xlsx",
            "Flows",
            ["TransactionNo", "FlowSeq", "FlowType", "Category", "Amount", "Currency", "DueDate", "PeriodFrom", "PeriodTo", "Posted"],
            [
                [fl["deal_no"], fl["sap_flow_id"], fl["flow_type"], fl["category"], fl["amount"], fl["currency"], fl["due_date"], fl["period_from"], fl["period_to"], "X" if fl["posted"] else ""]
                for fl in data["flows"]
            ],
        )

        # 3. postings_<YYYYMMDD>.xlsx
        _write_xlsx(
            out / f"postings_{stamp}.xlsx",
            "Postings",
            ["TransactionNo", "FlowSeq", "FIDocNo", "FiscalYear", "LineNo", "GLAccount", "Amount", "Currency", "TaxCode", "PostingDate", "ReferenceKey", "ProfitCenter"],
            [
                [p["deal_no"], p["sap_flow_id"], p["fi_doc_no"], p["fiscal_year"], p["line_no"], p["gl_account"], p["amount"], p["currency"], p["tax_code"], p["posting_date"], p["reference_key"], p["profit_center"]]
                for p in data["postings"]
            ],
        )

        # 4. partners_<YYYYMMDD>.xlsx
        partner_rows: List[List[Any]] = []
        for b in data["banks"]:
            partner_rows.append([b["bp_no"], b["name"], "BANK", b["short_code"], "IN", b["swift_bic"], b["ifsc"], False])
        for c in data["counterparties"]:
            partner_rows.append([c["bp_no"], c["legal_name"], "COUNTERPARTY", None, c["country"], None, None, c["is_government"]])
        _write_xlsx(
            out / f"partners_{stamp}.xlsx",
            "Partners",
            ["BPNo", "Name", "Role", "ShortCode", "Country", "SWIFT", "IFSC", "IsGovernment"],
            partner_rows,
        )

        # 5. po_<YYYYMMDD>.xlsx
        _write_xlsx(
            out / f"po_{stamp}.xlsx",
            "PO",
            ["TransactionNo", "PONumber", "POValue", "VendorName"],
            [[l["deal_no"], l["ref_no"], l["ref_value_inr"], l["ref_party"]] for l in data["po_links"]],
        )

        # 6. so_<YYYYMMDD>.xlsx
        _write_xlsx(
            out / f"so_{stamp}.xlsx",
            "SO",
            ["TransactionNo", "SONumber", "SOValue", "CustomerName"],
            [[l["deal_no"], l["ref_no"], l["ref_value_inr"], l["ref_party"]] for l in data["so_links"]],
        )

        # 7. fx_<YYYYMMDD>.xlsx
        _write_xlsx(
            out / f"fx_{stamp}.xlsx",
            "FX",
            ["Currency", "RateDate", "INRPerUnit", "Source"],
            [[fx["currency"], fx["rate_date"], fx["inr_per_unit"], fx["source"]] for fx in data["fx_rates"]],
        )

        # 8. Bank statements: bankstmt_<BANK>_<YYYYMMDD>.xlsx
        stmt_dir = out / "bank_statements"
        stmt_dir.mkdir(parents=True, exist_ok=True)
        for st in data["statements"]:
            st_stamp = st["statement_date"].replace("-", "")
            _write_xlsx(
                stmt_dir / f"bankstmt_{st['bank_short']}_{st_stamp}.xlsx",
                "Statement",
                ["BankRefNo", "InstrumentType", "CounterpartyName", "Amount", "Currency", "IssueDate", "ExpiryDate", "ClaimExpiryDate", "Status", "ChargesPeriodINR", "MarginHeldINR"],
                [
                    [
                        ln["bank_ref_no"], ln["instrument_type"], ln["counterparty_name"], ln["amount"],
                        ln["currency"], ln["issue_date"], ln["expiry_date"], ln["claim_expiry_date"],
                        ln["status"], ln["charges_period_inr"], ln["margin_held_inr"],
                    ]
                    for ln in st["lines"]
                ],
            )
    except ImportError:
        pass

    return data
