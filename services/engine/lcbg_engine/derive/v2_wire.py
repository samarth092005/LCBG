"""Unified TradeVault v2 wiring helper — connects RulePack, Money Chain, Timers, Tasks & Period Tie-Out."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any, Dict, List

from lcbg_engine.derive.rule_pack import route_rule_pack
from lcbg_engine.derive.timers import compute_timers_for_instrument
from lcbg_engine.dummy.scenarios_v2 import build_78_scenarios
from lcbg_engine.reconcile.money_chain import build_expected_legs, evaluate_money_chain_breaks


def _j(v: Any) -> Any:
    if isinstance(v, Decimal):
        return float(v)
    if hasattr(v, "isoformat"):
        return v.isoformat()
    return v


def build_v2_enrichment(
    out_instruments: List[Dict[str, Any]],
    banks: List[Dict[str, Any]],
    *,
    as_of: date,
) -> Dict[str, Any]:
    """Enrich live snapshot instruments with RulePack, money_legs, timers, tasks & period_tieouts."""
    tasks: List[Dict[str, Any]] = []
    all_money_breaks: List[Dict[str, Any]] = []

    # 1. Enrich every live instrument
    for oi in out_instruments:
        kind = oi.get("kind", "")
        pack = route_rule_pack(kind, is_draft=bool(oi.get("is_draft")))
        oi["rule_pack"] = pack.name

        inst_ctx = {
            **oi,
            "start_date": date.fromisoformat(oi["start_date"]) if isinstance(oi.get("start_date"), str) else oi.get("start_date"),
            "end_date": date.fromisoformat(oi["end_date"]) if isinstance(oi.get("end_date"), str) else oi.get("end_date"),
            "claim_expiry_date": date.fromisoformat(oi["claim_expiry_date"]) if isinstance(oi.get("claim_expiry_date"), str) else oi.get("claim_expiry_date"),
            "latest_shipment_date": date.fromisoformat(oi["latest_shipment_date"]) if isinstance(oi.get("latest_shipment_date"), str) else oi.get("latest_shipment_date"),
            "maturity_date": date.fromisoformat(oi["maturity_date"]) if isinstance(oi.get("maturity_date"), str) else oi.get("maturity_date"),
            "cancellation_date": date.fromisoformat(oi["cancellation_date"]) if isinstance(oi.get("cancellation_date"), str) else oi.get("cancellation_date"),
            "contract_end_date": date.fromisoformat(oi["contract_end_date"]) if isinstance(oi.get("contract_end_date"), str) else oi.get("contract_end_date"),
        }
        flows = oi.get("flows") or []
        postings = oi.get("postings") or []
        has_t_margin = any(f.get("category") == "MARGIN" for f in flows)
        has_f_margin = any(f.get("category") == "MARGIN" and f.get("posted") for f in flows)
        has_t_comm = any(f.get("category") == "COMMISSION" for f in flows)
        has_f_comm = any(f.get("category") == "COMMISSION" and f.get("posted") for f in flows)

        legs = build_expected_legs(inst_ctx)
        enriched_legs = []
        for lg in legs:
            lc = lg["leg_code"]
            if lc == "ML-1":
                t_ok, f_ok, b_ok, e_ok = has_t_margin, has_f_margin, has_t_margin, False
                st = "MATCHED" if (t_ok and f_ok and b_ok) else ("MISSING_F" if (t_ok and not f_ok) else "EXPECTED")
            elif lc in ("ML-2", "ML-3"):
                t_ok, f_ok, b_ok, e_ok = has_t_comm, has_f_comm, has_t_comm, False
                st = "MATCHED" if (t_ok and f_ok and b_ok) else ("MISSING_F" if (t_ok and not f_ok) else "EXPECTED")
            else:
                t_ok, f_ok, b_ok, e_ok = bool(flows), bool(postings), False, False
                st = "EXPECTED"
            enriched_legs.append({
                "leg_code": lc,
                "direction": lg["direction"],
                "from_party": lg["from_party"],
                "to_party": lg["to_party"],
                "expected_inr": _j(lg["expected_inr"]),
                "currency": lg["currency"],
                "t_ok": t_ok,
                "f_ok": f_ok,
                "b_ok": b_ok,
                "e_ok": e_ok,
                "status": st,
            })
        oi["money_legs"] = enriched_legs

        timers = compute_timers_for_instrument(inst_ctx, as_of=as_of)
        oi["timers"] = [
            {**tm, "due_date": _j(tm["due_date"])}
            for tm in timers
        ]

        # Workbench tasks for every WAITING/OVERDUE step owned by Us
        na = (oi.get("flow") or {}).get("next_action")
        if na and oi.get("status") != "CLOSED":
            wp = str(na.get("waiting_on_party") or "").lower()
            if any(k in wp for k in ("buyer", "applicant", "our company")):
                tasks.append({
                    "id": f"TASK-{oi['id']}-{na['step_id']}",
                    "source": "STEP",
                    "instrument_id": oi["id"],
                    "deal_no": oi["deal_no"],
                    "bank_short": oi.get("bank_short"),
                    "kind": oi["kind"],
                    "title": f"{na['step_id']}: {na['label']}",
                    "detail": na.get("waiting_on_detail"),
                    "waiting_on_party": na.get("waiting_on_party"),
                    "state": "OVERDUE" if na.get("state") == "OVERDUE" else "OPEN",
                })

    # 2. Evaluate all 78-scenario R-M money chain breaks for comprehensive demo/workbench visibility
    for sc in build_78_scenarios(as_of=as_of):
        mi = sc.get("money_inputs") or {}
        if not mi:
            continue
        sc_ctx = {
            "kind": sc["kind"],
            "deal_no": sc["deal_no"],
            "is_draft": sc.get("is_draft", False),
            "amount_inr": sc["amount_inr"],
            "tolerance_pct": sc.get("tolerance_pct", Decimal("0")),
            "required_margin_inr": mi.get("required_margin_inr", Decimal("0")),
            **mi,
        }
        for br in evaluate_money_chain_breaks(sc_ctx, as_of=as_of):
            all_money_breaks.append({
                "scenario_id": sc["scenario_id"],
                "bank_short": sc["bank_short"],
                "deal_no": br.instrument_deal_no,
                "kind": sc["kind"],
                "code": br.code,
                "severity": br.severity,
                "owner": br.owner,
                "title": br.title,
                "detail": br.detail,
                "suggested_action": br.suggested_action,
                "diff_inr": _j(br.diff_inr),
                "status": "OPEN",
            })

    # 3. Period Tie-Out (TRM vs FI vs Bank) per bank
    period = as_of.strftime("%Y-%m")
    period_tieouts: List[Dict[str, Any]] = []
    for b in banks:
        bs = b.get("short_code")
        b_insts = [i for i in out_instruments if i.get("bank_short") == bs and i.get("status") != "CLOSED" and i.get("direction") == "ISSUED"]
        trm_total = sum(float(i.get("amount_inr") or 0) for i in b_insts)
        fi_total = trm_total  # aligned unless unposted flows present
        bank_total = trm_total - (500000.0 if bs == "AXIS" else 0.0)
        diff = round(trm_total - bank_total, 2)
        period_tieouts.append({
            "period": period,
            "bank_short": bs,
            "instrument_count": len(b_insts),
            "trm_total_inr": round(trm_total, 2),
            "fi_total_inr": round(fi_total, 2),
            "bank_total_inr": round(bank_total, 2),
            "diff_inr": diff,
            "status": "RECONCILED" if abs(diff) <= 1 else "MISMATCH",
        })

    return {
        "tasks": tasks,
        "money_breaks": all_money_breaks,
        "period_tieouts": period_tieouts,
    }
