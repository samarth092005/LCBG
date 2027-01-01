"""P2 (INT-05..08, RUL-01, RUL-05, RUL-13, RUL-14): Pure deterministic intake & rule helpers."""

from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal, ROUND_HALF_UP
from typing import Any, Dict, Iterable, List, Optional, Set, Tuple


def check_trm_approval_activity(activities: Iterable[Dict[str, Any]]) -> Dict[str, Any]:
    """INT-05: Map SAP TRM activities (01 = maker, 02 = checker) as Path B approval record."""
    maker_done = False
    checker_done = False
    for act in activities or []:
        code = str(act.get("activity_code") or act.get("code") or "").strip().zfill(2)
        status = str(act.get("status") or "DONE").upper()
        if status in ("CANCELLED", "DELETED", "REJECTED"):
            continue
        if code == "01":
            maker_done = True
        elif code == "02":
            checker_done = True
    return {
        "maker_activity_01": maker_done,
        "checker_activity_02": checker_done,
        "approved": maker_done and checker_done,
        "flag": None if (maker_done and checker_done) else "TRM_CHECKER_02_MISSING",
    }


def match_request_to_trm_deal(
    request: Dict[str, Any],
    trm_deals: List[Dict[str, Any]],
) -> Dict[str, Any]:
    """INT-06: Match order: (1) request_id in external ref, (2) deal_no, (3) bank_ref_no, (4) PO+bank+amount (propose only)."""
    req_id = str(request.get("request_id") or "").strip().upper()
    deal_no = str(request.get("deal_no") or "").strip().upper()
    bank_ref = str(request.get("bank_ref_no") or "").strip().upper()
    po_no = str(request.get("po_no") or "").strip().upper()
    bank = str(request.get("bank_short") or request.get("bank") or "").strip().upper()
    amt = Decimal(str(request.get("amount") or 0))

    if req_id:
        for d in trm_deals:
            ext = str(d.get("external_ref") or d.get("request_id") or "").strip().upper()
            if ext and ext == req_id:
                return {"matched": True, "mode": "AUTO", "method": "REQUEST_ID", "deal_no": d.get("deal_no")}

    if deal_no:
        for d in trm_deals:
            if str(d.get("deal_no") or "").strip().upper() == deal_no:
                return {"matched": True, "mode": "AUTO", "method": "DEAL_NO", "deal_no": d.get("deal_no")}

    if bank_ref:
        for d in trm_deals:
            if str(d.get("bank_ref_no") or "").strip().upper() == bank_ref:
                return {"matched": True, "mode": "AUTO", "method": "BANK_REF", "deal_no": d.get("deal_no")}

    if po_no and bank and amt > 0:
        for d in trm_deals:
            d_po = str(d.get("po_no") or "").strip().upper()
            d_bank = str(d.get("bank_short") or d.get("bank") or "").strip().upper()
            d_amt = Decimal(str(d.get("amount") or 0))
            if d_po == po_no and d_bank == bank and d_amt == amt:
                return {"matched": True, "mode": "PROPOSE_ONLY", "method": "PO_BANK_AMOUNT", "deal_no": d.get("deal_no")}

    return {"matched": False, "mode": "NONE", "method": None, "deal_no": None}


def detect_duplicate_deal(
    candidate: Dict[str, Any],
    existing_deals: List[Dict[str, Any]],
) -> Dict[str, Any]:
    """INT-08: Block duplicate PO + bank + amount with explicit reason; never auto-merge."""
    po_no = str(candidate.get("po_no") or "").strip().upper()
    bank = str(candidate.get("bank_short") or candidate.get("bank") or "").strip().upper()
    amt = Decimal(str(candidate.get("amount") or 0))
    cand_deal = str(candidate.get("deal_no") or "").strip().upper()

    if not (po_no and bank and amt > 0):
        return {"duplicate": False, "conflict_deal_no": None, "reason": None}

    for ex in existing_deals:
        ex_deal = str(ex.get("deal_no") or "").strip().upper()
        if cand_deal and ex_deal == cand_deal:
            continue
        if (
            str(ex.get("po_no") or "").strip().upper() == po_no
            and str(ex.get("bank_short") or ex.get("bank") or "").strip().upper() == bank
            and Decimal(str(ex.get("amount") or 0)) == amt
        ):
            return {
                "duplicate": True,
                "conflict_deal_no": ex.get("deal_no"),
                "reason": f"Duplicate blocked: {po_no} + {bank} + {amt} already exists on {ex.get('deal_no')}.",
            }
    return {"duplicate": False, "conflict_deal_no": None, "reason": None}


def check_r02_legal_name(
    provided_name: str,
    master_legal_name: str,
    *,
    fuzzy_threshold: float = 0.85,
) -> Dict[str, Any]:
    """RUL-01: R02 legal name check vs BP master / PO / contract."""
    p = " ".join(str(provided_name or "").strip().split())
    m = " ".join(str(master_legal_name or "").strip().split())
    if not p:
        return {"status": "FAIL", "rule_id": "R02", "reason": "Legal counterparty name is empty.", "diff": {"provided": p, "master": m}}
    if not m:
        return {"status": "NEEDS_REVIEW", "rule_id": "R02", "reason": "No BP master legal name available to verify.", "diff": {"provided": p, "master": m}}
    if p.lower() == m.lower():
        return {"status": "PASS", "rule_id": "R02", "score": 1.0, "reason": "Exact legal name match.", "diff": None}

    # Simple abbreviation / token overlap fallback (no external dep required)
    try:
        from rapidfuzz import fuzz
        score = round(fuzz.token_sort_ratio(p.lower(), m.lower()) / 100.0, 4)
    except Exception:
        pt = set(p.lower().split())
        mt = set(m.lower().split())
        score = round(len(pt & mt) / max(len(mt), 1), 4)

    if score >= fuzzy_threshold:
        return {
            "status": "NEEDS_REVIEW",
            "rule_id": "R02",
            "score": score,
            "reason": f"Minor name variance vs BP master (score {score}).",
            "diff": {"provided": p, "master": m},
        }
    return {
        "status": "FAIL",
        "rule_id": "R02",
        "score": score,
        "reason": f"'{p}' does not match legal BP name '{m}'.",
        "diff": {"provided": p, "master": m},
    }


def compute_banking_days_remaining(
    start_date: date,
    deadline_days: int,
    as_of: date,
    holidays: Optional[Set[date]] = None,
) -> Tuple[date, int]:
    """RUL-05: Calculate deadline date & remaining banking days excluding weekends & holidays."""
    hols = holidays or set()

    def is_banking_day(d: date) -> bool:
        return d.weekday() < 5 and d not in hols

    cursor = start_date
    counted = 0
    while counted < deadline_days:
        cursor += timedelta(days=1)
        if is_banking_day(cursor):
            counted += 1
    deadline = cursor

    if as_of >= deadline:
        return deadline, 0

    rem = 0
    c = as_of
    while c < deadline:
        c += timedelta(days=1)
        if is_banking_day(c):
            rem += 1
    return deadline, rem


def compute_commission_wasted_from_flows(
    flows: List[Dict[str, Any]],
    stop_date: date,
) -> Dict[str, Any]:
    """RUL-13: Commission wasted = sum of COMMISSION flows dated AFTER stop_date, capped at total paid."""
    total_paid = Decimal("0")
    wasted = Decimal("0")
    for f in flows or []:
        cat = str(f.get("category") or "").upper()
        if cat not in ("COMMISSION", "BG_COMMISSION", "LC_COMMISSION"):
            continue
        amt = Decimal(str(f.get("amount_inr") or f.get("amount") or 0))
        if amt <= 0:
            continue
        total_paid += amt
        raw_d = f.get("due_date") or f.get("posting_date") or f.get("period_from")
        if raw_d:
            try:
                fd = raw_d if isinstance(raw_d, date) else date.fromisoformat(str(raw_d)[:10])
                if fd > stop_date:
                    wasted += amt
            except ValueError:
                pass
    capped = min(wasted, total_paid).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    total_q = total_paid.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    return {
        "total_commission_paid_inr": float(total_q),
        "commission_wasted_inr": float(capped),
        "stop_date": stop_date.isoformat(),
    }


def is_margin_released_proven(
    *,
    margin_held_inr: Decimal | float,
    statement_margin_credit: bool = False,
    docs: Iterable[str] = (),
) -> Dict[str, Any]:
    """RUL-14: Margin released is VERIFIED only with bank statement credit or FD_RELEASE_ADVICE."""
    held = Decimal(str(margin_held_inr or 0))
    doc_set = {str(d).upper() for d in (docs or ())}
    has_advice = "FD_RELEASE_ADVICE" in doc_set or "MARGIN_RELEASE_ADVICE" in doc_set
    if held <= 0:
        return {"verified": True, "reason": "No margin FD held."}
    if statement_margin_credit or has_advice:
        proof = "BANK_STATEMENT_CREDIT" if statement_margin_credit else "FD_RELEASE_ADVICE"
        return {"verified": True, "proof": proof, "reason": f"Margin release proven via {proof}."}
    return {
        "verified": False,
        "proof": None,
        "reason": f"Margin ₹{held} still held — upload FD Release Advice or confirm bank statement credit (RUL-14).",
    }


def evaluate_import_checks(
    deal: Dict[str, Any],
    *,
    path: str = "B",
    as_of: Optional[date] = None,
    has_duplicate: bool = False,
) -> Dict[str, Any]:
    """INT-07: Unified import-check table for Path A (request-first) and Path B (SAP-first)."""
    today = as_of or date.today()
    checks: List[Dict[str, Any]] = []
    kind = str(deal.get("kind") or "").upper()
    is_bg = "BG" in kind

    def add_chk(code: str, ok: bool, detail: str, severity: str = "BLOCK") -> None:
        checks.append({"code": code, "status": "PASS" if ok else ("HOLD" if severity == "BLOCK" else "WARN"), "detail": detail})

    mandatory_ok = bool(deal.get("deal_no") and deal.get("bank_short") and deal.get("amount"))
    add_chk("MANDATORY_FIELDS", mandatory_ok, "deal_no, bank_short, and amount required.")
    add_chk("DUPLICATE_CHECK", not has_duplicate, "Duplicate PO+bank+amount blocked." if has_duplicate else "No duplicate detected.")

    if is_bg:
        add_chk("BG_CLAIM_EXPIRY", bool(deal.get("claim_expiry_date")), "Claim expiry date required for issued BG.", "WARN")
    else:
        r03 = check_r03_lc_dates(
            expiry_date=deal.get("end_date"),
            latest_shipment_date=deal.get("latest_shipment_date"),
            presentation_days=int(deal.get("presentation_days") or 21),
        )
        add_chk("R03_LC_DATES", r03["status"] == "PASS", r03["reason"], "WARN" if r03["status"] == "NEEDS_REVIEW" else "BLOCK")

    if path.upper() == "B":
        trm_appr = check_trm_approval_activity(deal.get("activities") or [])
        add_chk("TRM_APPROVAL_R13", trm_appr["approved"], "Maker 01 + Checker 02 verified." if trm_appr["approved"] else "Missing TRM checker activity 02.")

    has_bank_advice = bool(deal.get("bank_advice_matched"))
    add_chk("BANK_ADVICE_MATCH", has_bank_advice, "Bank advice matches TRM deal." if has_bank_advice else "Awaiting bank advice (MT700/BG).", "WARN")

    blocked = any(c["status"] == "HOLD" for c in checks)
    warns = any(c["status"] == "WARN" for c in checks)
    if blocked:
        next_status = "IMPORTED_CHECKING"
    elif not has_bank_advice:
        next_status = "ISSUED_AWAITING_ADVICE"
    elif warns:
        next_status = "IMPORTED_CHECKING"
    else:
        next_status = "ACTIVE"

    return {"path": path.upper(), "as_of": today.isoformat(), "next_status": next_status, "checks": checks}


def check_r03_lc_dates(
    *,
    expiry_date: Optional[str | date],
    latest_shipment_date: Optional[str | date],
    presentation_days: int = 21,
) -> Dict[str, Any]:
    """RUL-02: R03 check (latest shipment + presentation period <= expiry) for request, MT700, and amendments."""
    if not expiry_date or not latest_shipment_date:
        return {"status": "NEEDS_REVIEW", "rule_id": "R03", "reason": "Expiry or latest shipment date missing — cannot verify presentation window."}
    exp = expiry_date if isinstance(expiry_date, date) else date.fromisoformat(str(expiry_date)[:10])
    ship = latest_shipment_date if isinstance(latest_shipment_date, date) else date.fromisoformat(str(latest_shipment_date)[:10])
    min_exp = ship + timedelta(days=int(presentation_days or 21))
    if min_exp <= exp:
        return {"status": "PASS", "rule_id": "R03", "reason": f"Shipment {ship.isoformat()} + {presentation_days}d fits before expiry {exp.isoformat()}."}
    return {
        "status": "FAIL",
        "rule_id": "R03",
        "reason": f"R03 breach: shipment {ship.isoformat()} + {presentation_days}d ({min_exp.isoformat()}) exceeds expiry {exp.isoformat()}.",
    }


def check_r05_sanction_tariff(
    *,
    bank_short: str,
    kind: str,
    commission_rate_pct: float | Decimal,
    margin_pct: float | Decimal,
    tariffs: List[Dict[str, Any]],
    as_of: Optional[date] = None,
) -> Dict[str, Any]:
    """RUL-03: Compare charged commission/margin against active bank x instrument tariff row."""
    today = as_of or date.today()
    b = str(bank_short or "").upper()
    k = str(kind or "").upper()
    matched = None
    for t in tariffs or []:
        if str(t.get("bank_short") or "").upper() != b:
            continue
        tk = str(t.get("instrument_kind") or "").upper()
        if tk and tk != k:
            continue
        vf = t.get("valid_from")
        vt = t.get("valid_to")
        if vf and today < (vf if isinstance(vf, date) else date.fromisoformat(str(vf)[:10])):
            continue
        if vt and today > (vt if isinstance(vt, date) else date.fromisoformat(str(vt)[:10])):
            continue
        matched = t
        break
    if not matched:
        return {"status": "NEEDS_REVIEW", "rule_id": "R05", "reason": f"No active sanction tariff found for {b} / {k}."}
    c_actual = Decimal(str(commission_rate_pct or 0))
    c_max = Decimal(str(matched.get("commission_rate_pct") or c_actual))
    m_actual = Decimal(str(margin_pct or 0))
    m_req = Decimal(str(matched.get("margin_pct") or m_actual))
    issues: List[str] = []
    if c_actual > c_max:
        issues.append(f"commission {c_actual}% > tariff {c_max}%")
    if m_actual < m_req:
        issues.append(f"margin {m_actual}% < sanctioned {m_req}%")
    if issues:
        return {"status": "FAIL", "rule_id": "R05", "reason": f"R05 tariff break ({b} {k}): " + "; ".join(issues)}
    return {"status": "PASS", "rule_id": "R05", "reason": f"Within sanctioned tariff for {b} / {k}."}


def derive_lc_closure_checks(
    *,
    trm_status: str,
    on_bank_statement: bool,
    remaining_balance_inr: float | Decimal,
    margin_held_inr: float | Decimal,
    docs: Iterable[str] = (),
) -> Dict[str, Any]:
    """RUL-15: Derive LC closure auto-checks from TRM status & bank statement matching."""
    st = str(trm_status or "").upper()
    bal = Decimal(str(remaining_balance_inr or 0))
    margin_res = is_margin_released_proven(margin_held_inr=margin_held_inr, docs=docs)
    return {
        "LC_2": {"done": bal <= 0, "auto": True, "reason": "Balance zero" if bal <= 0 else f"Unutilised balance ₹{bal} remains"},
        "LC_3": {"done": margin_res["verified"], "auto": True, "reason": margin_res["reason"]},
        "LC_5": {"done": st in {"SETTLED", "EXPIRED", "CLOSED", "REVERSED_IN_SAP"}, "auto": True, "reason": f"TRM status: {st or 'UNKNOWN'}"},
        "LC_6": {"done": not on_bank_statement, "auto": True, "reason": "Absent from bank statement" if not on_bank_statement else "Still listed on bank statement"},
    }


def determine_gate_for_action(action: str) -> Optional[Dict[str, Any]]:
    """WF-04: Map lifecycle actions to mandatory approval gates 1..5."""
    mapping = {
        "CREATE": {"gate": 1, "code": "GATE_1_CREATION", "label": "Creation Approval"},
        "AMEND": {"gate": 2, "code": "GATE_2_INCREASE_EXTENSION", "label": "Increase / Extension Approval"},
        "EXTEND": {"gate": 2, "code": "GATE_2_INCREASE_EXTENSION", "label": "Increase / Extension Approval"},
        "DISCREPANCY_WAIVER": {"gate": 3, "code": "GATE_3_DISCREPANCY_WAIVER", "label": "Discrepancy Waiver Approval"},
        "INVOCATION": {"gate": 4, "code": "GATE_4_INVOCATION_RESPONSE", "label": "Invocation Response Approval"},
        "CLOSURE_NO_ORIGINAL": {"gate": 5, "code": "GATE_5_CLOSURE_NO_ORIGINAL", "label": "Closure Without Original Approval"},
    }
    return mapping.get(str(action or "").strip().upper())


def compare_received_bg_with_po(
    bg: Dict[str, Any],
    po: Dict[str, Any],
    *,
    receipt_date: Optional[date] = None,
    as_of: Optional[date] = None,
    holidays: Optional[Set[date]] = None,
) -> Dict[str, Any]:
    """RUL-08: UC3 BG vs PO comparison + 5-business-day verification timer + advance block."""
    mismatches: List[str] = []
    bg_amt = Decimal(str(bg.get("amount_inr") or bg.get("amount") or 0))
    po_req_amt = Decimal(str(po.get("required_bg_amount_inr") or po.get("amount_inr") or 0))
    if po_req_amt > 0 and bg_amt < po_req_amt:
        mismatches.append(f"BG amount ₹{bg_amt} < PO required ₹{po_req_amt}")
    bg_party = str(bg.get("counterparty_name") or "").strip().lower()
    po_party = str(po.get("vendor_name") or "").strip().lower()
    if bg_party and po_party and bg_party != po_party:
        mismatches.append(f"Supplier mismatch: BG '{bg.get('counterparty_name')}' vs PO '{po.get('vendor_name')}'")
    verified = str(bg.get("verification_status") or "").upper() == "CONFIRMED"
    deadline = None
    rem_bd = None
    if receipt_date and as_of:
        dl, rem = compute_banking_days_remaining(receipt_date, 5, as_of, holidays=holidays)
        deadline = dl.isoformat()
        rem_bd = rem
    return {
        "mismatches": mismatches,
        "matches_po": len(mismatches) == 0,
        "verified": verified,
        "advance_blocked": not verified or len(mismatches) > 0,
        "sla_deadline": deadline,
        "banking_days_remaining": rem_bd,
    }
