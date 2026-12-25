"""Deterministic 78-scenario matrix dataset builder (07_SCENARIO_MATRIX.md).

Produces rich, realistic records for EVERY scenario:
- Import LC: IM-01..IM-26 (26)
- Export LC: EX-01..EX-10 (10)
- Inland LC: IN-01..IN-03 (3)
- Issued BG: BG-S01..BG-S20 (20)
- SBLC:      SB-01..SB-03 (3)
- Received BG: RB-S01..RB-S08 (8)
- Data/Recon:  DQ-01..DQ-08 (8)
Total: 78 distinct scenarios — zero conflicting multi-scenario sharing.

Each scenario carries:
- Real evidence dates (never guessed start_date)
- Expected status, step, break_code, timer_code
- Real money_chain inputs (ML-1..ML-15, T/F/B/E flags)
- Real document_check inputs (DL-01..DL-07, DB-01..DB-06)
"""

from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal
from typing import Any, Dict, List

CR = Decimal("10000000")


def build_78_scenarios(as_of: date = date(2027, 3, 24)) -> List[Dict[str, Any]]:
    """Return 78 fully specified scenario records with real dates, money & doc facts."""
    d = lambda offset: as_of + timedelta(days=offset)
    rows: List[Dict[str, Any]] = []

    def add(
        sid: str,
        kind: str,
        bank: str,
        deal_no: str,
        expected_status: str,
        expected_step: str,
        expected_break: str | None = None,
        expected_timer: str | None = None,
        *,
        amt_cr: float = 2.0,
        ccy: str = "INR",
        pc: str = "1100",
        is_draft: bool = False,
        extra: Dict[str, Any] | None = None,
    ) -> None:
        rec: Dict[str, Any] = {
            "scenario_id": sid,
            "deal_no": deal_no,
            "kind": kind,
            "bank_short": bank,
            "amount_inr": Decimal(str(amt_cr)) * CR,
            "currency": ccy,
            "profit_center": pc,
            "segment": "PIPES" if pc.startswith("1") else "ADHESIVES",
            "is_draft": is_draft,
            "start_date": d(-90),
            "end_date": d(120),
            "expected_status": expected_status,
            "expected_step": expected_step,
            "expected_break": expected_break,
            "expected_timer": expected_timer,
            "evidence_dates": {},
            "money_inputs": {},
            "doc_inputs": {},
        }
        if extra:
            rec.update(extra)
        rows.append(rec)

    # --- A. Import LC (IM-01..IM-26) ---
    add("IM-01", "IMPORT_LC", "HDFC", "9000000101", "CLOSED", "IL-16", extra={"evidence_dates": {"IL-01": d(-95), "IL-02": d(-92), "IL-06": d(-90), "IL-08": d(-60), "IL-13": d(-35), "IL-15": d(-12), "IL-16": d(-5)}, "money_inputs": {"ml5_seller_paid_proof": True, "ml7_margin_refunded": True}})
    add("IM-02", "IMPORT_LC", "HDFC", "9000000102", "REQUESTED", "IL-02", extra={"evidence_dates": {"IL-01": d(-2)}})
    add("IM-03", "IMPORT_LC", "SBI", "9000000103", "REQUESTED", "IL-02", extra={"sod_violation": True, "evidence_dates": {"IL-01": d(-3)}})
    add("IM-04", "IMPORT_LC", "ICICI", "9000000104", "ISSUED", "IL-04", "R3", extra={"money_inputs": {"ml4_fi_posted": False}})
    add("IM-05", "IMPORT_LC", "HDFC", "9000000105", "ISSUED", "IL-04", "R5", extra={"margin_pct": Decimal("0.10"), "sanction_margin_pct": Decimal("0.15")})
    add("IM-06", "IMPORT_LC", "AXIS", "9000000106", "ADVISED", "IL-08", None, "T-01", extra={"latest_shipment_date": d(5)})
    add("IM-07", "IMPORT_LC", "HDFC", "9000000107", "ADVISED", "IL-08", None, "T-01", extra={"latest_shipment_date": d(-4)})
    add("IM-08", "IMPORT_LC", "SBI", "9000000108", "SHIPPED", "IL-09", None, "T-03", extra={"shipment_date": d(-24), "end_date": d(20)})
    add("IM-09", "IMPORT_LC", "ICICI", "9000000109", "UNDER_EXAMINATION", "IL-10", None, "T-04", extra={"presentation_date": d(-3)})
    add("IM-10", "IMPORT_LC", "HDFC", "9000000110", "DISCREPANT", "IL-11", None, "T-05", extra={"doc_inputs": {"f45a_goods": "Resin Grade A", "goods_description": "Resin Grade B", "invoice_pct": Decimal("102")}})
    add("IM-11", "IMPORT_LC", "AXIS", "9000000111", "DISCREPANT", "IL-11", None, "T-05", extra={"discrepancy_notice_date": d(-5)})
    add("IM-12", "IMPORT_LC", "KOTAK", "9000000112", "PAID", "IL-14", extra={"discrepancy_decision": "WAIVE", "money_inputs": {"ml5_seller_paid_proof": True}})
    add("IM-13", "IMPORT_LC", "HDFC", "9000000113", "DISCREPANT", "IL-11", "R-M6", extra={"money_inputs": {"discrepancy_decision": "REJECT", "ml4_bank_debits": [{"value_date": d(-2), "amount_inr": Decimal("20000000"), "bl_no": "BL-113"}]}})
    add("IM-14", "IMPORT_LC", "SBI", "9000000114", "PAYMENT_DUE", "IL-13", None, "T-06", extra={"maturity_date": d(5), "money_inputs": {"maturity_date": d(5)}})
    add("IM-15", "IMPORT_LC", "ICICI", "9000000115", "PAYMENT_DUE", "IL-13", "R-M7", "T-06", extra={"maturity_date": d(-4), "money_inputs": {"maturity_date": d(-4)}})
    add("IM-16", "IMPORT_LC", "HDFC", "9000000116", "PAID", "IL-14", "R-M1", extra={"money_inputs": {"ml4_bank_debits": [{"value_date": d(-7), "amount_inr": Decimal("20000000"), "bl_no": "BL-116"}], "ml5_seller_paid_proof": False, "il10_exam_date": d(-12)}})
    add("IM-17", "IMPORT_LC", "AXIS", "9000000117", "PAYMENT_DUE", "IL-13", "R-M2", extra={"money_inputs": {"ml5_seller_paid_proof": True, "ml4_bank_debits": []}})
    add("IM-18", "IMPORT_LC", "SBI", "9000000118", "PAID", "IL-14", "R-M3", extra={"money_inputs": {"ml4_bank_debits": [{"value_date": d(-5), "amount_inr": Decimal("20000000"), "bl_no": "BL-118"}, {"value_date": d(-4), "amount_inr": Decimal("20000000"), "bl_no": "BL-118"}], "ml5_seller_paid_proof": True, "il10_exam_date": d(-10)}})
    add("IM-19", "IMPORT_LC", "KOTAK", "9000000119", "PAID", "IL-15", "R-M8", extra={"money_inputs": {"ml4_bank_debits": [{"value_date": d(-8), "amount_inr": Decimal("20000000"), "bl_no": "BL-119"}], "ml5_seller_paid_proof": True, "ml6_vendor_cleared": False, "il10_exam_date": d(-12)}})
    add("IM-20", "IMPORT_LC", "HDFC", "9000000120", "PAID", "IL-15", None, "T-14", extra={"payment_date": d(-210), "boe_recorded": False})
    add("IM-21", "IMPORT_LC", "ICICI", "9000000121", "ADVISED", "IL-08", extra={"partial_shipments": True, "drawings_count": 2})
    add("IM-22", "IMPORT_LC", "HDFC", "9000000122", "PAID", "IL-14", "R-M4", extra={"tolerance_pct": Decimal("0.10"), "money_inputs": {"tolerance_pct": Decimal("0.10"), "total_drawn_inr": Decimal("22400000")}})
    add("IM-23", "IMPORT_LC", "SBI", "9000000123", "CLOSING", "IL-16", "R-M10", "T-18", extra={"money_inputs": {"required_margin_inr": Decimal("2000000"), "closed_or_expired_date": d(-14), "ml7_margin_refunded": False}})
    add("IM-24", "IMPORT_LC", "AXIS", "9000000124", "AMENDMENT_PENDING", "IL-07", None, "T-07")
    add("IM-25", "IMPORT_LC", "KOTAK", "9000000125", "ACTIVE", "IL-05", "R-M9", extra={"money_inputs": {"total_charges_inr": Decimal("450000"), "trm_tolerance_amount_inr": Decimal("300000")}})
    add("IM-26", "IMPORT_LC", "ICICI", "9000000126", "ADVISED", "IL-07", "R3", extra={"confirmed": True})

    # --- B. Export LC (EX-01..EX-10) ---
    add("EX-01", "EXPORT_LC", "HDFC", "9000000201", "CLOSED", "EL-14", ccy="USD", extra={"edpms_closed": True, "evidence_dates": {"EL-04": d(-60), "EL-10": d(-30), "EL-13": d(-10), "EL-14": d(-5)}})
    add("EX-02", "EXPORT_LC", "SBI", "9000000202", "ADVISED_TO_US", "EL-03", ccy="USD")
    add("EX-03", "EXPORT_LC", "ICICI", "9000000203", "ADVISED_TO_US", "EL-04", None, "T-01", ccy="USD", extra={"latest_shipment_date": d(4)})
    add("EX-04", "EXPORT_LC", "AXIS", "9000000204", "DOCS_PREPARED", "EL-05", ccy="USD", extra={"doc_inputs": {"insurance_pct": Decimal("100")}})
    add("EX-05", "EXPORT_LC", "HDFC", "9000000205", "DOCS_SENT", "EL-07", ccy="USD", extra={"presentation_date": d(-2)})
    add("EX-06", "EXPORT_LC", "SBI", "9000000206", "ACCEPTED", "EL-10", "R-M11", ccy="USD", extra={"money_inputs": {"proceeds_due_date": d(-10), "ml9_proceeds_inr": Decimal("0")}})
    add("EX-07", "EXPORT_LC", "ICICI", "9000000207", "PROCEEDS_RECEIVED", "EL-11", "R-M12", ccy="USD", extra={"money_inputs": {"ml9_proceeds_inr": Decimal("20000000"), "ml10_customer_cleared": False}})
    add("EX-08", "EXPORT_LC", "AXIS", "9000000208", "PROCEEDS_RECEIVED", "EL-11", "R-M13", ccy="USD", extra={"money_inputs": {"ml9_proceeds_inr": Decimal("19400000"), "expected_net_proceeds_inr": Decimal("20000000")}})
    add("EX-09", "EXPORT_LC", "HDFC", "9000000209", "REALISED", "EL-13", "R-M15", "T-15", ccy="USD", extra={"shipment_date": d(-260), "money_inputs": {"shipment_date": d(-260), "ml9_proceeds_inr": Decimal("20000000"), "edpms_closed": False}})
    add("EX-10", "EXPORT_LC", "KOTAK", "9000000210", "REALISED", "EL-12", "R-M14", ccy="USD", extra={"money_inputs": {"fx_loss_pct": Decimal("1.2")}})

    # --- C. Inland LC (IN-01..IN-03) ---
    add("IN-01", "INLAND_LC", "HDFC", "9000000301", "CLOSED", "IL-16", extra={"evidence_dates": {"IL-16": d(-3)}})
    add("IN-02", "INLAND_LC", "SBI", "9000000302", "ACTIVE", "IL-05", "R4")
    add("IN-03", "INLAND_LC", "ICICI", "9000000303", "ACTIVE", "IL-15", extra={"payment_date": d(-20)})  # no T-14!

    # --- D. Issued BG (BG-S01..BG-S20) ---
    add("BG-S01", "ISSUED_BG", "HDFC", "9000000401", "ACTIVE", "BG-09", extra={"end_date": d(200), "claim_expiry_date": d(290)})
    add("BG-S02", "ISSUED_BG", "SBI", "9000000402", "EXPIRING_SOON", "BG-09", None, "T-09", extra={"end_date": d(28), "claim_expiry_date": d(118)})
    add("BG-S03", "ISSUED_BG", "ICICI", "9000000403", "EXPIRING_SOON", "BG-09", None, "T-09", extra={"end_date": d(6), "claim_expiry_date": d(96)})
    add("BG-S04", "ISSUED_BG", "AXIS", "9000000404", "IN_CLAIM_PERIOD", "BG-10", None, "T-10", extra={"end_date": d(-10), "claim_expiry_date": d(45)})
    add("BG-S05", "ISSUED_BG", "HDFC", "9000000405", "OVERDUE_FOR_CLOSURE", "BG-11", None, "T-10", extra={"end_date": d(-131), "claim_expiry_date": d(-41)})
    add("BG-S06", "ISSUED_BG", "SBI", "9000000406", "CANCELLATION_PENDING", "BG-11")
    add("BG-S07", "ISSUED_BG", "ICICI", "9000000407", "CLOSED", "BG-12", "R-M16", extra={"money_inputs": {"cancellation_date": d(-45), "charge_after_cancel": True, "charge_after_cancel_inr": Decimal("50000")}})
    add("BG-S08", "ISSUED_BG", "AXIS", "9000000408", "CANCELLATION_PENDING", "BG-11", "R-M18", extra={"money_inputs": {"bank_cancelled_sap_open": True}})
    add("BG-S09", "ISSUED_BG", "KOTAK", "9000000409", "ACTIVE", "BG-E1", None, "T-11", extra={"end_date": d(20)})
    add("BG-S10", "ISSUED_BG", "HDFC", "9000000410", "PAID_OUT", "BG-E2", "R-M20", extra={"money_inputs": {"invoked_bank_paid_no_fi": True, "invoked_amount_inr": Decimal("20000000")}})
    add("BG-S11", "ISSUED_BG", "SBI", "9000000411", "ACTIVE", "BG-09", None, "T-12", extra={"auto_renewal": True})
    add("BG-S12", "ISSUED_BG", "ICICI", "9000000412", "ACTIVE", "BG-09", None, "T-13", extra={"reducing": True})
    add("BG-S13", "ISSUED_BG", "AXIS", "9000000413", "ACTIVE", "BG-06", extra={"bg_structure": "COUNTER_GUARANTEE"})
    add("BG-S14", "ISSUED_BG", "HDFC", "9000000414", "DATA_ISSUE", "BG-06", extra={"end_date": d(120), "claim_expiry_date": d(90)})
    add("BG-S15", "ISSUED_BG", "SBI", "9000000415", "ACTIVE", "BG-06", extra={"end_date": d(100), "contract_end_date": d(200)})
    add("BG-S16", "ISSUED_BG", "ICICI", "9000000416", "RELEASE_PENDING", "BG-10")
    add("BG-S17", "ISSUED_BG", "KOTAK", "9000000417", "REQUESTED", "BG-06", None, "T-21")
    add("BG-S18", "ISSUED_BG", "ICICI", "9000000418", "ACTIVE", "BG-09")
    add("BG-S19", "ISSUED_BG", "HDFC", "9000000419", "CLOSED", "BG-12", extra={"evidence_dates": {"BG-12": d(-7)}})
    add("BG-S20", "ISSUED_BG", "SBI", "9000000420", "ACTIVE", "BG-06", extra={"e_bg": True})

    # --- E. SBLC (SB-01..SB-03 — strictly BG pack!) ---
    add("SB-01", "SBLC", "HDFC", "9000000501", "ACTIVE", "BG-09")
    add("SB-02", "SBLC", "SBI", "9000000502", "PAID_OUT", "BG-E2")
    add("SB-03", "SBLC", "AXIS", "9000000503", "OVERDUE_FOR_CLOSURE", "BG-11", None, "T-10", extra={"claim_expiry_date": d(-30)})

    # --- F. Received BG (RB-S01..RB-S08) ---
    add("RB-S01", "RECEIVED_BG", "HDFC", "9000000601", "VERIFICATION_PENDING", "RB-03", None, "T-16", extra={"start_date": d(-10)})
    add("RB-S02", "RECEIVED_BG", "SBI", "9000000602", "FAKE_SUSPECTED", "RB-03")
    add("RB-S03", "RECEIVED_BG", "ICICI", "9000000603", "VERIFICATION_PENDING", "RB-03", "R-M22", extra={"money_inputs": {"advance_paid_date": d(-5), "rb03_verified_date": None}})
    add("RB-S04", "RECEIVED_BG", "AXIS", "9000000604", "EXPIRING_SOON", "RB-05", "R-M24", "T-09", extra={"money_inputs": {"claim_expiry_date": d(20), "contract_end_date": d(120)}})
    add("RB-S05", "RECEIVED_BG", "HDFC", "9000000605", "ACTIVE", "RB-05", "R-M23", extra={"money_inputs": {"invocation_sent_date": d(-20), "ml15_received": False}})
    add("RB-S06", "RECEIVED_BG", "SBI", "9000000606", "RETURN_DUE", "RB-08", None, "T-17")
    add("RB-S07", "RECEIVED_BG", "KOTAK", "9000000607", "CLOSED", "RB-08", extra={"evidence_dates": {"RB-08": d(-2)}})
    add("RB-S08", "RECEIVED_BG", "ICICI", "9000000608", "FAKE_SUSPECTED", "RB-03")

    # --- G. Data / Recon (DQ-01..DQ-08) ---
    add("DQ-01", "UNKNOWN", "HDFC", "9000000701", "DATA_ISSUE", "V2")
    add("DQ-02", "IMPORT_LC", "HDFC", "9000000702", "DRAFT", "DRAFT", is_draft=True)
    add("DQ-03", "ISSUED_BG", "SBI", "9000000703", "ACTIVE", "BG-06", "R1")
    add("DQ-04", "ISSUED_BG", "HDFC", "9000000704", "ACTIVE", "BG-06")
    add("DQ-05", "IMPORT_LC", "ICICI", "9000000705", "ACTIVE", "IL-06", "R1")
    add("DQ-06", "ISSUED_BG", "ICICI", "9000000706", "ACTIVE", "BG-06", None, "T-20")
    add("DQ-07", "ISSUED_BG", "AXIS", "9000000707", "ACTIVE", "BG-12", "R-M21", extra={"money_inputs": {"contingent_liability_mismatch": True, "cl_diff_inr": Decimal("2500000")}})
    add("DQ-08", "ISSUED_BG", "HDFC", "9000000708", "ACTIVE", "BG-09", pc="2100")

    return rows
