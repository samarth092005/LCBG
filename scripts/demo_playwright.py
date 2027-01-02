"""Deploy 3 §E.2: Full DEMO_SCRIPT Playwright run (committed in repo) with real UI clicks & file uploads."""
import json, os, re, urllib.request, urllib.error, uuid
from pathlib import Path
from playwright.sync_api import sync_playwright

API = os.environ.get("API_URL", "http://127.0.0.1:3000/api/v1")
WEB = os.environ.get("WEB_URL", "http://localhost:5173")
TAG = "live" if "cfapps" in WEB else "local"
SHOTS = Path(os.environ.get("SHOTS_DIR", str(Path(__file__).resolve().parents[1] / "artifacts" / f"demo_{TAG}")))
SHOTS.mkdir(parents=True, exist_ok=True)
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

def make_plain_pdf(path: Path, lines):
    content_lines = ["BT /F1 12 Tf 50 750 Td 16 TL"]
    for ln in lines:
        esc = ln.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
        content_lines.append(f"({esc}) Tj T*")
    content_lines.append("ET")
    stream = "\n".join(content_lines).encode("latin-1", "replace")
    pdf = (
        b"%PDF-1.4\n"
        b"1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n"
        b"2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n"
        b"3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n"
        + f"4 0 obj << /Length {len(stream)} >> stream\n".encode()
        + stream
        + b"\nendstream endobj\n"
        b"5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n"
        b"trailer << /Root 1 0 R >>\n%%EOF\n"
    )
    path.write_bytes(pdf)
    return path

def upload_doc(inst_id, doc_type, pdf_path: Path):
    boundary = uuid.uuid4().hex
    parts = [
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"instrument_id\"\r\n\r\n{inst_id}\r\n".encode(),
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"doc_type\"\r\n\r\n{doc_type}\r\n".encode(),
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{pdf_path.name}\"\r\nContent-Type: application/pdf\r\n\r\n".encode()
        + pdf_path.read_bytes()
        + b"\r\n",
        f"--{boundary}--\r\n".encode(),
    ]
    req = urllib.request.Request(
        f"{API}/uploads/document",
        data=b"".join(parts),
        headers={"Authorization": HEADERS["Authorization"], "x-dev-user": "maker@demo.local", "Content-Type": f"multipart/form-data; boundary={boundary}"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode())

def upload_csv(bank, csv_path: Path):
    boundary = uuid.uuid4().hex
    parts = [
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"bank\"\r\n\r\n{bank}\r\n".encode(),
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"statement_date\"\r\n\r\n2027-03-24\r\n".encode(),
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{csv_path.name}\"\r\nContent-Type: text/csv\r\n\r\n".encode()
        + csv_path.read_bytes()
        + b"\r\n",
        f"--{boundary}--\r\n".encode(),
    ]
    req = urllib.request.Request(
        f"{API}/uploads/bank-statement",
        data=b"".join(parts),
        headers={"Authorization": HEADERS["Authorization"], "x-dev-user": "maker@demo.local", "Content-Type": f"multipart/form-data; boundary={boundary}"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode())

def main():
    auth()
    print(f"=== Full DEMO_SCRIPT Playwright ({TAG.upper()}: {WEB}) ===")
    api("/admin/demo/reset", "POST", {})
    api("/admin/settings/approval_policy", "PUT", {"value": "ABOVE_AMOUNT"})
    api("/admin/settings/approval_doa_inr", "PUT", {"value": 25000000})

    insts = api("/instruments")["rows"]
    s062 = next(i for i in insts if "0062" in str(i.get("bank_ref_no") or ""))
    s039 = next(i for i in insts if "0039" in str(i.get("bank_ref_no") or ""))
    s016 = next(i for i in insts if "0016" in str(i.get("bank_ref_no") or ""))

    rel_pdf = make_plain_pdf(SHOTS / "s062_release.pdf", [
        "RELEASE LETTER",
        f"Guarantee Reference: {s062.get('bank_ref_no')}",
        f"Amount: INR {int(float(s062.get('amount_inr') or 20000000)):,}",
        "Beneficiary release confirmed.",
        "Date: 2027-03-24",
    ])
    can_pdf = make_plain_pdf(SHOTS / "s062_cancel.pdf", [
        "BANK CANCELLATION ADVICE",
        f"Guarantee Reference: {s062.get('bank_ref_no')}",
        f"Amount: INR {int(float(s062.get('amount_inr') or 20000000)):,}",
        "Status: Cancelled and liability extinguished.",
        "Date: 2027-03-24",
    ])
    s062_margin = int(float(s062.get("required_margin_inr") or 2000000))
    sbi_csv = SHOTS / "sbi_stmt_demo.csv"
    nonce = uuid.uuid4().hex[:6]
    sbi_csv.write_text(
        "date,bank_ref_no,narration,type,amount,currency,status\n"
        f"2027-03-24,{s062.get('bank_ref_no')},FD Margin Refund released #{nonce},MARGIN_REFUND,{s062_margin},INR,CREDIT\n"
        f"2027-03-24,{s062.get('bank_ref_no')},Guarantee cancelled commission stopped #{nonce},CANCELLED,0,INR,MATCHED\n",
        encoding="utf-8",
    )

    results = {}
    with sync_playwright() as p:
        b = p.chromium.launch(headless=True)
        pg = b.new_page(viewport={"width": 1440, "height": 900})

        # 1. Login + Overview
        pg.goto(WEB, wait_until="networkidle", timeout=60000)
        pg.get_by_role("button", name="Treasury (demo)").click()
        pg.wait_for_selector("text=Open Exposure", timeout=45000)
        pg.wait_for_timeout(1200)
        ov = pg.inner_text("body")
        results["01_overview"] = "PASS" if ("Releasable Limit" not in ov and "Needs you today" in ov and "Limit used" in ov) else "FAIL"
        pg.screenshot(path=str(SHOTS / "01_overview.png"), full_page=True)
        print(f"  [{results['01_overview']}] 01_overview")

        # 2. Action Queue (live cases, NO stale KOTAK 91.40%)
        pg.goto(f"{WEB}/alerts", wait_until="networkidle")
        pg.wait_for_timeout(900)
        aq = pg.inner_text("body")
        results["02_action_queue"] = "PASS" if ("Treasury (you)" in aq and "91.40%" not in aq and ("0062" in aq or "0070" in aq)) else "FAIL"
        pg.screenshot(path=str(SHOTS / "02_action_queue.png"), full_page=True)
        print(f"  [{results['02_action_queue']}] 02_action_queue")

        # 3. S062: Release -> upload 2 proof PDFs -> Confirm & Close -> SBI statement -> Margin refunded ticked
        pg.goto(f"{WEB}/instruments/{s062['id']}", wait_until="networkidle")
        pg.wait_for_timeout(700)
        pg.get_by_role("button", name=re.compile("Release", re.I)).first.click()
        pg.wait_for_timeout(900)
        assert api(f"/instruments/{s062['id']}")["status"] != "CLOSED", "S062 closed without proof!"
        upload_doc(s062["id"], "RELEASE_LETTER", rel_pdf)
        upload_doc(s062["id"], "CANCELLATION_ADVICE", can_pdf)
        pg.reload(wait_until="networkidle")
        pg.wait_for_timeout(800)
        pg.get_by_role("button", name=re.compile("Confirm & Close", re.I)).first.click()
        pg.wait_for_timeout(1200)
        s062_closed = api(f"/instruments/{s062['id']}")
        stmt_res = upload_csv("SBI", sbi_csv)
        pg.screenshot(path=str(SHOTS / "03_s062_closed.png"), full_page=True)
        ok62 = s062_closed["status"] == "CLOSED" and stmt_res.get("checksTicked", 0) >= 1
        results["03_s062_release_close_statement"] = "PASS" if ok62 else f"FAIL (status={s062_closed['status']}, ticks={stmt_res.get('checksTicked')})"
        print(f"  [{results['03_s062_release_close_statement']}] 03_s062_release_close_statement")

        # 4. S039: Lapse -> Vikram approve -> +7d -> YAML scripted advice arrived
        api("/admin/settings/approval_policy", "PUT", {"value": "ALWAYS"})
        pg.goto(f"{WEB}/instruments/{s039['id']}", wait_until="networkidle")
        pg.wait_for_timeout(700)
        pg.get_by_role("button", name=re.compile("lapse|release", re.I)).first.click()
        pg.wait_for_timeout(900)
        apr = pg.get_by_role("button", name=re.compile(r"Approve \(Vikram Mehta\)", re.I))
        if apr.count() > 0:
            apr.first.click()
            pg.wait_for_timeout(1000)
        api("/admin/demo/advance-clock", "POST", {"days": 7})
        pg.reload(wait_until="networkidle")
        pg.wait_for_timeout(700)
        s039_docs = api(f"/instruments/{s039['id']}").get("uploaded_documents") or []
        ok39 = any(d.get("doc_type") == "CANCELLATION_ADVICE" and d.get("state") == "MATCHED" for d in s039_docs)
        results["04_s039_lapse_scripted_advice"] = "PASS" if ok39 else "FAIL"
        pg.screenshot(path=str(SHOTS / "04_s039_advice.png"), full_page=True)
        print(f"  [{results['04_s039_lapse_scripted_advice']}] 04_s039_lapse_scripted_advice")

        # 5. S016: Waive -> Vikram side panel Approve -> APPROVED_BY
        pg.goto(f"{WEB}/instruments/{s016['id']}", wait_until="networkidle")
        pg.wait_for_timeout(700)
        pg.get_by_role("button", name=re.compile("Waive", re.I)).first.click()
        pg.wait_for_timeout(900)
        pg.get_by_role("button", name=re.compile(r"Approve \(Vikram Mehta\)", re.I)).first.click()
        pg.wait_for_timeout(1000)
        s016_after = api(f"/instruments/{s016['id']}")
        hist_types = [h.get("event_type") for h in (s016_after.get("history") or [])]
        results["05_s016_vikram_waiver"] = "PASS" if ("APPROVED_BY" in hist_types and "waived" in str(s016_after.get("milestone","")).lower()) else "FAIL"
        pg.screenshot(path=str(SHOTS / "05_s016_waived.png"), full_page=True)
        print(f"  [{results['05_s016_vikram_waiver']}] 05_s016_vikram_waiver")

        # 6. S001: PO 4500012340 -> Fill from S21 PO -> Source: S21 (MOCK)
        pg.goto(f"{WEB}/register", wait_until="networkidle")
        pg.wait_for_timeout(700)
        pg.get_by_role("button", name="Request LC / BG").click()
        pg.wait_for_timeout(400)
        pg.locator("input[placeholder*='4500012340']").fill("4500012340")
        pg.get_by_role("button", name="Fill from S21 PO").click()
        pg.wait_for_timeout(900)
        reg_txt = pg.inner_text("body")
        results["06_s001_fill_from_po"] = "PASS" if "Source: S21 (MOCK)" in reg_txt else "FAIL"
        pg.screenshot(path=str(SHOTS / "06_s001_po.png"), full_page=True)
        pg.get_by_role("button", name="Close").first.click()
        print(f"  [{results['06_s001_fill_from_po']}] 06_s001_fill_from_po")

        # 7. Bank Check: S077/S097 breaks + sign-off blocked
        pg.goto(f"{WEB}/reconcile", wait_until="networkidle")
        pg.wait_for_timeout(900)
        bc_txt = pg.inner_text("body")
        blocked = False
        try:
            api("/recon/signoffs", "POST", {"period": "2027-03"})
        except urllib.error.HTTPError as e:
            blocked = e.code in (400, 409)
        results["07_bank_check_signoff_blocked"] = "PASS" if ("SAP vs Bank Check" in bc_txt and blocked) else "FAIL"
        pg.screenshot(path=str(SHOTS / "07_bank_check.png"), full_page=True)
        print(f"  [{results['07_bank_check_signoff_blocked']}] 07_bank_check_signoff_blocked")

        # 8. Reports page loaded + live tie-out
        pg.goto(f"{WEB}/reports", wait_until="networkidle")
        pg.wait_for_timeout(800)
        rep = api("/admin/reports/live")
        results["08_reports_tieout"] = "PASS" if (rep.get("statutory_notes") is not None and "Reports" in pg.inner_text("body")) else "FAIL"
        pg.screenshot(path=str(SHOTS / "08_reports.png"), full_page=True)
        print(f"  [{results['08_reports_tieout']}] 08_reports_tieout")

        b.close()

    # Final clean Reset demo
    api("/admin/demo/reset", "POST", {})
    api("/admin/settings/approval_policy", "PUT", {"value": "ABOVE_AMOUNT"})

    failed = [k for k, v in results.items() if v != "PASS"]
    print(f"\n=== SUMMARY ({TAG.upper()}): {len(results) - len(failed)}/{len(results)} PASS ===")
    if failed:
        raise SystemExit(1)

if __name__ == "__main__":
    main()
