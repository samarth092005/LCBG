"""Build N2 structure rows (drawings, discrepancies, reductions, relations, shares, custody, versions)
and N3 alert-trigger fixtures so every rule A1-A24 fires at least once on dummy data."""

from __future__ import annotations

from datetime import date, timedelta
from typing import Any, Dict, List


def build_structures(instruments: List[Dict[str, Any]], as_of: date) -> Dict[str, Any]:
    bgs = [i for i in instruments if i["kind"] == "ISSUED_BG" and i.get("status_hint") != "CLOSED"]
    rbgs = [i for i in instruments if i["kind"] == "RECEIVED_BG"]
    ilcs = [i for i in instruments if i["kind"] == "IMPORT_LC"]
    elcs = [i for i in instruments if i["kind"] == "EXPORT_LC"]
    consortium = [i for i in instruments if i.get("bg_structure") == "CONSORTIUM"]

    # 1. LC Drawings (sight, usance overdue for A18, paid missing BoE > 90d for A19, export unrealised for A20)
    lc_drawings: List[Dict[str, Any]] = []
    if len(ilcs) >= 4:
        # Sight drawing with BoE recorded
        lc_drawings.append({
            "deal_no": ilcs[0]["deal_no"], "presentation_no": 1,
            "presentation_date": (as_of - timedelta(days=30)).isoformat(),
            "shipment_date": (as_of - timedelta(days=40)).isoformat(),
            "bl_no": "BL-MAEU-2027-001", "amount": 5000000.0, "currency": "INR", "amount_inr": 5000000.0,
            "payment_type": "SIGHT", "exam_deadline": (as_of - timedelta(days=23)).isoformat(),
            "compliant": True, "paid_date": (as_of - timedelta(days=20)).isoformat(),
            "paid_amount_inr": 5000000.0, "boe_no": "BOE-INNSA-88123", "boe_date": (as_of - timedelta(days=10)).isoformat(),
        })
        # Paid drawing missing BoE > 90 days -> triggers A19
        lc_drawings.append({
            "deal_no": ilcs[1]["deal_no"], "presentation_no": 1,
            "presentation_date": (as_of - timedelta(days=115)).isoformat(),
            "shipment_date": (as_of - timedelta(days=125)).isoformat(),
            "bl_no": "BL-COSU-2026-044", "amount": 7500000.0, "currency": "INR", "amount_inr": 7500000.0,
            "payment_type": "SIGHT", "exam_deadline": (as_of - timedelta(days=108)).isoformat(),
            "compliant": True, "paid_date": (as_of - timedelta(days=105)).isoformat(),
            "paid_amount_inr": 7500000.0, "boe_no": None, "boe_date": None,
        })
        # Discrepant drawing
        lc_drawings.append({
            "deal_no": ilcs[2]["deal_no"], "presentation_no": 1,
            "presentation_date": (as_of - timedelta(days=12)).isoformat(),
            "shipment_date": (as_of - timedelta(days=28)).isoformat(),
            "bl_no": "BL-HLCU-2027-091", "amount": 4000000.0, "currency": "INR", "amount_inr": 4000000.0,
            "payment_type": "ACCEPTANCE", "exam_deadline": (as_of - timedelta(days=5)).isoformat(),
            "compliant": False, "maturity_date": (as_of + timedelta(days=30)).isoformat(),
        })
        # Usance drawing overdue -> A18
        lc_drawings.append({
            "deal_no": ilcs[3]["deal_no"], "presentation_no": 1,
            "presentation_date": (as_of - timedelta(days=100)).isoformat(),
            "shipment_date": (as_of - timedelta(days=110)).isoformat(),
            "bl_no": "BL-MSCU-2026-778", "amount": 6000000.0, "currency": "INR", "amount_inr": 6000000.0,
            "payment_type": "ACCEPTANCE", "compliant": True,
            "accepted_date": (as_of - timedelta(days=95)).isoformat(),
            "maturity_date": (as_of - timedelta(days=5)).isoformat(),
            "paid_date": None,
        })

    if elcs:
        # Export LC drawing unrealised past maturity + 30d -> A20
        lc_drawings.append({
            "deal_no": elcs[0]["deal_no"], "presentation_no": 1,
            "presentation_date": (as_of - timedelta(days=90)).isoformat(),
            "shipment_date": (as_of - timedelta(days=95)).isoformat(),
            "bl_no": "BL-EXP-2026-019", "amount": 250000.0, "currency": "USD", "amount_inr": 21350000.0,
            "payment_type": "NEGOTIATION", "compliant": True,
            "maturity_date": (as_of - timedelta(days=40)).isoformat(),
            "realised_date": None, "shipping_bill_no": "SB-MUM-55210",
        })

    # 2. LC Discrepancies
    lc_discrepancies: List[Dict[str, Any]] = []
    if len(ilcs) >= 3:
        lc_discrepancies.append({
            "deal_no": ilcs[2]["deal_no"], "presentation_no": 1,
            "notice_date": (as_of - timedelta(days=8)).isoformat(),
            "discrepancies": "Late shipment by 3 days; invoice description differs from LC field 45A.",
            "decision": "PENDING", "charges_inr": 4500.0,
        })
    if len(ilcs) >= 5:
        lc_discrepancies.append({
            "deal_no": ilcs[4]["deal_no"], "presentation_no": 1,
            "notice_date": (as_of - timedelta(days=20)).isoformat(),
            "discrepancies": "Missing signed packing list duplicate.",
            "decision": "WAIVED", "reason": "Goods already cleared at Nhava Sheva.", "charges_inr": 2500.0,
        })

    # 3. BG Reduction schedules (one MISSED -> triggers A16)
    bg_reductions: List[Dict[str, Any]] = []
    if len(bgs) >= 2:
        bg_reductions.append({
            "deal_no": bgs[0]["deal_no"], "due_date": (as_of - timedelta(days=15)).isoformat(),
            "milestone": "Stage 1 Milestone Complete (25% reduction)",
            "new_amount": round(float(bgs[0]["amount"]) * 0.75, 2), "status": "MISSED",
        })
        bg_reductions.append({
            "deal_no": bgs[1]["deal_no"], "due_date": (as_of + timedelta(days=90)).isoformat(),
            "milestone": "PAC Issuance (50% reduction)",
            "new_amount": round(float(bgs[1]["amount"]) * 0.5, 2), "status": "PLANNED",
        })

    # 4. Instrument Relations (BID_TO_PERFORMANCE triggers A21, BACK_TO_BACK, COUNTER_GUARANTEE_OF, REPLACED_BY)
    relations: List[Dict[str, Any]] = []
    if len(bgs) >= 6:
        relations.append({"from_deal_no": bgs[2]["deal_no"], "to_deal_no": bgs[3]["deal_no"], "relation": "BID_TO_PERFORMANCE"})
        relations.append({"from_deal_no": bgs[4]["deal_no"], "to_deal_no": bgs[5]["deal_no"], "relation": "COUNTER_GUARANTEE_OF"})
    if len(ilcs) >= 6 and elcs:
        relations.append({"from_deal_no": ilcs[5]["deal_no"], "to_deal_no": elcs[0]["deal_no"], "relation": "BACK_TO_BACK"})

    # 5. Consortium BG Shares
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

    # 6. Custody Log (Received BGs & Issued originals)
    custody_logs: List[Dict[str, Any]] = []
    for rbg in rbgs[:6]:
        custody_logs.append({
            "deal_no": rbg["deal_no"], "holder": "Treasury Safe (HQ Mumbai)",
            "since": (as_of - timedelta(days=30)).isoformat(), "note": "Original hardcopy stored in Fireproof Safe #2",
        })

    # 7. Amendment / Extension Versions (version_no > 1)
    versions: List[Dict[str, Any]] = []
    for bg in bgs[:3]:
        versions.append({
            "deal_no": bg["deal_no"], "version_no": 2, "change_type": "EXTEND",
            "field": "end_date", "old_value": (as_of + timedelta(days=120)).isoformat(),
            "new_value": bg["end_date"], "effective_date": (as_of - timedelta(days=14)).isoformat(),
            "approval_ref": "APP/TRY/2027/041",
        })
    if len(ilcs) >= 2:
        versions.append({
            "deal_no": ilcs[0]["deal_no"], "version_no": 2, "change_type": "AMEND",
            "field": "latest_shipment_date", "old_value": (as_of + timedelta(days=10)).isoformat(),
            "new_value": (as_of + timedelta(days=40)).isoformat(), "effective_date": (as_of - timedelta(days=7)).isoformat(),
            "approval_ref": "APP/LC/2027/018",
        })

    # 8. Explicit alert-trigger metadata for A13, A14, A17, A18, A22, A24
    alert_triggers: Dict[str, Any] = {
        "a13_export_deal": elcs[1]["deal_no"] if len(elcs) >= 2 else None,
        "a14_revolving_deal": ilcs[6]["deal_no"] if len(ilcs) >= 7 else None,
        "a17_import_no_docs_deal": ilcs[7]["deal_no"] if len(ilcs) >= 8 else None,
        "a18_overdue_maturity_deal": ilcs[3]["deal_no"] if len(ilcs) >= 4 else None,
        "a22_fake_received_bg_deal": next((r["deal_no"] for r in rbgs if r.get("verification_failed")), rbgs[0]["deal_no"] if rbgs else None),
        "a24_missing_statement_bank": "AXIS",
    }

    return {
        "lc_drawings": lc_drawings,
        "lc_discrepancies": lc_discrepancies,
        "bg_reductions": bg_reductions,
        "relations": relations,
        "bg_shares": bg_shares,
        "custody_logs": custody_logs,
        "versions": versions,
        "alert_triggers": alert_triggers,
    }
