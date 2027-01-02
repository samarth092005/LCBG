"""Deploy 3 §E.1: Event-table API tests verifying Register, Card, Bank Check, Limits & Overview stay consistent."""
import json, os, sys, urllib.request, urllib.error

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

def main():
    auth()
    print("=== Event-Table API Tests ===")
    # E0: Reset demo
    api("/admin/demo/reset", "POST", {})
    insts = api("/instruments")["rows"]
    assert len(insts) == 100, f"Expected 100 instruments, got {len(insts)}"
    print("  [PASS] Reset demo -> 100 scenarios loaded")

    # E1: Action Queue built from live cases + live limits (no stale KOTAK 91.40%)
    alerts = api("/alerts")["rows"]
    bad_kotak = [a for a in alerts if "KOTAK" in str(a.get("title","")).upper() and "91.4" in str(a.get("title",""))]
    assert len(bad_kotak) == 0, f"Stale KOTAK 91.40% found: {bad_kotak}"
    sanction_kotak = [a for a in alerts if "sanction renewal" in str(a.get("title","")).lower() and "kotak" in str(a.get("title","")).lower()]
    assert len(sanction_kotak) <= 1, f"Duplicate KOTAK sanction renewal found: {len(sanction_kotak)}"
    case_refs_in_queue = {str(a.get("bank_ref_no") or "") for a in alerts}
    assert any("0062" in r for r in case_refs_in_queue), "S062 missing from Action Queue"
    assert any("0039" in r for r in case_refs_in_queue), "S039 missing from Action Queue"
    assert any("0070" in r for r in case_refs_in_queue), "S070 missing from Action Queue"
    assert any("0079" in r for r in case_refs_in_queue), "S079 missing from Action Queue"
    blockers = api("/blockers")["rows"]
    open_blockers = [b for b in blockers if b.get("status") != "RESOLVED"]
    print(f"  [PASS] Action Queue live cases OK (S062/S039/S070/S079 present, 0 stale KOTAK 91.4%, open blockers={len(open_blockers)})")

    # E2: Overview tiles + expiry ladder + break age consistency
    dash = api("/dashboard/summary")
    ladder = dash.get("expiryLadder") or []
    assert any((w.get("bg", 0) + w.get("lc", 0)) > 0 for w in ladder), "Expiry ladder is empty!"
    breaks = api("/recon/breaks")["rows"]
    max_break_age = max([int(b.get("age_days") or 0) for b in breaks if b.get("status") in ("OPEN", "IN_PROGRESS")] or [0])
    dash_age = int((dash.get("tiles") or {}).get("reconciliation", {}).get("oldestDays") or 0)
    assert dash_age == max_break_age, f"Break age mismatch: Overview={dash_age}d vs Bank Check={max_break_age}d"
    print(f"  [PASS] Overview expiry ladder filled & break age consistent ({dash_age}d)")

    # E3: Limits exact match with Overview
    limits = api("/limits")
    lim_used = sum(float(l.get("used_inr") or 0) for l in (limits.get("limits") or []) if l.get("limit_type") == "TOTAL")
    ov_used = float((dash.get("cfoSummary") or {}).get("limitUsedInr") or 0)
    assert abs(lim_used - ov_used) < 1, f"Limit mismatch: Limits={lim_used} vs Overview={ov_used}"
    print(f"  [PASS] Limits used == Overview Limit used (INR {ov_used:,.0f})")

    # E4: Proof-gated close (S062 cannot close without proof)
    s062 = next(i for i in insts if "0062" in str(i.get("bank_ref_no") or ""))
    api(f"/instruments/{s062['id']}/decide", "POST", {"option_code": "RELEASE", "reason": "API event test"})
    s062_mid = api(f"/instruments/{s062['id']}")
    assert s062_mid["status"] != "CLOSED", "S062 closed without proof!"
    blocked = False
    try:
        api(f"/instruments/{s062['id']}/confirm-close", "POST", {"note": "should fail"})
    except urllib.error.HTTPError as e:
        blocked = e.code == 400
    assert blocked, "confirm-close did not reject missing proof with 400!"
    print("  [PASS] S062 Release -> awaiting cancellation, confirm-close blocked without proof")

    # E5: Demo clock +7d delivers scripted bank cancellation advice for S062 (NOT S079!)
    clk = api("/admin/demo/advance-clock", "POST", {"days": 7})
    assert clk.get("ok") and clk.get("as_of") == "2027-03-31", f"Clock failed: {clk}"
    s062_docs = api(f"/instruments/{s062['id']}").get("uploaded_documents") or []
    assert any(d.get("doc_type") == "CANCELLATION_ADVICE" and d.get("state") == "MATCHED" for d in s062_docs), "Scripted cancellation advice did not arrive!"
    print(f"  [PASS] Advance clock +7d -> {clk['as_of']}, scripted bank replies={clk.get('scripted_replies_count')}")

    # E6: Approval execution (S016 waiver via Vikram)
    api("/admin/settings/approval_policy", "PUT", {"value": "ALWAYS"})
    s016 = next(i for i in insts if "0016" in str(i.get("bank_ref_no") or ""))
    dec = api(f"/instruments/{s016['id']}/decide", "POST", {"option_code": "WAIVE", "reason": "API test"})
    assert dec.get("mode") == "WAITING_APPROVAL" and dec.get("approval_token"), f"Expected approval token: {dec}"
    apr = api(f"/approvals/{dec['approval_token']}/decide", "POST", {"decision": "APPROVE", "note": "Approved in event test"})
    assert apr.get("event_type") == "APPROVED_BY" and "waived" in str(apr.get("milestone","")).lower()
    print("  [PASS] S016 Waiver -> Vikram APPROVED_BY executed option")

    # E7: Reports live tie-out
    rep = api("/admin/reports/live")
    assert rep.get("statutory_notes") is not None, "Live reports missing statutory_notes"
    print("  [PASS] Live Reports & statutory notes healthy")

    # Final reset
    api("/admin/demo/reset", "POST", {})
    api("/admin/settings/approval_policy", "PUT", {"value": "ABOVE_AMOUNT"})
    print("=== ALL EVENT-TABLE API TESTS PASSED ===")

if __name__ == "__main__":
    main()
