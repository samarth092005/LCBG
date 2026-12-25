"""Build N2/N11 scenario-pinned structure rows (drawings, discrepancies, reductions,
relations, shares, transfers, custody, versions) keyed strictly by scenario_map.

Zero positional indexing (`ilcs[0]`, `bgs[0]`). Real S21 data does NOT use structures.json;
in production, drawings/discrepancies/custody/relations come from TRM flows, portal entry,
and uploaded documents.
"""

from __future__ import annotations

from datetime import date, timedelta
from typing import Any, Dict, List, Optional


def build_structures(
    instruments: List[Dict[str, Any]],
    as_of: date,
    scenario_map: Optional[Dict[str, str]] = None,
) -> Dict[str, Any]:
    sm = scenario_map or {}
    by_deal = {i["deal_no"]: i for i in instruments}

    def _inst(sc_id: str) -> Optional[Dict[str, Any]]:
        dn = sm.get(sc_id)
        return by_deal.get(dn) if dn else None

    rbgs = [i for i in instruments if i["kind"] == "RECEIVED_BG"]
    consortium = [i for i in instruments if i.get("bg_structure") == "CONSORTIUM"]

    # 1. LC Drawings (pinned to scenario deals!)
    lc_drawings: List[Dict[str, Any]] = []

    lc09 = _inst("LC-09")
    if lc09:
        # Clean sight drawing with BoE recorded
        lc_drawings.append({
            "deal_no": lc09["deal_no"], "presentation_no": 1,
            "presentation_date": (as_of - timedelta(days=30)).isoformat(),
            "shipment_date": (as_of - timedelta(days=40)).isoformat(),
            "bl_no": "BL-MAEU-2027-001", "amount": 5000000.0, "currency": "INR", "amount_inr": 5000000.0,
            "payment_type": "SIGHT", "exam_deadline": (as_of - timedelta(days=23)).isoformat(),
            "compliant": True, "paid_date": (as_of - timedelta(days=20)).isoformat(),
            "paid_amount_inr": 5000000.0, "boe_no": "BOE-INNSA-88123", "boe_date": (as_of - timedelta(days=10)).isoformat(),
        })

    lc40 = _inst("LC-40")
    if lc40:
        # A19: Paid drawing missing BoE > 90 days
        lc_drawings.append({
            "deal_no": lc40["deal_no"], "presentation_no": 1,
            "presentation_date": (as_of - timedelta(days=115)).isoformat(),
            "shipment_date": (as_of - timedelta(days=125)).isoformat(),
            "bl_no": "BL-COSU-2026-044", "amount": 7500000.0, "currency": "INR", "amount_inr": 7500000.0,
            "payment_type": "SIGHT", "exam_deadline": (as_of - timedelta(days=108)).isoformat(),
            "compliant": True, "paid_date": (as_of - timedelta(days=105)).isoformat(),
            "paid_amount_inr": 7500000.0, "boe_no": None, "boe_date": None,
        })

    lc24 = _inst("LC-24")
    if lc24:
        # Discrepant drawing
        lc_drawings.append({
            "deal_no": lc24["deal_no"], "presentation_no": 1,
            "presentation_date": (as_of - timedelta(days=12)).isoformat(),
            "shipment_date": (as_of - timedelta(days=28)).isoformat(),
            "bl_no": "BL-HLCU-2027-091", "amount": 4000000.0, "currency": "INR", "amount_inr": 4000000.0,
            "payment_type": "ACCEPTANCE", "exam_deadline": (as_of - timedelta(days=5)).isoformat(),
            "compliant": False, "maturity_date": (as_of + timedelta(days=30)).isoformat(),
        })

    lc10 = _inst("LC-10")
    if lc10 and lc10["kind"] in ("IMPORT_LC", "INLAND_LC"):
        # A18: Overdue usance drawing on IMPORT_LC (never export LC!)
        lc_drawings.append({
            "deal_no": lc10["deal_no"], "presentation_no": 1,
            "presentation_date": (as_of - timedelta(days=100)).isoformat(),
            "shipment_date": (as_of - timedelta(days=110)).isoformat(),
            "bl_no": "BL-MSCU-2026-778", "amount": 6000000.0, "currency": "INR", "amount_inr": 6000000.0,
            "payment_type": "ACCEPTANCE", "compliant": True,
            "accepted_date": (as_of - timedelta(days=95)).isoformat(),
            "maturity_date": (as_of - timedelta(days=5)).isoformat(),
            "paid_date": None,
        })

    lc23 = _inst("LC-23")
    if lc23:
        # V14 over-tolerance payment -> DATA_ISSUE
        over_amt = round(float(lc23["amount"]) * (1.0 + float(lc23.get("tolerance_pct") or 0) + 0.15), 2)
        lc_drawings.append({
            "deal_no": lc23["deal_no"], "presentation_no": 1,
            "presentation_date": (as_of - timedelta(days=15)).isoformat(),
            "shipment_date": (as_of - timedelta(days=25)).isoformat(),
            "bl_no": "BL-OVER-2027-023", "amount": over_amt, "currency": lc23["currency"], "amount_inr": over_amt,
            "payment_type": "SIGHT", "compliant": False,
        })

    el06 = _inst("EL-06")
    if el06:
        # A20: Export LC drawing unrealised past maturity + 30d
        lc_drawings.append({
            "deal_no": el06["deal_no"], "presentation_no": 1,
            "presentation_date": (as_of - timedelta(days=90)).isoformat(),
            "shipment_date": (as_of - timedelta(days=95)).isoformat(),
            "bl_no": "BL-EXP-2026-019", "amount": 250000.0, "currency": "USD", "amount_inr": 21350000.0,
            "payment_type": "NEGOTIATION", "compliant": True,
            "maturity_date": (as_of - timedelta(days=40)).isoformat(),
            "realised_date": None, "shipping_bill_no": "SB-MUM-55210",
        })

    # 2. LC Discrepancies
    lc_discrepancies: List[Dict[str, Any]] = []
    if lc24:
        lc_discrepancies.append({
            "deal_no": lc24["deal_no"], "presentation_no": 1,
            "notice_date": (as_of - timedelta(days=8)).isoformat(),
            "discrepancies": "Late shipment by 3 days; invoice description differs from LC field 45A.",
            "decision": "PENDING", "charges_inr": 4500.0,
        })
    lc25 = _inst("LC-25")
    if lc25:
        lc_discrepancies.append({
            "deal_no": lc25["deal_no"], "presentation_no": 1,
            "notice_date": (as_of - timedelta(days=20)).isoformat(),
            "discrepancies": "Missing signed packing list duplicate.",
            "decision": "WAIVED", "reason": "Goods already cleared at Nhava Sheva.", "charges_inr": 2500.0,
        })

    # 3. BG Reduction schedules (A16 -> BG-09)
    bg_reductions: List[Dict[str, Any]] = []
    bg09 = _inst("BG-09")
    if bg09:
        bg_reductions.append({
            "deal_no": bg09["deal_no"], "due_date": (as_of - timedelta(days=15)).isoformat(),
            "milestone": "Stage 1 Milestone Complete (25% reduction)",
            "new_amount": round(float(bg09["amount"]) * 0.75, 2), "status": "MISSED",
        })
    bg16 = _inst("BG-16")
    if bg16:
        bg_reductions.append({
            "deal_no": bg16["deal_no"], "due_date": (as_of + timedelta(days=90)).isoformat(),
            "milestone": "PAC Issuance (50% reduction)",
            "new_amount": round(float(bg16["amount"]) * 0.5, 2), "status": "PLANNED",
        })

    # 4. Instrument Relations (A21 -> BG-04, counter-guarantee -> BG-37, back-to-back -> LC-38)
    relations: List[Dict[str, Any]] = []
    bg04 = _inst("BG-04")
    bg06 = _inst("BG-06")
    if bg04 and bg06 and bg04["deal_no"] != bg06["deal_no"]:
        relations.append({"from_deal_no": bg04["deal_no"], "to_deal_no": bg06["deal_no"], "relation": "BID_TO_PERFORMANCE"})
    bg37 = _inst("BG-37")
    bg07 = _inst("BG-07")
    if bg37 and bg07 and bg37["deal_no"] != bg07["deal_no"]:
        relations.append({"from_deal_no": bg37["deal_no"], "to_deal_no": bg07["deal_no"], "relation": "COUNTER_GUARANTEE_OF"})
    lc38 = _inst("LC-38")
    el01 = _inst("EL-01")
    if lc38 and el01 and lc38["deal_no"] != el01["deal_no"]:
        relations.append({"from_deal_no": lc38["deal_no"], "to_deal_no": el01["deal_no"], "relation": "BACK_TO_BACK"})

    # 5. LC Transfers (closes N2 partial: lc_transfer > 0 -> LC-39)
    lc_transfers: List[Dict[str, Any]] = []
    lc39 = _inst("LC-39")
    if lc39:
        lc_transfers.append({
            "deal_no": lc39["deal_no"],
            "second_beneficiary": "Konkan Valves & Fittings LLP",
            "amount": round(float(lc39["amount"]) * 0.4, 2),
            "transfer_date": (as_of - timedelta(days=12)).isoformat(),
            "note": "Partial transfer under UCP 600 Art. 38",
        })

    # 6. Consortium BG Shares
    bg_shares: List[Dict[str, Any]] = []
    for cbg in consortium:
        for sh in cbg.get("shares") or []:
            bg_shares.append({
                "deal_no": cbg["deal_no"],
                "bank_id": sh["bank_id"],
                "share_pct": sh["share_pct"],
                "share_amount": sh["share_amount_inr"],
                "bank_ref_no": f"{cbg['bank_ref_no']}-SH{sh['bank_id']}",
            })

    # 7. Custody Log (Received BGs)
    custody_logs: List[Dict[str, Any]] = []
    for rbg in rbgs[:6]:
        custody_logs.append({
            "deal_no": rbg["deal_no"], "holder": "Treasury Safe (HQ Mumbai)",
            "since": (as_of - timedelta(days=30)).isoformat(), "note": "Original hardcopy stored in Fireproof Safe #2",
        })

    # 8. Amendment / Extension Versions (v2+)
    versions: List[Dict[str, Any]] = []
    for sc_id in ("BG-07", "BG-08", "BG-41"):
        b = _inst(sc_id)
        if b:
            versions.append({
                "deal_no": b["deal_no"], "version_no": 2, "change_type": "EXTEND",
                "field": "end_date", "old_value": (as_of + timedelta(days=120)).isoformat(),
                "new_value": b["end_date"], "effective_date": (as_of - timedelta(days=14)).isoformat(),
                "approval_ref": f"APP/TRY/2027/{sc_id}",
            })
    lc17 = _inst("LC-17")
    if lc17:
        versions.append({
            "deal_no": lc17["deal_no"], "version_no": 2, "change_type": "AMEND",
            "field": "latest_shipment_date", "old_value": (as_of + timedelta(days=10)).isoformat(),
            "new_value": (as_of + timedelta(days=40)).isoformat(), "effective_date": (as_of - timedelta(days=7)).isoformat(),
            "approval_ref": "APP/LC/2027/LC-17",
        })

    # 9. Scenario-pinned alert triggers (zero wrong-kind or random deals!)
    alert_triggers: Dict[str, Any] = {
        "a13_export_deal": (_inst("EL-03") or {}).get("deal_no"),
        "a14_revolving_deal": (_inst("LC-35") or {}).get("deal_no"),
        "a17_import_no_docs_deal": (_inst("LC-05") or {}).get("deal_no"),
        "a18_overdue_maturity_deal": (_inst("LC-10") or {}).get("deal_no"),
        "a22_fake_received_bg_deal": (_inst("RB-05") or {}).get("deal_no"),
        "a24_missing_statement_bank": "AXIS",
    }

    return {
        "lc_drawings": lc_drawings,
        "lc_discrepancies": lc_discrepancies,
        "bg_reductions": bg_reductions,
        "relations": relations,
        "lc_transfers": lc_transfers,
        "bg_shares": bg_shares,
        "custody_logs": custody_logs,
        "versions": versions,
        "alert_triggers": alert_triggers,
    }
