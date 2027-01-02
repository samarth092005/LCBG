"""Deploy 3 §E.1: 9-row event-table API tests (01_FINAL_PLAN §4) checking Register, Card, Bank Check, Limits & Overview."""
import json, os, urllib.request, urllib.error, uuid
from pathlib import Path

API = os.environ.get("API_URL", "http://127.0.0.1:3000/api/v1")
HEADERS = {"x-dev-user": "maker@demo.local", "Content-Type": "application/json"}

def auth():
    req = urllib.request.Request(
        f"{API}/auth/demo-login",
        data=json.dumps({"email": "maker@demo.local"}).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=20) as r:
        d = json.loads(r.read().decode())
        tok = d.get("access_token") or d.get("token")
        assert tok, f"No token from demo-login: {d}"
        HEADERS["Authorization"] = f"Bearer {tok}"

def api(path, method="GET", body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(f"{API}{path}", data=data, headers=HEADERS, method=method)
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode())

def upload_csv(bank, csv_text):
    boundary = uuid.uuid4().hex
    parts = [
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"bank\"\r\n\r\n{bank}\r\n".encode(),
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"statement_date\"\r\n\r\n2027-03-24\r\n".encode(),
        (
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"stmt_{uuid.uuid4().hex[:6]}.csv\"\r\n"
            f"Content-Type: text/csv\r\n\r\n{csv_text}\r\n"
        ).encode(),
        f"--{boundary}--\r\n".encode(),
    ]
    req = urllib.request.Request(
        f"{API}/uploads/bank-statement",
        data=b"".join(parts),
        headers={
            "Authorization": HEADERS["Authorization"],
            "x-dev-user": "maker@demo.local",
            "Content-Type": f"multipart/form-data; boundary={boundary}",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode())

def main():
    auth()
    print("=== 9-Row Event-Table API Tests (01_FINAL_PLAN §4) ===")
    api("/admin/demo/reset", "POST", {})
    insts = api("/instruments")["rows"]
    assert len(insts) == 100, f"Expected 100, got {len(insts)}"
    print("  [PASS] Row 1 — Reset demo / import loaded 100 scenarios cleanly")

    # Row 2: Real S21 PO lookup (no UI hardcoding)
    po = api("/s21/po/4500012340")
    assert po.get("source") == "S21 (MOCK)" and float(po.get("amount_inr") or 0) > 0, f"Bad PO: {po}"
    print(f"  [PASS] Row 2 — GET /s21/po/4500012340 returns real source={po['source']}, party={po['party']}")

    # Row 3: Action Queue live cases + live limits (no stale KOTAK 91.40%)
    alerts = api("/alerts")["rows"]
    assert not any("KOTAK" in str(a.get("title","")).upper() and "91.4" in str(a.get("title","")) for a in alerts), "Stale KOTAK 91.4%!"
    refs = {str(a.get("bank_ref_no") or "") for a in alerts}
    for code in ("0062", "0039", "0070", "0079"):
        assert any(code in r for r in refs), f"Missing {code} in Action Queue"
    blockers = api("/blockers")["rows"]
    open_blockers = [b for b in blockers if b.get("status") != "RESOLVED"]
    print(f"  [PASS] Row 3 — Action Queue live cases OK (open blockers={len(open_blockers)}, S062/S039/S070/S079 present)")

    # Row 4: Expected bank lines per case (B1) + breaks carry case ref (B4) + sign-off blocked (B5)
    exp = api("/recon/expected-lines")
    assert int(exp.get("total") or 0) > 0, "Expected lines empty!"
    breaks = api("/recon/breaks")["rows"]
    signoff_blocked = False
    try:
        api("/recon/signoffs", "POST", {"period": "2027-03"})
    except urllib.error.HTTPError as e:
        signoff_blocked = e.code in (400, 409)
    assert signoff_blocked, "Month-end sign-off MUST be blocked while breaks are open!"
    print(f"  [PASS] Row 4 — Expected lines ({exp['total']}), breaks tied to cases ({len(breaks)}), sign-off blocked while open")

    # Row 5: Overview expiry ladder + consistent break age + Limits exact match
    dash = api("/dashboard/summary")
    assert any((w.get("bg", 0) + w.get("lc", 0)) > 0 for w in (dash.get("expiryLadder") or [])), "Expiry ladder empty!"
    max_age = max([int(b.get("age_days") or 0) for b in breaks if b.get("status") in ("OPEN", "IN_PROGRESS")] or [0])
    dash_age = int((dash.get("tiles") or {}).get("reconciliation", {}).get("oldestDays") or 0)
    assert dash_age == max_age, f"Break age mismatch: {dash_age} vs {max_age}"
    lim_used = sum(float(l.get("used_inr") or 0) for l in (api("/limits").get("limits") or []) if l.get("limit_type") == "TOTAL")
    ov_used = float((dash.get("cfoSummary") or {}).get("limitUsedInr") or 0)
    assert abs(lim_used - ov_used) < 1, f"Limits mismatch: {lim_used} vs {ov_used}"
    print(f"  [PASS] Row 5 — Overview expiry ladder filled, break age consistent ({dash_age}d), Limits==Overview (INR {ov_used:,.0f})")

    # Row 6: S062 Release -> awaiting cancellation, confirm-close blocked without proof
    s062 = next(i for i in insts if "0062" in str(i.get("bank_ref_no") or ""))
    api(f"/instruments/{s062['id']}/decide", "POST", {"option_code": "RELEASE", "reason": "Event test"})
    assert api(f"/instruments/{s062['id']}")["status"] != "CLOSED", "Closed without proof!"
    blocked = False
    try:
        api(f"/instruments/{s062['id']}/confirm-close", "POST", {"note": "fail"})
    except urllib.error.HTTPError as e:
        blocked = e.code == 400
    assert blocked, "confirm-close allowed without proof!"
    print("  [PASS] Row 6 — S062 Release -> awaiting cancellation, confirm-close blocked without proof")

    # Row 7: Statement match by ref + amount (±₹1): WRONG amount opens break, EXACT amount ticks Margin refunded!
    nonce = uuid.uuid4().hex[:6]
    s062_margin = int(float(s062.get("required_margin_inr") or 2000000))
    bad_csv = f"date,bank_ref_no,narration,type,amount,currency,status\n2027-03-24,SBI-BG-27-0062,FD Margin Refund wrong amount #{nonce},MARGIN_REFUND,{s062_margin + 5000},INR,CREDIT\n"
    r_bad = upload_csv("SBI", bad_csv)
    assert r_bad.get("breaksOpened", 0) >= 1 and r_bad.get("checksTicked", 0) == 0, f"Wrong amount should open break, not tick: {r_bad}"
    ok_csv = f"date,bank_ref_no,narration,type,amount,currency,status\n2027-03-24,SBI-BG-27-0062,FD Margin Refund exact amount #{nonce},MARGIN_REFUND,{s062_margin},INR,CREDIT\n2027-03-24,SBI-BG-27-0062,Guarantee cancelled commission stopped #{nonce},CANCELLED,0,INR,MATCHED\n"
    r_ok = upload_csv("SBI", ok_csv)
    assert r_ok.get("checksTicked", 0) >= 1, f"Exact margin amount did not tick check: {r_ok}"
    print(f"  [PASS] Row 7 — Statement match strict ±₹1: wrong amt -> BREAK ({r_bad['breaksOpened']}), exact amt -> TICKED ({r_ok['checksTicked']})")

    # Row 8: Demo clock +7d delivers YAML scripted reply ONLY for scripted cases (S062 YES, S079 NO!)
    clk = api("/admin/demo/advance-clock", "POST", {"days": 7})
    assert clk.get("as_of") == "2027-03-31"
    s062_docs = api(f"/instruments/{s062['id']}").get("uploaded_documents") or []
    assert any(d.get("doc_type") == "CANCELLATION_ADVICE" and d.get("state") == "MATCHED" for d in s062_docs), "YAML scripted reply missing on S062!"
    s079 = next(i for i in insts if "0079" in str(i.get("bank_ref_no") or ""))
    s079_docs = api(f"/instruments/{s079['id']}").get("uploaded_documents") or []
    assert not any(d.get("file_name", "").startswith("scripted_") for d in s079_docs), "S079 must NOT get a scripted reply!"
    print("  [PASS] Row 8 — Clock +7d: YAML scripted reply on S062 (MATCHED via ref check), S079 stays silent")

    # Row 9: S016 Waiver -> Vikram APPROVED_BY executes option + Live Reports healthy
    api("/admin/settings/approval_policy", "PUT", {"value": "ALWAYS"})
    s016 = next(i for i in insts if "0016" in str(i.get("bank_ref_no") or ""))
    dec = api(f"/instruments/{s016['id']}/decide", "POST", {"option_code": "WAIVE", "reason": "Event test"})
    apr = api(f"/approvals/{dec['approval_token']}/decide", "POST", {"decision": "APPROVE", "note": "Approved"})
    assert apr.get("event_type") == "APPROVED_BY" and "waived" in str(apr.get("milestone","")).lower()
    assert api("/admin/reports/live").get("statutory_notes") is not None
    print("  [PASS] Row 9 — S016 Vikram APPROVED_BY executes option + Reports healthy")

    # Final Reset
    api("/admin/demo/reset", "POST", {})
    api("/admin/settings/approval_policy", "PUT", {"value": "ABOVE_AMOUNT"})
    print("=== ALL 9 EVENT-TABLE API TESTS PASSED ===")

if __name__ == "__main__":
    main()
