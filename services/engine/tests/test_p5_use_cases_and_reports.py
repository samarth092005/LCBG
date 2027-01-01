"""P5 tests: RUL-04, RUL-06, RUL-10, RUL-12, WF-08, UI-07, RPT-01..RPT-04, and INT-11."""

from datetime import date

from lcbg_engine.p5_finance_and_reports import (
    apply_amendment_r08,
    build_month_end_tieout_pack,
    build_statutory_notes,
    build_usance_maturity_ladder,
    check_idpms_edpms_ageing,
    compute_fx_revaluation,
    compute_linked_po_exposure,
    compute_partial_drawings_balance,
    evaluate_invocation_flow,
    format_brief_exception,
    parse_excel_bg_register_rows,
)


def test_rul04_partial_drawings_balance():
    res = compute_partial_drawings_balance(100000, 5, [{"amount": 40000}, {"amount": 25000}])
    assert res["max_drawable"] == 105000.0
    assert res["drawn_total"] == 65000.0
    assert res["remaining_balance"] == 40000.0
    assert res["overdrawn"] is False


def test_rul06_amendment_held_until_accepted():
    cur = {"version_no": 1, "amount_inr": 5000000}
    held = apply_amendment_r08(cur, field_changed="amount_inr", new_value=7000000, beneficiary_accepted=False)
    assert held["status"] == "HOLD_AWAITING_BENEFICIARY_ACCEPTANCE"
    assert held["effective_terms"]["amount_inr"] == 5000000

    eff = apply_amendment_r08(cur, field_changed="amount_inr", new_value=7000000, beneficiary_accepted=True)
    assert eff["status"] == "EFFECTIVE"
    assert eff["version_no"] == 2
    assert eff["effective_terms"]["amount_inr"] == 7000000


def test_rul10_fema2026_idpms_and_edpms():
    imp = check_idpms_edpms_ageing(kind="IMPORT_LC", reference_date=date(2027, 1, 1), as_of=date(2027, 3, 24), amount_inr=800000, contract_due_date=date(2027, 4, 10))
    assert imp["regime"] == "IDPMS"
    assert imp["small_boe_declaration_eligible"] is True
    assert imp["flagged"] is True

    exp = check_idpms_edpms_ageing(kind="EXPORT_LC", reference_date=date(2026, 6, 1), as_of=date(2027, 3, 24))
    assert exp["regime"] == "EDPMS"
    assert exp["window_days"] == 450


def test_rul12_fx_revaluation():
    r = compute_fx_revaluation(100000, "USD", booking_rate=83.0, closing_rate=84.5)
    assert r["booked_inr"] == 8300000.0
    assert r["revalued_inr"] == 8450000.0
    assert r["fx_diff_inr"] == 150000.0
    assert r["direction"] == "LOSS"


def test_wf08_invocation_and_ui07_po_exposure():
    inv = evaluate_invocation_flow(demand_amount_inr=2000000, bg_amount_inr=5000000, demand_date=date(2027, 3, 20), as_of=date(2027, 3, 24), recovered_inr=500000, paid=True)
    assert inv["valid_demand_amount"] is True
    assert inv["outstanding_recovery_inr"] == 1500000.0
    assert inv["status"] == "PAID_RECOVERY_OPEN"

    exp = compute_linked_po_exposure(10000000, [{"kind": "IMPORT_LC", "amount_inr": 6000000}, {"kind": "ISSUED_BG", "amount_inr": 2500000}])
    assert exp["total_exposure_inr"] == 8500000.0
    assert exp["utilisation_pct"] == 85.0
    assert exp["over_exposed"] is False


def test_rpt01_to_rpt04_reproducible_reports():
    exc = format_brief_exception({"rule_id": "R09", "exception_id": "EX-02", "severity": "HIGH", "deal_no": "SC-S070", "bank": "ICICI", "amount_inr": 5000000, "days_to_deadline": 12, "owner": "CONTRACT_OWNER", "suggested_next_action": "Release BG"})
    assert exc["rule_id"] == "R09" and exc["days_to_deadline"] == 12

    p1 = build_month_end_tieout_pack(bank_short="HDFC", period="2027-03", trm_total_inr=1000, fi_total_inr=1000, bank_total_inr=1000, signed_by="approver@demo.local")
    p2 = build_month_end_tieout_pack(bank_short="HDFC", period="2027-03", trm_total_inr=1000, fi_total_inr=1000, bank_total_inr=1000, signed_by="approver@demo.local")
    assert p1 == p2 and p1["reconciled"] is True and p1["locked"] is True

    notes = build_statutory_notes([
        {"kind": "ISSUED_BG", "bg_type": "PERFORMANCE", "amount_inr": 1000000, "required_margin_inr": 100000, "status": "ACTIVE"},
        {"kind": "ISSUED_BG", "bg_type": "FINANCIAL", "amount_inr": 2000000, "required_margin_inr": 200000, "status": "ACTIVE"},
        {"kind": "IMPORT_LC", "amount_inr": 3000000, "required_margin_inr": 450000, "status": "ACTIVE"},
    ], as_of=date(2027, 3, 24))
    assert notes["ind_as_37_contingent_guarantees_inr"] == 1000000.0
    assert notes["ind_as_109_financial_guarantees_inr"] == 2000000.0
    assert notes["lc_commitments_inr"] == 3000000.0
    assert notes["ind_as_7_restricted_margin_fd_inr"] == 750000.0

    ladder = build_usance_maturity_ladder([{"maturity_date": "2027-03-26", "amount_inr": 500000, "status": "UTILISED"}], as_of=date(2027, 3, 24))
    assert len(ladder) == 13 and ladder[0]["outflow_inr"] == 500000.0


def test_int11_excel_bg_register_loader():
    loaded = parse_excel_bg_register_rows([{"BG No": "BG-01", "Bank": "hdfc", "Beneficiary": "NHAI", "Amount INR": 2500000, "Expiry Date": "2027-12-31"}])
    assert len(loaded) == 1
    assert loaded[0]["source_mode"] == "EXCEL"
    assert loaded[0]["bank_short"] == "HDFC"
