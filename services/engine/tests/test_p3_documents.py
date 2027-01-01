"""P3 tests: DOC-01, DOC-02, DOC-03, DOC-04, DOC-05, DOC-06 (review schema), DOC-07, DOC-08."""

from lcbg_engine.docs.doc_checks import (
    build_ocr_unavailable_notice,
    classify_document,
    compute_doc_sha256,
    extract_bank_ref_from_content,
    get_critical_fields,
    parse_mt700_46a_47a,
    run_cross_document_checks,
    validate_critical_fields,
)


def test_doc01_ocr_unavailable_is_explicit():
    notice = build_ocr_unavailable_notice("GEMINI_API_KEY missing")
    assert notice["status"] == "OCR_UNAVAILABLE"
    assert notice["ocr_provider"] is None
    assert "never fabricating" in notice["message"]


def test_doc02_no_expiry_date_required_on_invoice():
    fields = get_critical_fields("COMMERCIAL_INVOICE")
    assert "expiry_date" not in fields
    res = validate_critical_fields(
        "COMMERCIAL_INVOICE",
        {
            "lc_number": "AXIS-LC-27-0016",
            "invoice_no": "INV-991",
            "invoice_date": "2027-03-10",
            "amount": 50000,
            "goods_description": "PVC Resin Grade K67",
        },
    )
    assert res["status"] == "MATCHED"
    assert res["missing"] == []


def test_doc03_cross_document_checks_catch_s016_s018():
    lc = {
        "bank_ref_no": "AXIS-LC-27-0016",
        "amount": 100000,
        "tolerance_pct": 5,
        "end_date": "2027-04-30",
        "latest_shipment_date": "2027-04-10",
        "presentation_days": 21,
        "goods_description": "PVC Resin",
    }
    docs_bad = [
        {"doc_type": "COMMERCIAL_INVOICE", "fields": {"lc_number": "AXIS-LC-27-0016", "amount": 108000, "goods_description": "Copper Rods"}},
        {"doc_type": "BILL_OF_LADING", "fields": {"lc_number": "WRONG-REF", "on_board_date": "2027-04-15", "presentation_date": "2027-05-10"}},
    ]
    res = run_cross_document_checks(lc, docs_bad, required_doc_types=["COMMERCIAL_INVOICE", "BILL_OF_LADING", "CERT_OF_ORIGIN"])
    assert res["overall"] == "MISMATCH"
    rules = {i["rule"] for i in res["issues"]}
    assert {"UCP600-Art30", "UCP600-Art18c", "UCP600-44C", "UCP600-Art14c", "UCP600-Art6", "UCP600-46A", "UCP600-Art14"}.issubset(rules)


def test_doc04_wrong_slot_warns_doc_type_mismatch():
    res = classify_document("Bill of Lading — Shipped on board — Port of loading: Shanghai — B/L No: BL123", declared_slot="COMMERCIAL_INVOICE")
    assert res["detected_type"] == "BILL_OF_LADING"
    assert res["mismatch"] is True
    assert "DOC_TYPE_MISMATCH" in res["warning"]


def test_doc05_parse_mt700_46a_47a():
    mt700 = """
    :20: AXISLC270004
    :46A:
    + SIGNED COMMERCIAL INVOICE IN 3 ORIGINALS
    + FULL SET CLEAN ON BOARD BILL OF LADING
    + CERTIFICATE OF ORIGIN ISSUED BY CHAMBER OF COMMERCE
    :47A:
    + THIRD PARTY DOCUMENTS ACCEPTABLE
    + ALL DOCUMENTS MUST SHOW LC NUMBER
    """
    parsed = parse_mt700_46a_47a(mt700)
    codes = {c["doc_type"] for c in parsed["checklist"]}
    assert {"COMMERCIAL_INVOICE", "BILL_OF_LADING", "CERT_OF_ORIGIN"}.issubset(codes)
    assert len(parsed["conditions"]) == 2


def test_doc07_extract_bank_ref_from_content():
    assert extract_bank_ref_from_content("SWIFT MT700\n:20: AXIS-LC-27-0004\n:31D: 270630") == "AXIS-LC-27-0004"
    assert extract_bank_ref_from_content("Guarantee No: HDFC-BG-2027-0091") == "HDFC-BG-2027-0091"
    assert extract_bank_ref_from_content("No reference inside document") is None


def test_doc08_sha256_fingerprint():
    h = compute_doc_sha256(b"TradeDesk evidence PDF")
    assert len(h) == 64
    assert h == compute_doc_sha256(b"TradeDesk evidence PDF")
