"""P4 tests: AGT-01, AGT-02, AGT-05, WF-07, UI-03, UI-04, UI-05, UI-06."""

from datetime import date

from lcbg_engine.agents.uc_orchestrator import (
    advance_case_on_clock_or_event,
    build_cfo_weekly_digest,
    build_one_line_summary,
    check_ai_guard_by_source,
    evaluate_bank_chase,
    group_queue_by_actor,
    render_blocker_draft,
)


def test_agt01_clock_moves_s063_and_s077_without_manual_step():
    s063 = advance_case_on_clock_or_event(
        {"uc": "UC1", "status": "ACTIVE", "end_date": "2027-04-08"},
        as_of=date(2027, 3, 24),
    )
    assert s063["next_step"] == "EXTEND_OR_RELEASE_DECISION_15D"
    assert s063["owner"] == "CONTRACT_OWNER"

    s077 = advance_case_on_clock_or_event(
        {"uc": "UC1", "status": "ACTIVE", "chase_sent_date": "2027-03-12", "chase_replied": False},
        as_of=date(2027, 3, 24),
    )
    assert s077["next_step"] == "ESCALATE_TO_RM_AND_CFO"
    assert s077["chase"]["reminders_sent"] == 3
    assert s077["chase"]["escalate"] is True


def test_agt02_source_aware_ai_guard():
    assert check_ai_guard_by_source("MOCK")["allowed"] is True
    assert check_ai_guard_by_source("S21", approved_enterprise_provider=False)["allowed"] is False
    assert check_ai_guard_by_source("S21", approved_enterprise_provider=True)["allowed"] is True


def test_wf07_bank_chase_reminders():
    ch = evaluate_bank_chase(date(2027, 3, 12), date(2027, 3, 20), replied=False)
    assert ch["days_elapsed"] == 8
    assert ch["reminders_sent"] == 2
    assert ch["next_reminder_day"] == 12
    assert ch["escalate"] is False


def test_agt05_and_ui05_extension_draft_includes_date_and_cost():
    d = render_blocker_draft(
        "EXTEND_REQUEST",
        {"bank_ref_no": "SBI-BG-27-0066", "bank_short": "SBI", "counterparty_name": "NHAI", "amount_inr": 10000000},
        new_expiry_date="2027-12-31",
        extend_cost_inr=60000,
    )
    assert d["draft_only"] is True
    assert "2027-12-31" in d["subject"]
    assert "60000.00" in d["body"]


def test_ui03_ui04_ui06_cfo_helpers():
    grouped = group_queue_by_actor([
        {"id": 1, "owner": "BANK"},
        {"id": 2, "owner": "SUPPLIER"},
        {"id": 3, "owner": "DATA_MISSING"},
        {"id": 4, "owner": "Treasury Ops"},
    ])
    assert len(grouped["BANK"]) == 1
    assert len(grouped["COUNTERPARTY"]) == 1
    assert len(grouped["DATA"]) == 1
    assert len(grouped["OUR_TEAM"]) == 1

    s = build_one_line_summary({"bank_ref_no": "AXIS-LC-27-0004", "status": "ACTIVE", "open_item": "Upload MT700", "owner": "Bank", "end_date": "2027-06-30"})
    assert "AXIS-LC-27-0004" in s and "Bank" in s

    dig = build_cfo_weekly_digest(
        as_of="2027-03-24",
        limit_tied_inr=10000000,
        margin_blocked_inr=1000000,
        dead_bg_commission_inr=50000,
        freed_this_month_inr=2500000,
        pending_decisions=[{"id": "p1"}],
    )
    assert "1 decision(s) waiting" in dig["subject"]
