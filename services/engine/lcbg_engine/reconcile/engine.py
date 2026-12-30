"""Reconciliation checks R1-R6 per 02_BUSINESS_RULES.md §8 & §12.4."""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Any, Dict, List, Optional, Tuple

from lcbg_engine.derive.calc import commission_break_check, margin_break_check, r2

try:
    from rapidfuzz import fuzz

    def _sim(a: str, b: str) -> float:
        return fuzz.token_sort_ratio(a.lower().strip(), b.lower().strip()) / 100.0
except ImportError:
    from difflib import SequenceMatcher

    def _sim(a: str, b: str) -> float:
        return SequenceMatcher(None, a.lower().strip(), b.lower().strip()).ratio()


def normalise_ref(ref: Optional[str]) -> str:
    if not ref:
        return ""
    return re.sub(r"[^A-Z0-9]", "", ref.upper())


@dataclass
class ReconBreakItem:
    check_id: str  # R1..R6
    break_type: str
    instrument_id: Optional[Any]
    bank_id: Optional[Any]
    statement_line_id: Optional[Any] = None
    field: Optional[str] = None
    sap_value: Optional[str] = None
    bank_value: Optional[str] = None
    diff_inr: Decimal = Decimal("0.00")


def reconcile_statement(
    bank_id: Any,
    sap_instruments: List[Dict[str, Any]],
    statement_lines: List[Dict[str, Any]],
    *,
    statement_limit_used_inr: Optional[Decimal] = None,
    sap_bank_total_used_inr: Optional[Decimal] = None,
    fallback_amount_tol_inr: Decimal = Decimal("1"),
    fallback_date_tol_days: int = 3,
    fallback_name_sim: float = 0.9,
    comm_tol_pct: Decimal = Decimal("0.01"),
    comm_tol_min_inr: Decimal = Decimal("100"),
    margin_tol_pct: Decimal = Decimal("0.01"),
    totals_tol_inr: Decimal = Decimal("1000"),
) -> Tuple[List[Dict[str, Any]], List[ReconBreakItem]]:
    """Run R1, R2, R4, R5, and bank-level limit diff for a bank statement."""
    breaks: List[ReconBreakItem] = []
    match_results: List[Dict[str, Any]] = []

    bank_insts = [i for i in sap_instruments if i.get("bank_id") == bank_id and i.get("direction") == "ISSUED"]

    # Detect DUPLICATE_REF in SAP first (RC-16)
    ref_map: Dict[str, List[Dict[str, Any]]] = {}
    for inst in bank_insts:
        nr = normalise_ref(inst.get("bank_ref_no"))
        if nr:
            ref_map.setdefault(nr, []).append(inst)
    for nr, dups in ref_map.items():
        if len(dups) > 1:
            for d in dups:
                breaks.append(ReconBreakItem(
                    check_id="R1",
                    break_type="DUPLICATE_REF",
                    instrument_id=d.get("id"),
                    bank_id=bank_id,
                    field="bank_ref_no",
                    sap_value=d.get("bank_ref_no"),
                    bank_value=f"{len(dups)} SAP deals share this ref",
                ))

    matched_inst_ids = set()
    matched_stmt_refs = set()

    for line in statement_lines:
        l_ref = normalise_ref(line.get("bank_ref_no"))
        l_amt = Decimal(str(line.get("amount") or 0))
        l_curr = (line.get("currency") or "INR").upper()
        l_issue: Optional[date] = line.get("issue_date")
        l_party = line.get("counterparty_name") or ""
        l_status = (line.get("status") or "OPEN").upper()

        # C9: Strict 1-to-1 statement matching — flag duplicate statement lines with same bank_ref_no
        if l_ref and l_ref in matched_stmt_refs:
            breaks.append(ReconBreakItem(
                check_id="R1",
                break_type="DUPLICATE_STMT_LINE",
                instrument_id=None,
                bank_id=bank_id,
                statement_line_id=line.get("id"),
                field="bank_ref_no",
                sap_value="Already matched 1-to-1",
                bank_value=line.get("bank_ref_no"),
                diff_inr=r2(Decimal(str(line.get("amount_inr") or l_amt))),
            ))
            match_results.append({"line_id": line.get("id"), "instrument_id": None, "method": "DUPLICATE_STMT_LINE"})
            continue

        matched: Optional[Dict[str, Any]] = None
        method = "NONE"

        # Exact normalised bank_ref_no match
        if l_ref and l_ref in ref_map:
            candidates = [c for c in ref_map[l_ref] if c.get("id") not in matched_inst_ids]
            if len(candidates) == 1:
                matched = candidates[0]
                method = "REF"
            elif len(candidates) > 1:
                breaks.append(ReconBreakItem(
                    check_id="R1",
                    break_type="AMBIGUOUS_MATCH",
                    instrument_id=None,
                    bank_id=bank_id,
                    statement_line_id=line.get("id"),
                    field="bank_ref_no",
                    sap_value=f"{len(candidates)} candidates",
                    bank_value=line.get("bank_ref_no"),
                ))
                match_results.append({"line_id": line.get("id"), "instrument_id": None, "method": "AMBIGUOUS"})
                continue

        # Fallback match when ref missing (RC-06 / RC-07)
        if matched is None:
            fb_candidates = []
            for inst in bank_insts:
                if inst.get("id") in matched_inst_ids:
                    continue
                if (inst.get("currency") or "INR").upper() != l_curr:
                    continue
                i_amt = Decimal(str(inst.get("amount") or 0))
                if abs(i_amt - l_amt) > fallback_amount_tol_inr:
                    continue
                i_start = inst.get("start_date")
                if l_issue and i_start and abs((i_start - l_issue).days) > fallback_date_tol_days:
                    continue
                if _sim(inst.get("counterparty_name") or "", l_party) < fallback_name_sim:
                    continue
                fb_candidates.append(inst)
            if len(fb_candidates) == 1:
                matched = fb_candidates[0]
                method = "FALLBACK"
            elif len(fb_candidates) > 1:
                breaks.append(ReconBreakItem(
                    check_id="R1",
                    break_type="AMBIGUOUS_MATCH",
                    instrument_id=None,
                    bank_id=bank_id,
                    statement_line_id=line.get("id"),
                    field="fallback",
                    sap_value=f"{len(fb_candidates)} candidates",
                    bank_value=f"{l_curr} {l_amt} {l_party}",
                ))
                match_results.append({"line_id": line.get("id"), "instrument_id": None, "method": "AMBIGUOUS"})
                continue

        if matched is None:
            if l_status != "CANCELLED":
                breaks.append(ReconBreakItem(
                    check_id="R1",
                    break_type="BANK_NOT_SAP",
                    instrument_id=None,
                    bank_id=bank_id,
                    statement_line_id=line.get("id"),
                    field="bank_ref_no",
                    sap_value=None,
                    bank_value=line.get("bank_ref_no"),
                    diff_inr=r2(Decimal(str(line.get("amount_inr") or l_amt))),
                ))
            match_results.append({"line_id": line.get("id"), "instrument_id": None, "method": "NONE"})
            continue

        matched_inst_ids.add(matched.get("id"))
        if l_ref:
            matched_stmt_refs.add(l_ref)
        match_results.append({"line_id": line.get("id"), "instrument_id": matched.get("id"), "method": method})

        sap_status = matched.get("status", "")
        # SAP open, bank cancelled -> SAP_NOT_BANK
        if sap_status != "CLOSED" and l_status == "CANCELLED":
            breaks.append(ReconBreakItem(
                check_id="R1",
                break_type="SAP_NOT_BANK",
                instrument_id=matched.get("id"),
                bank_id=bank_id,
                statement_line_id=line.get("id"),
                field="status",
                sap_value=sap_status,
                bank_value=l_status,
                diff_inr=r2(Decimal(str(matched.get("amount_inr") or l_amt))),
            ))
        # SAP closed (cancelled), bank still open -> BANK_STILL_OPEN (EX-18)
        elif sap_status == "CLOSED" and l_status == "OPEN":
            breaks.append(ReconBreakItem(
                check_id="R1",
                break_type="BANK_STILL_OPEN",
                instrument_id=matched.get("id"),
                bank_id=bank_id,
                statement_line_id=line.get("id"),
                field="status",
                sap_value=sap_status,
                bank_value=l_status,
                diff_inr=r2(Decimal(str(matched.get("amount_inr") or l_amt))),
            ))

        # R2: Terms match (only when both open)
        if sap_status != "CLOSED" and l_status == "OPEN":
            i_amt = Decimal(str(matched.get("amount") or 0))
            if abs(i_amt - l_amt) > Decimal("1"):
                breaks.append(ReconBreakItem(
                    check_id="R2",
                    break_type="TERMS_DIFFER",
                    instrument_id=matched.get("id"),
                    bank_id=bank_id,
                    statement_line_id=line.get("id"),
                    field="amount",
                    sap_value=str(r2(i_amt)),
                    bank_value=str(r2(l_amt)),
                    diff_inr=r2(l_amt - i_amt),
                ))
            if line.get("expiry_date") and matched.get("end_date") and line["expiry_date"] != matched["end_date"]:
                breaks.append(ReconBreakItem(
                    check_id="R2",
                    break_type="TERMS_DIFFER",
                    instrument_id=matched.get("id"),
                    bank_id=bank_id,
                    statement_line_id=line.get("id"),
                    field="end_date",
                    sap_value=str(matched["end_date"]),
                    bank_value=str(line["expiry_date"]),
                ))
            if line.get("claim_expiry_date") and matched.get("claim_expiry_date") and line["claim_expiry_date"] != matched["claim_expiry_date"]:
                breaks.append(ReconBreakItem(
                    check_id="R2",
                    break_type="TERMS_DIFFER",
                    instrument_id=matched.get("id"),
                    bank_id=bank_id,
                    statement_line_id=line.get("id"),
                    field="claim_expiry_date",
                    sap_value=str(matched["claim_expiry_date"]),
                    bank_value=str(line["claim_expiry_date"]),
                ))

        # R4: Commission / charges check
        stmt_charge = line.get("charges_period_inr")
        if stmt_charge is not None:
            sc = Decimal(str(stmt_charge))
            if sap_status == "CLOSED" and matched.get("cancellation_date") and sc > Decimal("0"):
                breaks.append(ReconBreakItem(
                    check_id="R4",
                    break_type="CHARGE_AFTER_CANCEL",
                    instrument_id=matched.get("id"),
                    bank_id=bank_id,
                    statement_line_id=line.get("id"),
                    field="charges_period_inr",
                    sap_value="0.00",
                    bank_value=str(r2(sc)),
                    diff_inr=r2(sc),
                ))
            elif matched.get("expected_period_commission_inr") is not None:
                exp = Decimal(str(matched["expected_period_commission_inr"]))
                is_brk, diff = commission_break_check(exp, sc, comm_tol_pct, comm_tol_min_inr)
                if is_brk:
                    breaks.append(ReconBreakItem(
                        check_id="R4",
                        break_type="COMMISSION_OVER" if diff > 0 else "COMMISSION_UNDER",
                        instrument_id=matched.get("id"),
                        bank_id=bank_id,
                        statement_line_id=line.get("id"),
                        field="charges_period_inr",
                        sap_value=str(r2(exp)),
                        bank_value=str(r2(sc)),
                        diff_inr=diff,
                    ))

        # R5: Margin check
        stmt_margin = line.get("margin_held_inr")
        if stmt_margin is not None:
            sm = Decimal(str(stmt_margin))
            req_m = Decimal("0") if sap_status == "CLOSED" else Decimal(str(matched.get("required_margin_inr") or 0))
            is_brk, gap = margin_break_check(sm, req_m, margin_tol_pct)
            if is_brk:
                breaks.append(ReconBreakItem(
                    check_id="R5",
                    break_type="MARGIN_DIFF",
                    instrument_id=matched.get("id"),
                    bank_id=bank_id,
                    statement_line_id=line.get("id"),
                    field="margin_held_inr",
                    sap_value=str(r2(req_m)),
                    bank_value=str(r2(sm)),
                    diff_inr=gap,
                ))

    # Open SAP instruments not on bank statement at all -> SAP_NOT_BANK
    for inst in bank_insts:
        if inst.get("status") != "CLOSED" and inst.get("id") not in matched_inst_ids:
            breaks.append(ReconBreakItem(
                check_id="R1",
                break_type="SAP_NOT_BANK",
                instrument_id=inst.get("id"),
                bank_id=bank_id,
                field="bank_ref_no",
                sap_value=inst.get("bank_ref_no"),
                bank_value=None,
                diff_inr=r2(Decimal(str(inst.get("amount_inr") or 0))),
            ))

    # R6 / LIMIT_DIFF: Bank reported limit used vs SAP
    if statement_limit_used_inr is not None and sap_bank_total_used_inr is not None:
        diff = r2(Decimal(str(statement_limit_used_inr)) - Decimal(str(sap_bank_total_used_inr)))
        if abs(diff) > totals_tol_inr:
            breaks.append(ReconBreakItem(
                check_id="R6",
                break_type="LIMIT_DIFF",
                instrument_id=None,
                bank_id=bank_id,
                field="limit_used_inr",
                sap_value=str(r2(Decimal(str(sap_bank_total_used_inr)))),
                bank_value=str(r2(Decimal(str(statement_limit_used_inr)))),
                diff_inr=diff,
            ))

    return match_results, breaks


def reconcile_flows_and_postings(
    flows: List[Dict[str, Any]],
    postings: List[Dict[str, Any]],
    *,
    date_tol_days: int = 5,
) -> List[ReconBreakItem]:
    """R3: Each TRM flow matches exactly one FI posting; flag FLOW_NOT_POSTED, POSTING_NO_FLOW, DUPLICATE_POSTING."""
    breaks: List[ReconBreakItem] = []
    matched_posting_ids = set()

    for fl in flows:
        if fl.get("category") in ("NOMINAL", "REMAINING_CREDIT"):
            continue
        f_amt = Decimal(str(fl.get("amount_inr") or fl.get("amount") or 0))
        f_date: Optional[date] = fl.get("due_date")
        inst_id = fl.get("instrument_id")

        cands = [
            p for p in postings
            if p.get("id") not in matched_posting_ids
            and p.get("instrument_id") == inst_id
            and (p.get("flow_id") == fl.get("id") or (
                p.get("flow_id") is None
                and abs(Decimal(str(p.get("amount") or 0)) - f_amt) <= Decimal("1")
                and (not f_date or not p.get("posting_date") or abs((p["posting_date"] - f_date).days) <= date_tol_days)
            ))
        ]
        if len(cands) == 0:
            breaks.append(ReconBreakItem(
                check_id="R3",
                break_type="FLOW_NOT_POSTED",
                instrument_id=inst_id,
                bank_id=fl.get("bank_id"),
                field="flow_id",
                sap_value=f"{fl.get('sap_flow_id')}: {r2(f_amt)}",
                bank_value="No FI posting",
                diff_inr=r2(f_amt),
            ))
        elif len(cands) == 1:
            matched_posting_ids.add(cands[0].get("id"))
        else:
            for c in cands:
                matched_posting_ids.add(c.get("id"))
            breaks.append(ReconBreakItem(
                check_id="R3",
                break_type="DUPLICATE_POSTING",
                instrument_id=inst_id,
                bank_id=fl.get("bank_id"),
                field="flow_id",
                sap_value=f"{fl.get('sap_flow_id')}: {len(cands)} postings",
                bank_value=str(r2(f_amt)),
                diff_inr=r2(f_amt * (len(cands) - 1)),
            ))

    for p in postings:
        if p.get("id") not in matched_posting_ids:
            breaks.append(ReconBreakItem(
                check_id="R3",
                break_type="POSTING_NO_FLOW",
                instrument_id=p.get("instrument_id"),
                bank_id=p.get("bank_id"),
                field="fi_doc_no",
                sap_value=f"{p.get('fi_doc_no')}",
                bank_value="No matching TRM flow",
                diff_inr=r2(Decimal(str(p.get("amount") or 0))),
            ))

    return breaks


def reconcile_period_totals(
    bank_id: Any,
    tm_total_inr: Decimal,
    fi_total_inr: Decimal,
    bank_total_inr: Decimal,
    tolerance_inr: Decimal = Decimal("1000"),
) -> Optional[ReconBreakItem]:
    """R6: Period tie-out across TRM, FI noted items, and bank statement."""
    if abs(tm_total_inr - bank_total_inr) > tolerance_inr or abs(tm_total_inr - fi_total_inr) > tolerance_inr:
        return ReconBreakItem(
            check_id="R6",
            break_type="TOTALS_DIFF",
            instrument_id=None,
            bank_id=bank_id,
            field="totals_inr",
            sap_value=f"TM={r2(tm_total_inr)} FI={r2(fi_total_inr)}",
            bank_value=f"Bank={r2(bank_total_inr)}",
            diff_inr=r2(bank_total_inr - tm_total_inr),
        )
    return None


def reconcile_outstanding_tieout(
    bank_id: Any,
    *,
    trm_outstanding_inr: Decimal,
    bank_outstanding_stmt_inr: Decimal,
    fi_contingent_inr: Decimal,
    trm_margin_fd_inr: Decimal = Decimal("0"),
    bank_margin_held_inr: Decimal = Decimal("0"),
    trm_commission_inr: Decimal = Decimal("0"),
    bank_commission_debited_inr: Decimal = Decimal("0"),
    expired_open_count: int = 0,
    tolerance_inr: Decimal = Decimal("1000"),
) -> List[Dict[str, Any]]:
    """RC-1..RC-5 month-end tie-out using bank OUTSTANDING statement (not limit used)."""
    checks: List[Tuple[str, str, Decimal, Decimal]] = [
        ("RC-1", "TRM outstanding vs Bank outstanding statement", trm_outstanding_inr, bank_outstanding_stmt_inr),
        ("RC-2", "TRM outstanding vs FI contingent liability", trm_outstanding_inr, fi_contingent_inr),
        ("RC-3", "TRM margin FD vs Bank margin held", trm_margin_fd_inr, bank_margin_held_inr),
        ("RC-4", "TRM commission accrued vs Bank commission debited", trm_commission_inr, bank_commission_debited_inr),
    ]
    results: List[Dict[str, Any]] = []
    for cid, label, sap_val, bank_val in checks:
        diff = r2(bank_val - sap_val)
        results.append({
            "check_id": cid,
            "label": label,
            "bank_id": bank_id,
            "sap_value": str(r2(sap_val)),
            "bank_value": str(r2(bank_val)),
            "diff_inr": str(diff),
            "status": "MATCH" if abs(diff) <= tolerance_inr else "BREAK",
        })
    results.append({
        "check_id": "RC-5",
        "label": "Expired instruments still open past claim period",
        "bank_id": bank_id,
        "sap_value": str(expired_open_count),
        "bank_value": "0",
        "diff_inr": str(expired_open_count),
        "status": "MATCH" if expired_open_count == 0 else "BREAK",
    })
    return results


def reconcile_portal_vs_sap(
    instruments: List[Dict[str, Any]],
) -> List[ReconBreakItem]:
    """N-09: Detect closure drift between TradeVault portal workflow and SAP S21 TRM.

    - PORTAL_CLOSED_SAP_OPEN: Case was marked CLOSED in the portal, but SAP still reports it open
      (risk: ongoing commission charges and blocked NFB limit).
    - SAP_CLOSED_PORTAL_OPEN: SAP reports CLOSED/settled, while portal closure workflow is still open.
    """
    breaks: List[ReconBreakItem] = []
    for inst in instruments:
        sap_status = str(inst.get("sap_status") or inst.get("status") or "").upper()
        portal_status = str(inst.get("portal_status") or inst.get("closure_status") or "").upper()
        portal_closed = bool(inst.get("portal_closed")) or portal_status == "CLOSED"
        sap_closed = sap_status in ("CLOSED", "SETTLED", "CANCELLED")
        amt_inr = inst.get("amount_inr")
        diff = r2(Decimal(str(amt_inr))) if amt_inr is not None else Decimal("0.00")

        if portal_closed and not sap_closed:
            breaks.append(ReconBreakItem(
                check_id="R1",
                break_type="PORTAL_CLOSED_SAP_OPEN",
                instrument_id=inst.get("id") or inst.get("deal_no"),
                bank_id=inst.get("bank_id"),
                field="status",
                sap_value=sap_status or "ACTIVE",
                bank_value="PORTAL_CLOSED",
                diff_inr=diff,
            ))
        elif sap_closed and portal_status and portal_status != "CLOSED":
            breaks.append(ReconBreakItem(
                check_id="R1",
                break_type="SAP_CLOSED_PORTAL_OPEN",
                instrument_id=inst.get("id") or inst.get("deal_no"),
                bank_id=inst.get("bank_id"),
                field="status",
                sap_value=sap_status,
                bank_value=f"PORTAL_{portal_status}",
                diff_inr=Decimal("0.00"),
            ))
    return breaks
