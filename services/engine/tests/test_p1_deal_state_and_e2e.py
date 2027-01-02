"""P1 tests: STA-01, STA-06, STA-07, STA-08, DAT-04, and headline scenarios S027/S071/S081."""

from datetime import date
from pathlib import Path
import yaml

from lcbg_engine.deal_state import is_evidence_verified, is_valid_status_transition
from lcbg_engine.dummy.scenario_generator import generate_curated_scenarios
from lcbg_engine.exceptions import compute_rule_due_date, evaluate_daily_exceptions


def test_sta01_forward_only_status_transitions():
    assert is_valid_status_transition("REQUESTED", "IN_APPROVAL")
    assert is_valid_status_transition("ACTIVE", "UTILISED")
    assert is_valid_status_transition("UTILISED", "CLOSED")
    assert is_valid_status_transition("ACTIVE", "ON_HOLD")
    assert not is_valid_status_transition("UTILISED", "REQUESTED")
    assert not is_valid_status_transition("CLOSED", "ACTIVE")


def test_sta06_exceptions_are_deduplicated():
    dup_deal = {
        "deal_no": "SC-S070",
        "bank_ref_no": "ICICI-BG-27-0070",
        "kind": "ISSUED_BG",
        "status": "ACTIVE",
        "end_date": "2027-01-01",
        "claim_expiry_date": "2027-02-01",
        "amount_inr": 10000000,
    }
    excs = evaluate_daily_exceptions([dup_deal, dup_deal], as_of=date(2027, 3, 24))
    keys = [(e.get("deal_no"), e.get("bank_ref_no"), e.get("exception_id"), e.get("rule_id")) for e in excs]
    assert len(keys) == len(set(keys))


def test_sta07_mismatch_doc_never_ticks_journey():
    assert not is_evidence_verified({"extraction_status": "MISMATCH"})
    assert not is_evidence_verified({"extraction_status": "FAILED"})
    assert not is_evidence_verified({"extraction_status": "REJECTED"})
    assert not is_evidence_verified({"extraction_status": "NEEDS_REVIEW"})
    assert is_evidence_verified({"extraction_status": "MATCHED"})
    assert is_evidence_verified({"extraction_status": "NEEDS_REVIEW", "confirmed_by": "approver@demo.local"})


def test_sta08_rule_due_date_is_expiry_minus_lead_days():
    assert compute_rule_due_date(date(2027, 4, 23), lead_days=30) == date(2027, 3, 24)


def test_dat04_sim_scripts_and_headline_scenarios():
    scripts_path = Path(__file__).resolve().parents[3] / "config" / "sim_scripts" / "default.yaml"
    data = yaml.safe_load(scripts_path.read_text(encoding="utf-8"))
    sids = {s["scenario_id"] for s in data["scripts"]}
    assert {"S004", "S015", "S021", "S062", "S072", "S081"}.issubset(sids)

    bundle = generate_curated_scenarios(as_of=date(2027, 3, 24))
    by_id = {i["scenario_id"]: i for i in bundle["instruments"]}
    assert {"S027", "S071", "S081"}.issubset(set(by_id.keys()))


def test_s039_lc_lapse_path_reaches_close():
    """S039: an unused import LC that lapses must never fall back to 'Upload shipping documents'."""
    from lcbg_engine.deal_state import situation

    start = situation({"kind": "IMPORT_LC", "status": "ACTIVE", "attention_flag": "Expiry in 15 days, unused balance"})
    assert start["situation"] == "LC_EXPIRING_UNUSED"
    for flag in ("Awaiting bank cancellation advice", "Cancellation advice arrived (MATCHED) — ready to confirm close"):
        card = situation({"kind": "IMPORT_LC", "status": "ACTIVE", "attention_flag": flag})
        assert card["situation"] == "LC_CANCEL_IN_PROGRESS"
        assert "Upload shipping documents" not in [o["label"] for o in card["options"]]
    # BGs keep their own release playbook.
    bg = situation({"kind": "ISSUED_BG", "status": "ACTIVE", "attention_flag": "Awaiting bank cancellation advice"})
    assert bg["situation"] == "BG_RELEASE_IN_PROGRESS"
