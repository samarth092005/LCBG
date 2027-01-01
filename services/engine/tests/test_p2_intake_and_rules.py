"""P2 tests: INT-05, INT-06, INT-08, RUL-01, RUL-05, RUL-13, RUL-14."""

from datetime import date

from lcbg_engine.intake_rules import (
    check_r02_legal_name,
    check_r03_lc_dates,
    check_r05_sanction_tariff,
    check_trm_approval_activity,
    compare_received_bg_with_po,
    compute_banking_days_remaining,
    compute_commission_wasted_from_flows,
    derive_lc_closure_checks,
    detect_duplicate_deal,
    determine_gate_for_action,
    evaluate_import_checks,
    is_margin_released_proven,
    match_request_to_trm_deal,
)


def test_int05_trm_activity_requires_02():
    res_missing = check_trm_approval_activity([{"code": "01", "status": "DONE"}])
    assert not res_missing["approved"]
    assert res_missing["flag"] == "TRM_CHECKER_02_MISSING"

    res_ok = check_trm_approval_activity([{"code": "01"}, {"code": "02"}])
    assert res_ok["approved"]
    assert res_ok["flag"] is None


def test_int06_match_order():
    deals = [
        {"deal_no": "3000001001", "external_ref": "REQ-100", "bank_ref_no": "SBI-LC-1", "po_no": "PO-1", "bank_short": "SBI", "amount": 500000},
    ]
    assert match_request_to_trm_deal({"request_id": "REQ-100"}, deals)["method"] == "REQUEST_ID"
    assert match_request_to_trm_deal({"deal_no": "3000001001"}, deals)["method"] == "DEAL_NO"
    assert match_request_to_trm_deal({"bank_ref_no": "SBI-LC-1"}, deals)["method"] == "BANK_REF"
    prop = match_request_to_trm_deal({"po_no": "PO-1", "bank_short": "SBI", "amount": 500000}, deals)
    assert prop["mode"] == "PROPOSE_ONLY"
    assert prop["method"] == "PO_BANK_AMOUNT"


def test_int08_duplicate_blocked():
    existing = [{"deal_no": "3000001001", "po_no": "PO-99", "bank_short": "HDFC", "amount": 1000000}]
    dup = detect_duplicate_deal({"deal_no": "NEW-1", "po_no": "PO-99", "bank_short": "HDFC", "amount": 1000000}, existing)
    assert dup["duplicate"] is True
    assert "3000001001" in dup["reason"]


def test_rul01_r02_rejects_abbreviation():
    res = check_r02_legal_name("NHAI", "National Highways Authority of India")
    assert res["status"] == "FAIL"
    assert res["diff"]["master"] == "National Highways Authority of India"

    ok = check_r02_legal_name("National Highways Authority of India", "National Highways Authority of India")
    assert ok["status"] == "PASS"


def test_rul05_banking_days_with_holiday():
    # Mon 2027-03-22 + 5 banking days with Wed 2027-03-24 holiday -> Tue 2027-03-30
    deadline, rem = compute_banking_days_remaining(
        date(2027, 3, 22), 5, as_of=date(2027, 3, 29), holidays={date(2027, 3, 24)}
    )
    assert deadline == date(2027, 3, 30)
    assert rem == 1


def test_rul13_commission_wasted_never_exceeds_paid():
    flows = [
        {"category": "COMMISSION", "amount_inr": 20000, "due_date": "2026-12-01"},
        {"category": "COMMISSION", "amount_inr": 18245, "due_date": "2027-03-01"},
    ]
    res = compute_commission_wasted_from_flows(flows, stop_date=date(2027, 1, 15))
    assert res["total_commission_paid_inr"] == 38245.0
    assert res["commission_wasted_inr"] == 18245.0
    assert res["commission_wasted_inr"] <= res["total_commission_paid_inr"]


def test_rul14_margin_released_requires_proof():
    bad = is_margin_released_proven(margin_held_inr=2000000, statement_margin_credit=False, docs=[])
    assert bad["verified"] is False
    ok_doc = is_margin_released_proven(margin_held_inr=2000000, docs=["FD_RELEASE_ADVICE"])
    assert ok_doc["verified"] is True
    ok_stmt = is_margin_released_proven(margin_held_inr=2000000, statement_margin_credit=True)
    assert ok_stmt["verified"] is True


def test_int07_import_checks_path_a_and_b():
    res_b = evaluate_import_checks(
        {"deal_no": "3000001010", "bank_short": "SBI", "amount": 100000, "kind": "IMPORT_LC", "end_date": "2027-06-30", "latest_shipment_date": "2027-05-30", "activities": [{"code": "01"}]},
        path="B",
        as_of=date(2027, 3, 24),
    )
    assert res_b["next_status"] == "IMPORTED_CHECKING"

    res_ok = evaluate_import_checks(
        {"deal_no": "3000001011", "bank_short": "SBI", "amount": 100000, "kind": "IMPORT_LC", "end_date": "2027-06-30", "latest_shipment_date": "2027-05-30", "activities": [{"code": "01"}, {"code": "02"}], "bank_advice_matched": True},
        path="B",
        as_of=date(2027, 3, 24),
    )
    assert res_ok["next_status"] == "ACTIVE"


def test_rul02_r03_lc_dates_check():
    ok = check_r03_lc_dates(expiry_date="2027-06-30", latest_shipment_date="2027-05-31", presentation_days=21)
    assert ok["status"] == "PASS"
    bad = check_r03_lc_dates(expiry_date="2027-06-10", latest_shipment_date="2027-05-31", presentation_days=21)
    assert bad["status"] == "FAIL"


def test_rul03_r05_sanction_tariff():
    tariffs = [{"bank_short": "HDFC", "instrument_kind": "ISSUED_BG", "commission_rate_pct": 1.25, "margin_pct": 10}]
    assert check_r05_sanction_tariff(bank_short="HDFC", kind="ISSUED_BG", commission_rate_pct=1.0, margin_pct=10, tariffs=tariffs)["status"] == "PASS"
    assert check_r05_sanction_tariff(bank_short="HDFC", kind="ISSUED_BG", commission_rate_pct=1.8, margin_pct=5, tariffs=tariffs)["status"] == "FAIL"


def test_rul15_lc_closure_checks_and_wf04_gates():
    chks = derive_lc_closure_checks(trm_status="SETTLED", on_bank_statement=False, remaining_balance_inr=0, margin_held_inr=0)
    assert all(v["done"] for v in chks.values())
    assert determine_gate_for_action("AMEND")["gate"] == 2
    assert determine_gate_for_action("DISCREPANCY_WAIVER")["gate"] == 3
    assert determine_gate_for_action("INVOCATION")["gate"] == 4
    assert determine_gate_for_action("CLOSURE_NO_ORIGINAL")["gate"] == 5


def test_rul08_received_bg_compare_po():
    res = compare_received_bg_with_po(
        {"amount_inr": 900000, "counterparty_name": "Acme Ltd", "verification_status": "PENDING"},
        {"required_bg_amount_inr": 1000000, "vendor_name": "Acme Ltd"},
        receipt_date=date(2027, 3, 22),
        as_of=date(2027, 3, 24),
    )
    assert res["advance_blocked"] is True
    assert not res["matches_po"]
    assert res["banking_days_remaining"] == 3
