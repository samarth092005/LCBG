"""P1 tests (DAT-01, DAT-02, DAT-03): Curated 100-scenario dataset & plain PDF readability."""

from datetime import date

from lcbg_engine.dummy.scenario_generator import (
    build_plain_text_pdf,
    generate_curated_scenarios,
    normalise_status,
)


def test_exactly_100_unique_scenarios():
    bundle = generate_curated_scenarios(as_of=date(2027, 3, 24))
    assert bundle["count"] == 100
    assert len(bundle["instruments"]) == 100
    ids = [i["scenario_id"] for i in bundle["instruments"]]
    assert len(set(ids)) == 100
    assert ids[0] == "S001"
    assert ids[-1] == "S100"


def test_warnings_are_never_statuses():
    bundle = generate_curated_scenarios(as_of=date(2027, 3, 24))
    bad = {"EXPIRING_SOON", "PAYMENT_DUE", "OVERDUE", "OVERDUE_FOR_CLOSURE"}
    for inst in bundle["instruments"]:
        assert inst["status"] not in bad, f"{inst['scenario_id']} has warning status {inst['status']}"
        assert inst["source_mode"] == "MOCK"
        assert inst["as_of"] == "2027-03-24"


def test_normalise_status_rejects_warning_status():
    try:
        normalise_status("Expiring soon")
        raise AssertionError("Should have rejected warning status")
    except ValueError as e:
        assert "attention_flag" in str(e)


def test_all_10_groups_present():
    bundle = generate_curated_scenarios(as_of=date(2027, 3, 24))
    groups = {i["group"] for i in bundle["instruments"]}
    assert groups == set(range(1, 11))


def test_plain_pdf_is_readable_without_ascii85():
    pdf = build_plain_text_pdf(
        "Bank Advice - AXIS-LC-27-0004",
        [
            "Bank Ref: AXIS-LC-27-0004",
            "Amount: USD 250,000.00",
            "Date: 2027-03-24",
            "Status: ISSUED",
        ],
    )
    assert pdf.startswith(b"%PDF-1.4")
    assert b"ASCII85" not in pdf
    assert b"AXIS-LC-27-0004" in pdf
    assert b"USD 250,000.00" in pdf
