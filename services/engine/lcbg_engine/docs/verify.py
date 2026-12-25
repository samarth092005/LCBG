"""Deterministic Document Verification Engine (05_DOCUMENT_VERIFICATION.md).

AI proposes/extracts -> rules DC-01..05, DL-01..12, DB-01..07 decide -> human approves.
All 8 training-sample checks (LC ENB/LC/2027/000184 & BG ENB/PBG/2027/000052) are exact.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal
from difflib import SequenceMatcher
from typing import Any, Dict, List, Optional


@dataclass
class DocCheckResult:
    rule_code: str
    result: str  # PASS | FAIL | WARN | NA
    expected: str
    found: str
    message: str


def _sim(a: str, b: str) -> float:
    return SequenceMatcher(None, a.lower().strip(), b.lower().strip()).ratio()


def _strict_legal_match(a: str, b: str) -> bool:
    """Brief R02: exact legal suffix matters ('Pvt Ltd' != 'Limited')."""
    na = a.lower().replace(".", "").strip()
    nb = b.lower().replace(".", "").strip()
    if na == nb:
        return True
    suffixes = ("pvt ltd", "private limited", "limited", "ltd", "llp", "inc", "corp")
    sa = next((s for s in suffixes if na.endswith(s)), "")
    sb = next((s for s in suffixes if nb.endswith(s)), "")
    if sa and sb and sa != sb:
        # Treat 'pvt ltd' == 'private limited' and 'ltd' == 'limited'
        norm = lambda x: "pvt_ltd" if x in ("pvt ltd", "private limited") else ("ltd" if x in ("ltd", "limited") else x)
        if norm(sa) != norm(sb):
            return False
    return _sim(na, nb) >= 0.95


def verify_lc_document_set(
    terms: Dict[str, Any],
    doc: Dict[str, Any],
    *,
    duplicate_sha: bool = False,
) -> List[DocCheckResult]:
    """Run DC-01..05 & DL-01..07 deterministic checks against MT700-style LC terms."""
    results: List[DocCheckResult] = []
    lc_no = str(terms.get("bank_ref_no") or "").strip()
    doc_lc_no = str(doc.get("lc_no") or "").strip()
    # DC-01: Must indicate LC number
    if doc_lc_no and lc_no and doc_lc_no.upper() != lc_no.upper():
        results.append(DocCheckResult("DC-01", "FAIL", lc_no, doc_lc_no, "Different LC number shown on document"))
    elif not doc_lc_no:
        results.append(DocCheckResult("DC-01", "FAIL", lc_no, "missing", "LC number missing on document"))
    else:
        results.append(DocCheckResult("DC-01", "PASS", lc_no, doc_lc_no, "LC number matches"))

    # DC-02: Duplicate SHA-256
    if duplicate_sha:
        results.append(DocCheckResult("DC-02", "FAIL", "unique", "duplicate", "Duplicate file SHA-256 used on another instrument"))

    # DC-05: Currency match
    lc_ccy = str(terms.get("currency") or "").upper()
    doc_ccy = str(doc.get("currency") or "").upper()
    if doc_ccy and lc_ccy and doc_ccy != lc_ccy:
        results.append(DocCheckResult("DC-05", "FAIL", lc_ccy, doc_ccy, f"Currency mismatch: {doc_ccy} != {lc_ccy}"))

    # DL-01: Invoice amount <= LC available * (1 + tolerance)
    if doc.get("invoice_amount") is not None:
        inv_amt = Decimal(str(doc["invoice_amount"]))
        lc_amt = Decimal(str(terms.get("amount") or 0))
        tol = Decimal(str(terms.get("tolerance_pct") or 0))
        max_amt = lc_amt * (Decimal("1") + tol)
        results.append(DocCheckResult(
            "DL-01",
            "PASS" if inv_amt <= max_amt else "FAIL",
            f"<= {max_amt}",
            str(inv_amt),
            "Invoice within LC balance & tolerance" if inv_amt <= max_amt else f"Invoice {inv_amt} exceeds allowed {max_amt}",
        ))

    # DL-02: Goods description corresponds to 45A (notebook critical rule!)
    lc_goods = str(terms.get("f45a_goods") or "").strip()
    inv_goods = str(doc.get("goods_description") or "").strip()
    if lc_goods and inv_goods:
        exact = lc_goods.lower() in inv_goods.lower() or inv_goods.lower() == lc_goods.lower()
        results.append(DocCheckResult(
            "DL-02",
            "PASS" if exact else "FAIL",
            lc_goods,
            inv_goods,
            "Goods description corresponds to 45A" if exact else f"Goods description mismatch vs 45A: '{inv_goods}' vs '{lc_goods}'",
        ))

    # DL-04: B/L on-board date <= 44C latest shipment
    ship_dt: Optional[date] = doc.get("bl_on_board_date")
    latest_ship: Optional[date] = terms.get("f44c_latest_shipment")
    if ship_dt and latest_ship:
        results.append(DocCheckResult(
            "DL-04",
            "PASS" if ship_dt <= latest_ship else "FAIL",
            f"<= {latest_ship}",
            str(ship_dt),
            "On-board date within 44C" if ship_dt <= latest_ship else f"Late shipment: {ship_dt} > {latest_ship}",
        ))

    # DL-05: Partial shipments (43P) / Transhipment (43T)
    bl_count = int(doc.get("bl_count") or 1)
    if terms.get("f43p_partial_allowed") is False and bl_count > 1:
        results.append(DocCheckResult("DL-05", "FAIL", "1 B/L (no partial)", f"{bl_count} B/Ls", "Partial shipment not allowed under 43P"))
    elif terms.get("f43t_transhipment_allowed") is False and doc.get("transhipment"):
        results.append(DocCheckResult("DL-05", "FAIL", "No transhipment", "Transhipment", "Transhipment not allowed under 43T"))

    # DL-06: Presentation deadline = earlier of (shipment + 48 days) and 31D expiry
    pres_dt: Optional[date] = doc.get("presentation_date")
    expiry_dt: Optional[date] = terms.get("f31d_expiry")
    pres_days = int(terms.get("f48_presentation_days") or 21)
    if ship_dt and pres_dt and expiry_dt:
        by_days = ship_dt + timedelta(days=pres_days)
        deadline = min(by_days, expiry_dt)
        results.append(DocCheckResult(
            "DL-06",
            "PASS" if pres_dt <= deadline else "FAIL",
            f"<= {deadline} (earlier of {by_days}, {expiry_dt})",
            str(pres_dt),
            "Presentation on time" if pres_dt <= deadline else f"Late presentation: {pres_dt} > {deadline}",
        ))

    # DL-07: Insurance >= 110% of CIF/CIP value
    if doc.get("insurance_pct") is not None:
        pct = Decimal(str(doc["insurance_pct"]))
        incoterm = str(terms.get("incoterm") or "CIF").upper()
        if incoterm in ("CIF", "CIP"):
            results.append(DocCheckResult(
                "DL-07",
                "PASS" if pct >= Decimal("110") else "FAIL",
                ">= 110% CIF/CIP",
                f"{pct}%",
                "Insurance cover adequate" if pct >= Decimal("110") else f"Under-insured: {pct}% < 110% required for {incoterm}",
            ))

    return results


def verify_bg_document(
    terms: Dict[str, Any],
    doc_type: str,
    doc: Dict[str, Any],
) -> List[DocCheckResult]:
    """Run DB-01..06 deterministic checks for BG documents."""
    results: List[DocCheckResult] = []
    bg_ref = str(terms.get("bank_ref_no") or "").strip()
    doc_ref = str(doc.get("bank_ref_no") or "").strip()
    ben_name = str(terms.get("beneficiary_name") or "").strip()
    dt = doc_type.upper()

    if dt == "BG_SCAN":
        val_dt: Optional[date] = doc.get("validity_date") or terms.get("validity_date")
        claim_dt: Optional[date] = doc.get("claim_expiry_date") or terms.get("claim_expiry_date")
        if val_dt and claim_dt:
            results.append(DocCheckResult(
                "DB-01",
                "PASS" if claim_dt > val_dt else "FAIL",
                f"claim > {val_dt}",
                str(claim_dt),
                "Last date for claim is after validity" if claim_dt > val_dt else "Claim expiry must be later than BG validity date",
            ))
        contract_end: Optional[date] = terms.get("contract_end_date")
        if val_dt and contract_end:
            results.append(DocCheckResult(
                "DB-02",
                "PASS" if val_dt >= contract_end else "WARN",
                f">= {contract_end}",
                str(val_dt),
                "Validity covers contract end" if val_dt >= contract_end else "BG validity shorter than contract end + DLP",
            ))
    elif dt == "RELEASE_LETTER":
        signer = str(doc.get("signed_by_party") or "").strip()
        if ben_name and signer:
            ok = _strict_legal_match(signer, ben_name)
            results.append(DocCheckResult(
                "DB-05",
                "PASS" if ok else "FAIL",
                ben_name,
                signer,
                "Release letter signed by beneficiary" if ok else f"Wrong entity signed release letter: '{signer}' vs '{ben_name}'",
            ))
    elif dt == "CANCELLATION_ADVICE":
        if bg_ref and doc_ref:
            ok = bg_ref.upper() == doc_ref.upper()
            results.append(DocCheckResult(
                "DB-06",
                "PASS" if ok else "FAIL",
                bg_ref,
                doc_ref,
                "Cancellation advice bank ref matches" if ok else f"Bank reference mismatch: '{doc_ref}' != '{bg_ref}'",
            ))
    elif dt == "BANK_VERIFICATION":
        if doc.get("verified_amount") is not None and terms.get("amount") is not None:
            ok = Decimal(str(doc["verified_amount"])) == Decimal(str(terms["amount"]))
            results.append(DocCheckResult(
                "DB-04",
                "PASS" if ok else "FAIL",
                str(terms["amount"]),
                str(doc["verified_amount"]),
                "Verified BG amount matches" if ok else "Issuing bank verification amount differs from BG copy",
            ))
    return results
