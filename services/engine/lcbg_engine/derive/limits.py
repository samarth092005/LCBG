"""Bank limit utilisation & what-if check (02_BUSINESS_RULES.md §5, 16 §2)."""

from __future__ import annotations

from decimal import Decimal
from typing import Any, Dict, List, Optional

from lcbg_engine.derive.calc import available_with_interchange, r2, utilisation_metrics


def compute_bank_limits(
    banks: List[Dict[str, Any]],
    facility_limits: List[Dict[str, Any]],
    instruments: List[Dict[str, Any]],
    *,
    count_tolerance: bool = True,
    default_sblc_bucket: str = "BG",
) -> List[Dict[str, Any]]:
    """Compute TOTAL / LC / BG utilisation per bank. Received instruments never use our limit."""
    results: List[Dict[str, Any]] = []
    by_bank_limits: Dict[Any, Dict[str, Dict[str, Any]]] = {}
    for fl in facility_limits:
        by_bank_limits.setdefault(fl["bank_id"], {})[fl["limit_type"]] = fl

    for bank in banks:
        bid = bank["id"]
        fl_map = by_bank_limits.get(bid, {})
        lc_used = Decimal("0")
        bg_used = Decimal("0")
        sblc_bucket = (fl_map.get("BG") or fl_map.get("LC") or {}).get("sblc_bucket") or default_sblc_bucket

        for inst in instruments:
            # C3: Conservatively include DATA_ISSUE deals in used limit until CLOSED.
            if inst.get("status") == "CLOSED":
                continue
            if inst.get("direction") != "ISSUED":
                continue

            # Consortium BG uses per-bank share
            if inst.get("bg_structure") == "CONSORTIUM" and inst.get("shares"):
                for sh in inst["shares"]:
                    if sh["bank_id"] == bid:
                        bg_used += Decimal(str(sh["share_amount_inr"]))
                continue

            if inst.get("bank_id") != bid:
                continue

            kind = inst.get("kind")
            amt_inr = Decimal(str(inst.get("amount_inr") or 0))
            if kind in ("IMPORT_LC", "INLAND_LC"):
                tol = Decimal(str(inst.get("tolerance_pct") or 0)) if count_tolerance else Decimal("0")
                paid = Decimal(str(inst.get("paid_amount_inr") or 0))
                accepted_unpaid = Decimal(str(inst.get("accepted_not_paid_inr") or 0))
                lc_used += max(Decimal("0"), amt_inr * (Decimal("1") + tol) - paid) + accepted_unpaid
            elif kind == "SBLC":
                if sblc_bucket == "LC":
                    lc_used += amt_inr
                else:
                    bg_used += amt_inr
            elif kind == "ISSUED_BG":
                invoked_paid = Decimal(str(inst.get("invoked_paid_inr") or 0))
                bg_used += max(Decimal("0"), amt_inr - invoked_paid)

        total_used = lc_used + bg_used
        for lt, used in (("TOTAL", total_used), ("LC", lc_used), ("BG", bg_used)):
            sanctioned = Decimal(str((fl_map.get(lt) or {}).get("sanctioned_inr") or 0))
            m = utilisation_metrics(sanctioned, used)
            results.append({
                "bank_id": bid,
                "bank_short": bank.get("short_code"),
                "limit_type": lt,
                "sanctioned_inr": r2(sanctioned),
                "used_inr": r2(used),
                "headroom_inr": m["headroom"],
                "utilisation_pct": m["utilisation_pct"],
                "interchangeable": bool((fl_map.get("TOTAL") or fl_map.get(lt) or {}).get("interchangeable")),
                "interchange_cap_inr": (fl_map.get(lt) or {}).get("interchange_cap_inr"),
            })
    return results


def what_if_check(
    bank_id: Any,
    req_type: str,  # "LC" | "BG"
    amount_inr: float | Decimal,
    snapshots: List[Dict[str, Any]],
    instruments: List[Dict[str, Any]],
) -> Dict[str, Any]:
    """What-if check with ordered suggestions: (1) close overdue, (2) interchange, (3) other banks."""
    req = Decimal(str(amount_inr))
    by_bank: Dict[Any, Dict[str, Dict[str, Any]]] = {}
    for s in snapshots:
        by_bank.setdefault(s["bank_id"], {})[s["limit_type"]] = s

    cur = by_bank.get(bank_id, {})
    sub = cur.get(req_type, {})
    other_type = "LC" if req_type == "BG" else "BG"
    other = cur.get(other_type, {})
    tot = cur.get("TOTAL", {})

    sub_headroom = Decimal(str(sub.get("headroom_inr") or 0))
    other_headroom = Decimal(str(other.get("headroom_inr") or 0))
    total_headroom = Decimal(str(tot.get("headroom_inr") or 0))
    interchangeable = bool(tot.get("interchangeable") or sub.get("interchangeable"))

    avail = available_with_interchange(
        sub_headroom, other_headroom, total_headroom, interchangeable, sub.get("interchange_cap_inr")
    )
    direct_pass = (sub_headroom >= req) and (total_headroom >= req)
    suggestions: List[Dict[str, Any]] = []

    if not direct_pass:
        # 1. Close OVERDUE_FOR_CLOSURE / READY_TO_CLOSE at this bank
        closable = [
            i for i in instruments
            if i.get("bank_id") == bank_id
            and i.get("direction") == "ISSUED"
            and i.get("status") in ("OVERDUE_FOR_CLOSURE", "READY_TO_CLOSE")
            and ((req_type == "BG" and i.get("kind") in ("ISSUED_BG", "SBLC")) or (req_type == "LC" and i.get("kind") in ("IMPORT_LC", "INLAND_LC")))
        ]
        if closable:
            frees = sum((Decimal(str(i.get("amount_inr") or 0)) for i in closable), Decimal("0"))
            suggestions.append({
                "kind": "CLOSE_OVERDUE",
                "frees_inr": r2(frees),
                "instruments": [{"deal_no": i.get("deal_no"), "bank_ref_no": i.get("bank_ref_no"), "amount_inr": i.get("amount_inr"), "status": i.get("status")} for i in closable],
            })
        # 2. Interchange from other sub-limit
        if interchangeable and other_headroom > 0 and total_headroom >= req:
            suggestions.append({
                "kind": "INTERCHANGE",
                "from_type": other_type,
                "frees_inr": r2(min(other_headroom, total_headroom)),
            })
        # 3. Other banks with enough headroom
        for other_bid, omap in by_bank.items():
            if other_bid == bank_id:
                continue
            osub = omap.get(req_type, {})
            otot = omap.get("TOTAL", {})
            oh = Decimal(str(osub.get("headroom_inr") or 0))
            oth = Decimal(str(otot.get("headroom_inr") or 0))
            if oh >= req and oth >= req:
                suggestions.append({
                    "kind": "OTHER_BANK",
                    "bank_id": other_bid,
                    "bank_short": osub.get("bank_short"),
                    "headroom_inr": r2(min(oh, oth)),
                })

    return {
        "pass": direct_pass,
        "pass_with_interchange": avail >= req,
        "headroom_after_sublimit": r2(sub_headroom - req),
        "headroom_after_total": r2(total_headroom - req),
        "shortfall_inr": r2(max(Decimal("0"), req - min(sub_headroom, total_headroom))),
        "suggestions": suggestions,
    }
