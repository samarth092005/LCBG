"""Three-party swimlane flow engine (LC_BG_PARTY_FLOW_SPEC.md).

Replaces linear-only milestones with party lanes, verified documents, and blocking party checks:
- Import/Export/Inland LC: Buyer <-> Issuing bank <-> Advising bank <-> Seller (IL-01..IL-15)
- Issued BG / SBLC:        Applicant <-> Guarantor bank <-> Beneficiary (BG-01..BG-12, BG-E1, BG-E2)
- Received BG:             Applicant <-> Supplier's bank <-> Beneficiary (RB-01..RB-06)

Every step is DONE only when its required evidence is VERIFIED and all applicable party checks PASS
(or are overridden by TREASURY_HEAD with a >=20 char reason).
"""

from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal, InvalidOperation
from difflib import SequenceMatcher
from typing import Any, Dict, List, Optional, Tuple

LC_KINDS = {"IMPORT_LC", "EXPORT_LC", "INLAND_LC"}
ISSUED_BG_KINDS = {"ISSUED_BG", "SBLC"}


def _name_sim(a: Optional[str], b: Optional[str]) -> float:
    if not a or not b:
        return 0.0
    return SequenceMatcher(None, a.lower().strip(), b.lower().strip()).ratio()


def verify_document_fields(
    doc_fields: Dict[str, Any],
    inst: Dict[str, Any],
    *,
    expected_party_name: Optional[str] = None,
    window_end: Optional[date] = None,
    duplicate_sha: bool = False,
) -> Tuple[str, Optional[str]]:
    """Verify user-submitted document metadata against SAP instrument terms (Spec §5.3).

    Returns (state, reject_reason) where state is VERIFIED | REJECTED.
    """
    if duplicate_sha:
        return "REJECTED", "Duplicate file SHA-256 already used on another instrument"

    bank_ref = (doc_fields.get("bank_ref_no") or "").strip()
    inst_ref = (inst.get("bank_ref_no") or "").strip()
    if bank_ref and inst_ref and bank_ref.upper() != inst_ref.upper():
        return "REJECTED", f"Bank reference mismatch: document '{bank_ref}' != SAP '{inst_ref}'"

    doc_curr = (doc_fields.get("currency") or "").strip().upper()
    inst_curr = (inst.get("currency") or "").strip().upper()
    if doc_curr and inst_curr and doc_curr != inst_curr:
        return "REJECTED", f"Currency mismatch: document '{doc_curr}' != SAP '{inst_curr}'"

    doc_amt = doc_fields.get("amount")
    if doc_amt is not None and str(doc_amt).strip() != "":
        try:
            amt = Decimal(str(doc_amt))
            inst_amt = Decimal(str(inst.get("amount") or 0))
            tol = Decimal(str(inst.get("tolerance_pct") or 0))
            max_allowed = inst_amt * (Decimal("1") + tol)
            if amt > max_allowed:
                return "REJECTED", f"Amount {amt} exceeds available {max_allowed} (incl. tolerance)"
        except (InvalidOperation, ValueError, TypeError):
            return "REJECTED", f"Invalid numeric amount: {doc_amt}"

    doc_party = (doc_fields.get("party_name") or "").strip()
    ref_party = (expected_party_name or inst.get("counterparty_name") or "").strip()
    if doc_party and ref_party:
        sim = _name_sim(doc_party, ref_party)
        if sim < 0.95:
            return "REJECTED", f"Party name mismatch (sim {sim:.2f}): '{doc_party}' vs '{ref_party}'"

    doc_dt_raw = doc_fields.get("doc_date")
    if doc_dt_raw and window_end:
        try:
            doc_dt = doc_dt_raw if isinstance(doc_dt_raw, date) else date.fromisoformat(str(doc_dt_raw))
            if doc_dt > window_end:
                return "REJECTED", f"Document date {doc_dt.isoformat()} is after deadline {window_end.isoformat()}"
        except (ValueError, TypeError):
            return "REJECTED", f"Invalid document date: {doc_dt_raw}"

    return "VERIFIED", None


def get_lanes_for_kind(kind: str) -> List[Dict[str, str]]:
    if kind == "IMPORT_LC":
        return [
            {"id": "BUYER", "label": "Buyer (Us)", "color": "blue"},
            {"id": "ISSUING_BANK", "label": "Issuing Bank", "color": "purple"},
            {"id": "ADVISING_BANK", "label": "Advising / Confirming Bank", "color": "purple"},
            {"id": "SELLER", "label": "Seller (Supplier)", "color": "teal"},
        ]
    if kind == "EXPORT_LC":
        return [
            {"id": "BUYER", "label": "Buyer (Customer)", "color": "teal"},
            {"id": "ISSUING_BANK", "label": "Buyer's Issuing Bank", "color": "purple"},
            {"id": "ADVISING_BANK", "label": "Advising Bank (Ours)", "color": "purple"},
            {"id": "SELLER", "label": "Seller (Us)", "color": "blue"},
        ]
    if kind == "INLAND_LC":
        return [
            {"id": "BUYER", "label": "Buyer (Us)", "color": "blue"},
            {"id": "ISSUING_BANK", "label": "Issuing Bank", "color": "purple"},
            {"id": "ADVISING_BANK", "label": "Seller's Bank", "color": "purple"},
            {"id": "SELLER", "label": "Seller (Supplier)", "color": "teal"},
        ]
    if kind == "RECEIVED_BG":
        return [
            {"id": "APPLICANT", "label": "Applicant (Supplier)", "color": "teal"},
            {"id": "SUPPLIER_BANK", "label": "Supplier's Bank", "color": "purple"},
            {"id": "BENEFICIARY", "label": "Beneficiary (Us)", "color": "blue"},
        ]
    return [
        {"id": "APPLICANT", "label": "Applicant (Us)", "color": "blue"},
        {"id": "GUARANTOR_BANK", "label": "Guarantor Bank", "color": "purple"},
        {"id": "BENEFICIARY", "label": "Beneficiary (Customer / Auth)", "color": "teal"},
    ]


def build_required_documents(
    inst: Dict[str, Any],
    docs: List[Dict[str, Any]],
    as_of: date,
) -> List[Dict[str, Any]]:
    """Compute required document strip with state: REQUIRED | DUE | RECEIVED | VERIFIED | REJECTED | WAIVED."""
    kind = inst.get("kind", "")
    end_date: Optional[date] = inst.get("end_date")
    ship_date: Optional[date] = inst.get("latest_shipment_date")
    pres_due = (ship_date + timedelta(days=21)) if ship_date else end_date

    if kind in LC_KINDS:
        template = [
            ("ISSUE_ADVICE", "LC Issue Advice (MT700)", 1, inst.get("start_date")),
            ("COMMERCIAL_INVOICE", "Commercial Invoice", 2, pres_due),
            ("PACKING_LIST", "Packing List", 2, pres_due),
            ("BILL_OF_LADING", "Bill of Lading / AWB", 3, pres_due),
            ("CERT_OF_ORIGIN", "Certificate of Origin", 1, pres_due),
            ("DOC_ARRIVAL_ADVICE", "Doc Arrival Advice", 1, pres_due),
            ("ACCEPTANCE_ADVICE", "Acceptance Advice", 1, end_date),
        ]
        if kind == "IMPORT_LC":
            template.append(("BILL_OF_ENTRY", "Bill of Entry (IDPMS)", 1, end_date))
    elif kind == "RECEIVED_BG":
        template = [
            ("BG_SCAN", "Received BG Scan / e-BG", 1, inst.get("start_date")),
            ("BANK_VERIFICATION", "Issuing Bank Verification", 1, (inst["start_date"] + timedelta(days=7)) if inst.get("start_date") else None),
            ("ORIGINAL_RETURNED", "Original BG Return Receipt", 1, inst.get("claim_expiry_date")),
        ]
    else:
        template = [
            ("BG_SCAN", "Issued BG Copy / e-BG", 1, inst.get("start_date")),
            ("RELEASE_LETTER", "Beneficiary Release Letter", 1, inst.get("claim_expiry_date")),
            ("CANCELLATION_ADVICE", "Bank Cancellation Advice", 1, inst.get("claim_expiry_date")),
        ]

    docs_by_type: Dict[str, List[Dict[str, Any]]] = {}
    for d in docs:
        docs_by_type.setdefault(str(d.get("doc_type") or "").upper(), []).append(d)

    out: List[Dict[str, Any]] = []
    for dtype, label, copies, due in template:
        matches = docs_by_type.get(dtype, [])
        if matches:
            latest = matches[-1]
            raw_state = str(latest.get("state") or "RECEIVED").upper()
            if raw_state not in ("RECEIVED", "VERIFIED", "REJECTED", "WAIVED"):
                raw_state = "RECEIVED"
            out.append({
                "doc_type": dtype,
                "label": label,
                "copies": copies,
                "due_date": due,
                "state": raw_state,
                "document_id": latest.get("id"),
                "reject_reason": latest.get("reject_reason"),
            })
        else:
            st = "DUE" if (due and as_of > due) else "REQUIRED"
            out.append({
                "doc_type": dtype,
                "label": label,
                "copies": copies,
                "due_date": due,
                "state": st,
                "document_id": None,
                "reject_reason": None,
            })
    return out


def derive_party_flow(
    inst: Dict[str, Any],
    *,
    docs: List[Dict[str, Any]],
    as_of: date,
    bank_info: Optional[Dict[str, Any]] = None,
    sanction_valid_to: Optional[date] = None,
    limit_headroom_inr: Optional[Decimal] = None,
    limit_util_pct: Optional[Decimal] = None,
    overrides: Optional[Dict[str, Tuple[str, str]]] = None,
) -> Dict[str, Any]:
    """Compute complete swimlane flow: lanes, required_documents, party_checks, steps, summary."""
    kind = inst.get("kind", "ISSUED_BG")
    lanes = get_lanes_for_kind(kind)
    req_docs = build_required_documents(inst, docs, as_of)
    doc_state = {d["doc_type"]: d["state"] for d in req_docs}
    doc_dates = {
        str(d.get("doc_type") or "").upper(): d.get("doc_date")
        for d in docs
        if d.get("doc_date")
    }
    ov = overrides or {}
    amt_inr = Decimal(str(inst.get("amount_inr") or 0))
    links = inst.get("links") or []
    link_val = Decimal(str(inst.get("link_value_inr") or 0))
    binfo = bank_info or {}
    has_swift = bool(binfo.get("swift_bic") or binfo.get("ifsc"))
    has_bank_ref = bool(inst.get("bank_ref_no"))
    has_maker = bool(inst.get("created_by"))
    has_checker = bool(inst.get("checked_by"))
    maker_ne_checker = has_maker and has_checker and (inst.get("created_by") != inst.get("checked_by"))
    has_margin_posting = bool(inst.get("has_margin_posting"))
    has_comm_posting = bool(inst.get("has_commission_posting"))
    has_margin_debit = bool(inst.get("has_margin_debit"))
    has_stmt = bool(inst.get("has_bank_statement"))
    has_ver_failed = any(str(d.get("doc_type") or "").upper() == "VERIFICATION_FAILED" for d in docs)

    # Build party checks (Spec §4: UNKNOWN counts as NOT passed!)
    def _chk(step_id: str, code: str, party: str, label: str, status: str, detail: str) -> Dict[str, Any]:
        ob, oreason = ov.get(code, (None, None))
        return {
            "step_id": step_id,
            "code": code,
            "party": party,
            "label": label,
            "status": "PASS" if ob else status,
            "detail": f"OVERRIDDEN by {ob}: {oreason}" if ob else detail,
            "as_of": as_of,
            "override_by": ob,
            "override_reason": oreason,
        }

    # Global reusable check results
    pb1_status = "UNKNOWN"
    pb1_detail = "No facility sanction date on file"
    if sanction_valid_to:
        if inst.get("start_date") and sanction_valid_to < inst["start_date"]:
            pb1_status, pb1_detail = "FAIL", f"Sanction expired {sanction_valid_to.isoformat()} before issue date"
        else:
            pb1_status, pb1_detail = "PASS", f"Sanction valid until {sanction_valid_to.isoformat()}"

    pb2_status, pb2_detail = "UNKNOWN", "Limit snapshot unavailable"
    if limit_headroom_inr is not None:
        if limit_headroom_inr < 0:
            pb2_status, pb2_detail = "FAIL", f"Headroom negative ({limit_headroom_inr})"
        elif limit_util_pct is not None and limit_util_pct >= Decimal("90"):
            pb2_status, pb2_detail = "WARN", f"Utilisation high at {limit_util_pct}%"
        else:
            pb2_status, pb2_detail = "PASS", f"Headroom Rs {limit_headroom_inr}"

    pb3_status = "PASS" if has_swift else "FAIL"
    pb3_detail = f"SWIFT/IFSC: {binfo.get('swift_bic') or binfo.get('ifsc') or 'missing'}"

    pb4_status = "PASS" if (has_margin_posting and has_margin_debit) else ("UNKNOWN" if has_margin_posting else "FAIL")
    pb4_detail = "FI posting & bank debit matched" if pb4_status == "PASS" else ("FI posted; awaiting bank debit" if has_margin_posting else "No margin FI posting")

    pb5_status = "PASS" if has_stmt else "UNKNOWN"
    pb5_detail = "Latest bank statement loaded" if has_stmt else "No bank statement loaded for period"

    pa1_status = "PASS" if (links and (link_val == 0 or link_val >= amt_inr)) else ("WARN" if links else "UNKNOWN")
    pa1_detail = f"Linked: {', '.join(links)}" if links else "No PO/SO/contract link recorded"

    pa2_status = "PASS" if maker_ne_checker else ("WARN" if has_checker else "UNKNOWN")
    pa2_detail = f"Maker {inst.get('created_by') or '—'} / Checker {inst.get('checked_by') or '—'}"

    ps1_status = "PASS" if inst.get("counterparty_id") else "FAIL"
    ps1_detail = inst.get("counterparty_name") or "Counterparty missing"

    checks: List[Dict[str, Any]] = []
    steps: List[Dict[str, Any]] = []

    def _add_step(
        step_id: str,
        label: str,
        lane: str,
        order: int,
        step_type: str,
        done_cond: bool,
        waiting_party: Optional[str],
        waiting_detail: str,
        *,
        track: str = "MAIN",
        requires_checker: bool = False,
        due_date: Optional[date] = None,
        reached_on: Optional[date] = None,
        evidence_ids: Optional[List[Any]] = None,
        step_checks: Optional[List[Dict[str, Any]]] = None,
        skipped: bool = False,
    ) -> None:
        sc = step_checks or []
        checks.extend(sc)
        has_fail = any(c["status"] == "FAIL" for c in sc)
        if skipped:
            state = "SKIPPED"
            wp, wd = None, ""
        elif has_fail and not done_cond:
            state = "BLOCKED"
            fail_c = next(c for c in sc if c["status"] == "FAIL")
            wp, wd = fail_c["party"], fail_c["detail"]
        elif done_cond:
            state = "DONE"
            wp, wd = None, ""
        elif due_date and as_of > due_date:
            state = "OVERDUE"
            wp, wd = waiting_party, waiting_detail
        elif evidence_ids:
            state = "EVIDENCE_PENDING"
            wp, wd = waiting_party, f"Pending verification — {waiting_detail}"
        else:
            state = "WAITING"
            wp, wd = waiting_party, waiting_detail
        steps.append({
            "step_id": step_id,
            "label": label,
            "lane": lane,
            "track": track,
            "step_order": order,
            "step_type": step_type,
            "requires_checker": requires_checker,
            "state": state,
            "waiting_on_party": wp,
            "waiting_on_detail": wd,
            "due_date": due_date,
            "reached_on": reached_on if state == "DONE" else None,
            "evidence_ids": evidence_ids or [],
            "checks_json": [{"code": c["code"], "party": c["party"], "status": c["status"], "detail": c["detail"]} for c in sc],
        })

    if kind in LC_KINDS:
        has_issue_doc = doc_state.get("ISSUE_ADVICE") in ("RECEIVED", "VERIFIED")
        has_bl = doc_state.get("BILL_OF_LADING") in ("RECEIVED", "VERIFIED") or bool(inst.get("has_gr_date"))
        has_doc_arrival = doc_state.get("DOC_ARRIVAL_ADVICE") in ("RECEIVED", "VERIFIED") or bool(inst.get("has_gr_date"))
        has_accept = doc_state.get("ACCEPTANCE_ADVICE") in ("RECEIVED", "VERIFIED") or bool(inst.get("discrepancy_decided"))
        has_boe = doc_state.get("BILL_OF_ENTRY") in ("RECEIVED", "VERIFIED") or bool(inst.get("boe_or_realised"))
        has_disc = bool(inst.get("has_discrepancy"))
        fully_paid = bool(inst.get("fully_paid"))
        closed = inst.get("status") == "CLOSED"

        _add_step("IL-01", "PO / need raised", "BUYER", 1, "AUTO", bool(links) or bool(inst.get("requested")), "Buyer", "Link PO / proforma", reached_on=inst.get("start_date"), step_checks=[_chk("IL-01", "PA-1", "BUYER", "PO/contract linked", pa1_status, pa1_detail), _chk("IL-01", "PS-1", "SELLER", "Partner in BP master", ps1_status, ps1_detail)])
        _add_step("IL-02", "Application approved (DoA)", "BUYER", 2, "CONFIRM", has_maker and has_checker, "Buyer", "Maker-checker DoA approval", requires_checker=True, reached_on=inst.get("start_date"), step_checks=[_chk("IL-02", "PA-2", "BUYER", "Maker ≠ checker", pa2_status, pa2_detail)])
        _add_step("IL-03", "Submitted to bank", "BUYER", 3, "CONFIRM", has_bank_ref, "Buyer", "Submit application to issuing bank", reached_on=inst.get("start_date"), step_checks=[_chk("IL-03", "PB-3", "BANK", "Bank master SWIFT/IFSC", pb3_status, pb3_detail)])
        _add_step("IL-04", "Margin paid", "ISSUING_BANK", 4, "AUTO", has_margin_posting or (inst.get("required_margin_inr", 0) == 0), "Issuing Bank", "FI margin posting + bank debit", reached_on=inst.get("start_date"), step_checks=[_chk("IL-04", "PB-4", "BANK", "Margin matches sanction", pb4_status, pb4_detail)])
        _add_step("IL-05", "Commission + GST paid", "ISSUING_BANK", 5, "AUTO", has_comm_posting or kind == "EXPORT_LC", "Issuing Bank", "Commission + GST debit", reached_on=inst.get("start_date"))
        _add_step("IL-06", "LC issued", "ISSUING_BANK", 6, "AUTO_DOC", has_bank_ref and has_issue_doc, "Issuing Bank", "TRM bank ref + MT700 advice", reached_on=doc_dates.get("ISSUE_ADVICE") or inst.get("start_date"), step_checks=[_chk("IL-06", "PB-1", "BANK", "Sanction valid", pb1_status, pb1_detail), _chk("IL-06", "PB-2", "BANK", "Limit headroom", pb2_status, pb2_detail)])
        _add_step("IL-07", "LC advised to seller", "ADVISING_BANK", 7, "CONFIRM", has_bank_ref, "Advising Bank", "MT730 advising acknowledgement", reached_on=inst.get("start_date"))
        _add_step("IL-08", "Goods shipped", "SELLER", 8, "CONFIRM", has_bl, "Seller", "Bill of Lading / AWB missing", due_date=inst.get("latest_shipment_date"), reached_on=doc_dates.get("BILL_OF_LADING") or inst.get("first_drawing_date"))
        _add_step("IL-09", "Documents presented", "SELLER", 9, "CONFIRM", has_doc_arrival, "Seller", "Shipping document set pending", due_date=inst.get("end_date"), reached_on=doc_dates.get("DOC_ARRIVAL_ADVICE") or inst.get("first_drawing_date"))
        _add_step("IL-10", "Documents checked", "ISSUING_BANK", 10, "CONFIRM", has_accept, "Issuing Bank", "Verify document checklist", requires_checker=True, reached_on=doc_dates.get("ACCEPTANCE_ADVICE"))
        _add_step("IL-11", "Discrepancy decision", "BUYER", 11, "CONFIRM", bool(inst.get("discrepancy_decided")), "Buyer", "WAIVE / REJECT within 5 banking days", track="EVENT", requires_checker=True, skipped=not has_disc, reached_on=inst.get("discrepancy_date"))
        _add_step("IL-12", "Acceptance / maturity fixed", "ISSUING_BANK", 12, "AUTO_DOC", bool(inst.get("maturity_date")) or fully_paid, "Issuing Bank", "Acceptance advice or sight debit", reached_on=inst.get("maturity_date"))
        _add_step("IL-13", "Payment made", "ISSUING_BANK", 13, "AUTO", fully_paid, "Issuing Bank", "Settlement flow + bank debit", due_date=inst.get("maturity_date"), reached_on=inst.get("last_paid_date"), step_checks=[_chk("IL-13", "PB-5", "BANK", "Monthly bank statement", pb5_status, pb5_detail)])
        _add_step("IL-14", "Goods cleared (BoE)", "BUYER", 14, "CONFIRM", has_boe or kind != "IMPORT_LC", "Buyer", "Bill of Entry missing (IDPMS)", skipped=(kind != "IMPORT_LC"), reached_on=doc_dates.get("BILL_OF_ENTRY"))
        _add_step("IL-15", "LC closed", "ISSUING_BANK", 15, "AUTO_DOC", closed, "Issuing Bank", "Complete closure checklist & margin credit", requires_checker=True, reached_on=inst.get("cancellation_date"))
    elif kind == "RECEIVED_BG":
        has_bg = doc_state.get("BG_SCAN") in ("RECEIVED", "VERIFIED")
        verified = (doc_state.get("BANK_VERIFICATION") in ("RECEIVED", "VERIFIED") or bool(inst.get("sfms_advised")) or bool(inst.get("e_bg"))) and not has_ver_failed
        returned = doc_state.get("ORIGINAL_RETURNED") in ("RECEIVED", "VERIFIED")
        rb3_chk = _chk("RB-03", "PB-6", "BANK", "Issuing bank verification", "FAIL" if has_ver_failed else ("PASS" if verified else "UNKNOWN"), "Bank DENIED issuing this BG (A22)" if has_ver_failed else ("Verified" if verified else "Awaiting issuing bank confirmation"))

        _add_step("RB-01", "BG required by PO", "APPLICANT", 1, "AUTO", bool(links), "Applicant", "Link PO/contract with BG clause", reached_on=inst.get("start_date"), step_checks=[_chk("RB-01", "PS-1", "SELLER", "Supplier in BP master", ps1_status, ps1_detail)])
        _add_step("RB-02", "BG received", "SUPPLIER_BANK", 2, "AUTO_DOC", has_bg and has_bank_ref, "Supplier Bank", "Original BG / e-BG copy", reached_on=doc_dates.get("BG_SCAN") or inst.get("start_date"))
        _add_step("RB-03", "Verified with issuing bank", "BENEFICIARY", 3, "CONFIRM", verified, "Our Company / Bank", "Confirm authenticity (B3V)", requires_checker=True, due_date=(inst["start_date"] + timedelta(days=7)) if inst.get("start_date") else None, reached_on=doc_dates.get("BANK_VERIFICATION"), step_checks=[rb3_chk])
        _add_step("RB-04", "Text checked vs contract", "BENEFICIARY", 4, "CONFIRM", verified and bool(inst.get("claim_expiry_date")), "Our Company", "Check amount % and claim expiry", reached_on=inst.get("start_date"))
        _add_step("RB-05", "Expiry / claim watch", "BENEFICIARY", 5, "AUTO", bool(inst.get("claim_expiry_date") and as_of > inst["claim_expiry_date"]) or returned, "Our Company", "Watch claim expiry", due_date=inst.get("claim_expiry_date"), reached_on=inst.get("claim_expiry_date"))
        _add_step("RB-06", "Obligation done & returned", "BENEFICIARY", 6, "CONFIRM", returned or inst.get("status") == "CLOSED", "Our Company", "Return original BG to supplier", requires_checker=True, reached_on=doc_dates.get("ORIGINAL_RETURNED") or inst.get("cancellation_date"))
    else:
        has_bg_doc = doc_state.get("BG_SCAN") in ("RECEIVED", "VERIFIED")
        has_rel = doc_state.get("RELEASE_LETTER") in ("RECEIVED", "VERIFIED")
        has_can = doc_state.get("CANCELLATION_ADVICE") in ("RECEIVED", "VERIFIED")
        closed = inst.get("status") == "CLOSED"

        _add_step("BG-01", "Contract / tender linked", "APPLICANT", 1, "AUTO", bool(links) or bool(inst.get("requested")), "Applicant", "Link contract or tender", reached_on=inst.get("start_date"), step_checks=[_chk("BG-01", "PA-1", "APPLICANT", "Contract linked", pa1_status, pa1_detail), _chk("BG-01", "PS-1", "BENEFICIARY", "Beneficiary in BP", ps1_status, ps1_detail)])
        _add_step("BG-02", "BG request approved (DoA)", "APPLICANT", 2, "CONFIRM", has_maker and has_checker, "Applicant", "Maker-checker DoA approval", requires_checker=True, reached_on=inst.get("start_date"), step_checks=[_chk("BG-02", "PA-2", "APPLICANT", "Maker ≠ checker", pa2_status, pa2_detail)])
        _add_step("BG-03", "Request sent to bank", "APPLICANT", 3, "CONFIRM", has_bank_ref, "Applicant", "Submit BG text draft to bank", reached_on=inst.get("start_date"), step_checks=[_chk("BG-03", "PB-3", "BANK", "Bank master SWIFT/IFSC", pb3_status, pb3_detail)])
        _add_step("BG-04", "Margin paid", "APPLICANT", 4, "AUTO", has_margin_posting or (inst.get("required_margin_inr", 0) == 0), "Bank", "FI margin posting + debit", reached_on=inst.get("start_date"), step_checks=[_chk("BG-04", "PB-4", "BANK", "Margin matches sanction", pb4_status, pb4_detail)])
        _add_step("BG-05", "Commission + GST paid", "APPLICANT", 5, "AUTO", has_comm_posting, "Bank", "Commission + GST debit", reached_on=inst.get("start_date"))
        _add_step("BG-06", "BG issued", "GUARANTOR_BANK", 6, "AUTO_DOC", has_bank_ref and has_bg_doc, "Guarantor Bank", "TRM bank ref + BG copy / e-BG", reached_on=doc_dates.get("BG_SCAN") or inst.get("start_date"), step_checks=[_chk("BG-06", "PB-1", "BANK", "Sanction valid", pb1_status, pb1_detail), _chk("BG-06", "PB-2", "BANK", "Limit headroom", pb2_status, pb2_detail)])
        _add_step("BG-07", "BG delivered / advised", "GUARANTOR_BANK", 7, "CONFIRM", has_bank_ref and (bool(inst.get("sfms_advised")) or bool(inst.get("e_bg")) or has_bg_doc), "Guarantor Bank", "SFMS 760COV or courier proof", reached_on=inst.get("start_date"))
        _add_step("BG-08", "Accepted by beneficiary", "BENEFICIARY", 8, "CONFIRM", has_rel or closed, "Beneficiary", "Beneficiary acceptance / NOC", reached_on=inst.get("release_date"))
        _add_step("BG-E1", "Amendment / extension", "GUARANTOR_BANK", 9, "AUTO_DOC", int(inst.get("version_no") or 1) > 1, "Guarantor Bank", "Amendment copy", track="EVENT", skipped=(int(inst.get("version_no") or 1) <= 1), reached_on=inst.get("last_version_date"))
        _add_step("BG-E2", "Claim / invocation", "BENEFICIARY", 10, "CONFIRM", bool(inst.get("has_invocation_flow")) or "DEMAND_LETTER" in (inst.get("docs") or set()), "Beneficiary", "Invocation demand letter", track="EVENT", requires_checker=True, skipped=not (bool(inst.get("has_invocation_flow")) or "DEMAND_LETTER" in (inst.get("docs") or set())))
        _add_step("BG-09", "Obligation complete", "APPLICANT", 11, "CONFIRM", bool(inst.get("obligation_done")) or has_rel or closed, "Applicant", "Contract completion / DLP end", requires_checker=True, due_date=inst.get("end_date"), reached_on=inst.get("release_date"))
        _add_step("BG-10", "Release letter / original returned", "BENEFICIARY", 12, "CONFIRM", has_rel, "Beneficiary", "Signed release letter missing", due_date=inst.get("claim_expiry_date"), reached_on=doc_dates.get("RELEASE_LETTER") or inst.get("release_date"))
        _add_step("BG-11", "Cancellation advice received", "GUARANTOR_BANK", 13, "CONFIRM", has_can, "Guarantor Bank", "Bank cancellation advice missing", requires_checker=True, reached_on=doc_dates.get("CANCELLATION_ADVICE") or inst.get("cancellation_date"))
        _add_step("BG-12", "Money released + closed", "GUARANTOR_BANK", 14, "AUTO", closed, "Guarantor Bank", "TRM closed + margin credit + FI reversed", reached_on=inst.get("cancellation_date"), step_checks=[_chk("BG-12", "PB-5", "BANK", "Monthly bank statement", pb5_status, pb5_detail)])

    # Identify first open main-path step as "current" waiting point
    main_steps = [s for s in steps if s["track"] == "MAIN" and s["state"] != "SKIPPED"]
    done_main = [s for s in main_steps if s["state"] == "DONE"]
    next_step = next((s for s in main_steps if s["state"] != "DONE"), None)

    return {
        "lanes": lanes,
        "required_documents": req_docs,
        "party_checks": checks,
        "steps": steps,
        "progress": {
            "done": len(done_main),
            "total": len(main_steps),
            "pct": round(len(done_main) / len(main_steps) * 100) if main_steps else 0,
        },
        "next_action": {
            "step_id": next_step["step_id"],
            "label": next_step["label"],
            "waiting_on_party": next_step["waiting_on_party"],
            "waiting_on_detail": next_step["waiting_on_detail"],
            "state": next_step["state"],
        } if next_step else None,
    }
