"""Money Chain 4-Source Reconciliation Engine (04_MONEY_CHAIN_RECONCILIATION.md).

Tracks every rupee leg (ML-1..ML-15) across:
- T: SAP TRM cash flows (TPM13)
- F: SAP FI postings (TPM20)
- B: Bank statement lines / advices
- E: Counterparty remittance proof (MT103, UTR, supplier confirmation, FIRC)

Detects R-M1..R-M24 deterministic breaks (e.g., bank debited us but seller not paid,
paid twice, paid after discrepancy rejection, commission charged after BG cancellation,
advance paid before received BG verification).
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal
from typing import Any, Dict, List, Optional

from lcbg_engine.derive.rule_pack import route_rule_pack


@dataclass
class MoneyBreak:
    code: str  # R-M1..R-M24
    severity: str  # CRITICAL | HIGH | MEDIUM | LOW
    owner: str
    title: str
    detail: str
    suggested_action: str
    instrument_deal_no: str
    diff_inr: Decimal = Decimal("0")


def _banking_days_since(start: Optional[date], as_of: date) -> int:
    if not start or as_of <= start:
        return 0
    days = 0
    cur = start + timedelta(days=1)
    while cur <= as_of:
        if cur.weekday() < 5:  # simplified Mon-Fri banking days
            days += 1
        cur += timedelta(days=1)
    return days


def build_expected_legs(inst: Dict[str, Any], *, gst_rate: Decimal = Decimal("0.18")) -> List[Dict[str, Any]]:
    """Build expected money legs strictly scoped to the instrument's RulePack."""
    pack = route_rule_pack(inst.get("kind", ""), is_draft=bool(inst.get("is_draft")))
    amt_inr = Decimal(str(inst.get("amount_inr") or 0))
    margin_inr = Decimal(str(inst.get("required_margin_inr") or 0))
    eff_gst = Decimal(str(inst.get("gst_rate"))) if inst.get("gst_rate") is not None else gst_rate
    ccy = inst.get("currency") or "INR"
    legs: List[Dict[str, Any]] = []

    if "ML-1" in pack.money_leg_codes and margin_inr > 0:
        legs.append({"leg_code": "ML-1", "direction": "OUT", "from_party": "US", "to_party": "BANK", "expected_inr": margin_inr, "currency": "INR", "sources": ("T", "F", "B")})
    if "ML-2" in pack.money_leg_codes:
        legs.append({"leg_code": "ML-2", "direction": "OUT", "from_party": "US", "to_party": "BANK", "expected_inr": Decimal(str(inst.get("expected_commission_inr") or 0)), "currency": "INR", "sources": ("T", "F", "B")})
    if "ML-3" in pack.money_leg_codes:
        comm = Decimal(str(inst.get("expected_commission_inr") or 0))
        legs.append({"leg_code": "ML-3", "direction": "OUT", "from_party": "US", "to_party": "BANK", "expected_inr": (comm * eff_gst).quantize(Decimal("0.01")), "currency": "INR", "sources": ("T", "F", "B")})
    if "ML-4" in pack.money_leg_codes:
        legs.append({"leg_code": "ML-4", "direction": "OUT", "from_party": "US", "to_party": "BANK", "expected_inr": amt_inr, "currency": ccy, "sources": ("T", "F", "B")})
    if "ML-5" in pack.money_leg_codes:
        legs.append({"leg_code": "ML-5", "direction": "OUT", "from_party": "BANK", "to_party": "SELLER", "expected_inr": amt_inr, "currency": ccy, "sources": ("B", "E")})
    if "ML-6" in pack.money_leg_codes:
        legs.append({"leg_code": "ML-6", "direction": "OUT", "from_party": "US", "to_party": "VENDOR_LEDGER", "expected_inr": amt_inr, "currency": "INR", "sources": ("F",)})
    if "ML-7" in pack.money_leg_codes and margin_inr > 0:
        legs.append({"leg_code": "ML-7", "direction": "IN", "from_party": "BANK", "to_party": "US", "expected_inr": margin_inr, "currency": "INR", "sources": ("T", "F", "B")})
    if "ML-9" in pack.money_leg_codes:
        legs.append({"leg_code": "ML-9", "direction": "IN", "from_party": "ISSUING_BANK", "to_party": "US", "expected_inr": amt_inr, "currency": ccy, "sources": ("B", "E")})
    if "ML-10" in pack.money_leg_codes:
        legs.append({"leg_code": "ML-10", "direction": "IN", "from_party": "CUSTOMER_LEDGER", "to_party": "US", "expected_inr": amt_inr, "currency": "INR", "sources": ("F",)})
    if "ML-14" in pack.money_leg_codes and inst.get("invoked"):
        legs.append({"leg_code": "ML-14", "direction": "OUT", "from_party": "BANK", "to_party": "BENEFICIARY", "expected_inr": Decimal(str(inst.get("invoked_amount_inr") or amt_inr)), "currency": "INR", "sources": ("T", "F", "B", "E")})
    if "ML-15" in pack.money_leg_codes and inst.get("invoked"):
        legs.append({"leg_code": "ML-15", "direction": "IN", "from_party": "SUPPLIER_BANK", "to_party": "US", "expected_inr": Decimal(str(inst.get("invoked_amount_inr") or amt_inr)), "currency": "INR", "sources": ("B", "F", "E")})
    return legs


def evaluate_money_chain_breaks(inst: Dict[str, Any], *, as_of: date) -> List[MoneyBreak]:
    """Evaluate R-M1..R-M24 strictly for the instrument's RulePack."""
    kind = (inst.get("kind") or "").upper()
    deal_no = str(inst.get("deal_no") or "")
    pack = route_rule_pack(kind, is_draft=bool(inst.get("is_draft")))
    if pack.name in ("DRAFT", "UNKNOWN"):
        return []

    out: List[MoneyBreak] = []
    amt_inr = Decimal(str(inst.get("amount_inr") or 0))
    tol_pct = Decimal(str(inst.get("tolerance_pct") or 0))

    # --- Import / Inland LC (R-M1 .. R-M10) ---
    if pack.name in ("LC_IMPORT", "LC_INLAND"):
        ml4_debits: List[Dict[str, Any]] = inst.get("ml4_bank_debits") or []
        ml5_proof: bool = bool(inst.get("ml5_seller_paid_proof"))
        ml4_posted: bool = bool(inst.get("ml4_fi_posted", True))
        vendor_cleared: bool = bool(inst.get("ml6_vendor_cleared", True))
        exam_date: Optional[date] = inst.get("il10_exam_date")
        disc_decision: Optional[str] = inst.get("discrepancy_decision")
        mat_date: Optional[date] = inst.get("maturity_date")
        total_drawn = Decimal(str(inst.get("total_drawn_inr") or 0))
        charges_inr = Decimal(str(inst.get("total_charges_inr") or 0))
        trm_tol_inr = inst.get("trm_tolerance_amount_inr")
        closed_on: Optional[date] = inst.get("closed_or_expired_date")
        margin_refunded: bool = bool(inst.get("ml7_margin_refunded", False))

        # R-M1: Bank debited us, seller NOT paid (> 3 banking days)
        if ml4_debits and not ml5_proof:
            d0 = ml4_debits[0].get("value_date")
            if isinstance(d0, date) and _banking_days_since(d0, as_of) >= 3:
                out.append(MoneyBreak("R-M1", "CRITICAL", "Treasury", "Bank debited us, seller not paid", f"ML-4 debited {d0}, no MT103/supplier proof after {_banking_days_since(d0, as_of)} banking days", "Ask bank for MT103 / UTR; draft letter", deal_no, amt_inr))

        # R-M2: Seller paid, no bank debit or no FI posting
        if ml5_proof and (not ml4_debits or not ml4_posted):
            out.append(MoneyBreak("R-M2", "HIGH", "Finance", "Seller paid, debit/posting missing", "ML-5 remittance proof exists without matching ML-4 bank debit/FI posting", "Post FI entry or chase bank statement", deal_no, amt_inr))

        # R-M3: Paid twice (two identical ML-4 debits for same presentation within 10 days)
        if len(ml4_debits) >= 2:
            a, b = ml4_debits[0], ml4_debits[1]
            if a.get("amount_inr") == b.get("amount_inr") and a.get("bl_no") == b.get("bl_no"):
                out.append(MoneyBreak("R-M3", "CRITICAL", "Treasury", "Duplicate LC debit detected", f"Two ML-4 debits for B/L {a.get('bl_no')} ({a.get('amount_inr')})", "Recover duplicate debit from bank immediately", deal_no, Decimal(str(a.get("amount_inr") or 0))))

        # R-M4: Paid more than LC allows (incl. tolerance)
        max_allowed = amt_inr * (Decimal("1") + tol_pct)
        if total_drawn > max_allowed and amt_inr > 0:
            out.append(MoneyBreak("R-M4", "CRITICAL", "Treasury", "Drawn above LC limit + tolerance", f"Total drawn {total_drawn} > allowed {max_allowed}", "Dispute excess payment with bank", deal_no, total_drawn - max_allowed))

        # R-M5: Paid before documents verified
        if ml4_debits and ml4_debits[0].get("value_date"):
            vd = ml4_debits[0]["value_date"]
            if exam_date is None or vd < exam_date:
                out.append(MoneyBreak("R-M5", "HIGH", "Treasury Head", "Paid before document verification", f"Payment date {vd} precedes IL-10 examination ({exam_date or 'not done'})", "Investigate premature debit; audit flag", deal_no, amt_inr))

        # R-M6: Paid after we rejected discrepant documents
        if disc_decision == "REJECT" and ml4_debits:
            out.append(MoneyBreak("R-M6", "CRITICAL", "Treasury Head", "Paid after documents rejected", "IL-11 decision was REJECT but bank debited ML-4", "Dispute debit immediately with issuing bank", deal_no, amt_inr))

        # R-M7: Usance maturity passed (> 1 banking day), not paid
        if mat_date and not ml4_debits and _banking_days_since(mat_date, as_of) >= 1:
            out.append(MoneyBreak("R-M7", "HIGH", "Treasury", "Usance maturity overdue, unpaid", f"Maturity {mat_date} passed with no ML-4 debit", "Fund account or query issuing bank", deal_no, amt_inr))

        # R-M8: Vendor open item still open after LC payment (> 5 days)
        if ml4_debits and not vendor_cleared and ml4_debits[0].get("value_date"):
            if (as_of - ml4_debits[0]["value_date"]).days >= 5:
                out.append(MoneyBreak("R-M8", "MEDIUM", "Accounts Payable", "Vendor ledger still open after payment", "ML-4 paid but ML-6 MIRO open item uncleared > 5 days", "Clear vendor open item in SAP", deal_no, amt_inr))

        # R-M9: Bank charges exceed TRM tolerance amount
        if trm_tol_inr is not None and charges_inr > Decimal(str(trm_tol_inr)):
            out.append(MoneyBreak("R-M9", "MEDIUM", "Treasury", "Charges exceed TRM tolerance", f"Charges {charges_inr} > tolerance {trm_tol_inr}", "Claim fee refund from bank", deal_no, charges_inr - Decimal(str(trm_tol_inr))))

        # R-M10: Margin not refunded > 7 banking days after closure
        if closed_on and Decimal(str(inst.get("required_margin_inr") or 0)) > 0 and not margin_refunded:
            if _banking_days_since(closed_on, as_of) >= 7:
                out.append(MoneyBreak("R-M10", "HIGH", "Treasury", "Margin not refunded after closure", f"Closed/expired {closed_on}; no ML-7 credit after 7 banking days", "Request bank to release margin FD lien", deal_no, Decimal(str(inst.get("required_margin_inr") or 0))))

    # --- Export LC (R-M11 .. R-M15) ---
    elif pack.name == "LC_EXPORT":
        accepted_due: Optional[date] = inst.get("proceeds_due_date")
        ml9_amt = Decimal(str(inst.get("ml9_proceeds_inr") or 0))
        expected_net = Decimal(str(inst.get("expected_net_proceeds_inr") or amt_inr))
        ar_cleared: bool = bool(inst.get("ml10_customer_cleared", True))
        fx_loss_pct = Decimal(str(inst.get("fx_loss_pct") or 0))
        edpms_closed: bool = bool(inst.get("edpms_closed", False))
        ship_date: Optional[date] = inst.get("shipment_date")

        if accepted_due and ml9_amt <= 0 and as_of > accepted_due:
            out.append(MoneyBreak("R-M11", "HIGH", "Export Desk", "Export proceeds overdue", f"Due {accepted_due}, no ML-9 credit received", "Chase negotiating bank", deal_no, amt_inr))
        if ml9_amt > 0 and not ar_cleared:
            out.append(MoneyBreak("R-M12", "MEDIUM", "Accounts Receivable", "Proceeds received, customer item open", "ML-9 credited but ML-10 AR item still open", "Apply receipt to customer invoice in SAP", deal_no, ml9_amt))
        if ml9_amt > 0 and expected_net > 0 and ml9_amt < expected_net * Decimal("0.985"):
            out.append(MoneyBreak("R-M13", "MEDIUM", "Export Desk", "Short export receipt", f"Received {ml9_amt} < expected net {expected_net}", "Check foreign bank deductions / discrepancy fee", deal_no, expected_net - ml9_amt))
        if fx_loss_pct > Decimal("0.5"):
            out.append(MoneyBreak("R-M14", "LOW", "Treasury", "FX loss above 0.5% threshold", f"FX loss {fx_loss_pct}%", "Review hedging coverage", deal_no, Decimal("0")))
        if (ml9_amt > 0 and not edpms_closed and inst.get("edpms_open_days", 0) > 30) or (ship_date and not edpms_closed and (as_of - ship_date).days >= 255):
            out.append(MoneyBreak("R-M15", "HIGH", "Export Desk", "EDPMS realisation open / approaching 9m limit", "Submit realisation proof to AD bank for EDPMS closure", "Submit FIRC / e-BRC to AD bank", deal_no, ml9_amt or amt_inr))

    # --- Issued BG / SBLC (R-M16 .. R-M21) ---
    elif pack.name == "BG_ISSUED":
        cancel_dt: Optional[date] = inst.get("cancellation_date")
        if cancel_dt and inst.get("charge_after_cancel"):
            out.append(MoneyBreak("R-M16", "HIGH", "Treasury", "Commission charged after BG cancellation", f"ML-2 debit dated after {cancel_dt}", "Draft commission refund claim letter", deal_no, Decimal(str(inst.get("charge_after_cancel_inr") or 0))))
        if inst.get("commission_undercharged"):
            out.append(MoneyBreak("R-M17", "LOW", "Finance", "Commission not charged / under-charged", "Period passed without matching ML-2 within tariff − 2%", "Accrue commission / verify bank debit", deal_no, Decimal("0")))
        if inst.get("bank_cancelled_sap_open"):
            out.append(MoneyBreak("R-M18", "MEDIUM", "Treasury", "Cancelled at bank, still open in SAP", "Absent from bank outstanding statement", "Close deal in SAP TRM", deal_no, amt_inr))
        if inst.get("bank_expired_sap_open_30d"):
            out.append(MoneyBreak("R-M19", "MEDIUM", "Treasury", "Expired at bank > 30d, active in SAP", "Bank status EXPIRED/CANCELLED", "Close deal in SAP TRM", deal_no, amt_inr))
        if inst.get("invoked_bank_paid_no_fi"):
            out.append(MoneyBreak("R-M20", "CRITICAL", "Finance + Legal", "Invocation paid by bank, no FI posting", "ML-14 bank debit missing FI/TRM drawdown", "Post FI entry & open legal review", deal_no, Decimal(str(inst.get("invoked_amount_inr") or amt_inr))))
        if inst.get("contingent_liability_mismatch"):
            out.append(MoneyBreak("R-M21", "HIGH", "Finance Controller", "Contingent liability tie-out mismatch", "TRM ≠ FI noted items ≠ bank outstanding statement", "Complete R6 period tie-out before sign-off", deal_no, Decimal(str(inst.get("cl_diff_inr") or 0))))

    # --- Received BG (R-M22 .. R-M24) ---
    elif pack.name == "BG_RECEIVED":
        adv_dt: Optional[date] = inst.get("advance_paid_date")
        ver_dt: Optional[date] = inst.get("rb03_verified_date")
        if adv_dt and (ver_dt is None or adv_dt < ver_dt):
            out.append(MoneyBreak("R-M22", "CRITICAL", "Purchase", "Advance/PO released before BG verified", f"Advance paid {adv_dt} before RB-03 verification ({ver_dt or 'unverified'})", "Hold further supplier payments & verify BG immediately", deal_no, Decimal(str(inst.get("advance_amount_inr") or amt_inr))))
        if inst.get("invocation_sent_date") and not inst.get("ml15_received"):
            if _banking_days_since(inst["invocation_sent_date"], as_of) >= 10:
                out.append(MoneyBreak("R-M23", "HIGH", "Legal / Treasury", "Received BG invoked, credit missing", "No ML-15 credit after 10 banking days", "Chase supplier issuing bank", deal_no, amt_inr))
        claim_exp: Optional[date] = inst.get("claim_expiry_date")
        contract_end: Optional[date] = inst.get("contract_end_date")
        if claim_exp and contract_end and claim_exp < contract_end:
            out.append(MoneyBreak("R-M24", "HIGH", "Purchase", "Received BG expires while contract open", f"Claim expiry {claim_exp} < contract end {contract_end}", "Ask supplier to extend BG or invoke", deal_no, amt_inr))

    return out
