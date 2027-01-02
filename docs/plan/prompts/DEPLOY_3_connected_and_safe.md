# Deploy 3: Connected and safe (the last deploy)

Read `docs/plan/00_README.md` and `docs/plan/01_FINAL_PLAN.md` first. The README rules apply: localhost first, Playwright, report + SHA, wait for "deploy", one app `tradedesk`, no new helper modules, ask if unclear. **The sidebar keeps all 7 pages.**

Deploy 2 (30eef6a) is live and passed. This is the **last** deploy, so the live app after it is the demo app. Do not change what already passed (case data, cards, tie-outs, proof-gated close, approvals, one login) except where an item below says so.

## A. Leftovers seen live on 2 Jan after Deploy 2
1. **The Action Queue is still the old alert list.** Treasury (you) shows 8 bank-level alerts (statement missing, 3 × sanction renewal for KOTAK, a recon break, "Limit near full: KOTAK BG at 91.40%") and none of the case situations. "Bank" is the old 69 blockers with a new name.
   - Build the queue from the case cards (`situation()`): one item per case whose card needs an action, with the card headline and first option. It goes to **Treasury (you)** if our move, **Bank** if we are waiting for the bank (for example "Awaiting bank cancellation advice"), and **Vikram Mehta** if an approval is open.
   - Bank-level items (statement missing, sanction renewal, limit near full) stay, but as one item each, computed from live data. "Limit near full" must use the computed Limits: KOTAK BG is 32.6% there, not 91.40%. Three sanction renewals for one bank become one item.
   - Blockers: keep only those the card says block the next step. Report the count before and after (69 today).
2. **Overview still shows old tiles.** "Releasable Limit ₹0.00 L", "Stuck Margin FD ₹0.00 L" and "Est. Commission Saved ₹0.00 L/yr" contradict "Margin blocked ₹22.54 cr". Remove these 3 tiles, or compute them from the cases. Also:
   - **Needs you today** must list case items first (S070, S062, S039 …), each opening its case, not only bank alerts labelled "Case —".
   - The **Expiry ladder** is empty, though S062 expires in 30 days and S039 in 15. Fill it from the open cases.
   - **Open Breaks** says "oldest 0d", while the queue says "Reconciliation break open 82d". Use one age, computed from the break date.
   - **Top 5 money blocked deals** shows only 2. Show 5.
3. **The live build must equal the commit.** The last push used an untracked `apps/web/.env.production` and an uncommitted `COMMIT_SHA` in `manifest.single.yml`. Commit the correct `.env.production` (`VITE_API_URL=/api/v1`). Set `COMMIT_SHA` at build time from `git rev-parse --short HEAD`. Push only from a clean working tree (`git status` empty), and fail the deploy script if it isn't clean.

## B. Bank Check connected to the cases (01_FINAL_PLAN §4, §6)
1. **Expected bank lines per case**: every margin FD, commission + GST, payment and margin release flow creates an expected statement line on its case (date, amount, narration key = bank ref).
2. **Statement upload** (CSV/MT940 sample per bank, in `config/` or fixtures) matches lines to expected lines by bank ref + amount + date window. The result per line is Matched / Unmatched / Break.
3. A match ticks the money checks on its case: **"Margin refunded"** and **"Commission stopped"**. These stay pending after a close until the statement proves them (Deploy 2 left them pending, which is correct).
4. A break opens **on its case**, with the case ref, and shows in Bank Check and on the case. The planted breaks S077, S078, S097–S099 must show their case. Remove breaks that are not tied to a case, or tie them.
5. Bank Check → Sign-off: month-end sign-off stays blocked while breaks are open, unless each one is accepted with a reason (logged).

## C. The demo clock with scripted bank replies
1. **Advance clock** (+7d in the demo bar) runs the engine for the new date: timers, flags and cards move (S039 lapses and gets "Expired, unused"; BGs cross the claim end).
2. **Scripted bank replies** from the YAML: after a cancellation request, the bank's cancellation advice arrives on a scripted day as a document in the case (state Matched if the ref matches). After a payment, the statement line arrives. The case moves only through the normal proof path, with no shortcut.
3. The S079 story works: the bank stays silent for 12 days, a chase item appears in the Action Queue (Bank group), and the chase letter is drafted from the card.

## D. Import and request (LR-17, LR-27)
1. **Import result list**: after an S21 sync or an Excel import, show the rows as New / Changed / Failed (with the reason), each opening its case. A failure becomes a "Fix this" card.
2. **Request from PO**: the new LC request form (S001) has "Fill from S21 PO". It fills the party, amount, currency, Incoterms, shipment dates and the PO number. The import checks run and show green/red per field.

## E. Tests and deploy safety (LR-28)
1. **Event-table API test**: one test per row of the table in 01_FINAL_PLAN §4 (new deal imported → … → case closed). Each test asserts Register, case card, Bank Check, Limits and Overview after the event.
2. **The full demo script** (`templates/DEMO_SCRIPT.md`) as one Playwright run with real UI clicks, **uploads included through the Upload button** (not the API):
   - S062: release → upload the 2 docs → close → money freed; then upload the SBI statement → "Margin refunded" ticks.
   - S039: lapse → +7d → the scripted cancellation advice arrives → close.
   - S016: waiver via Vikram.
   - S001: fill from PO.
   - S077/S097 in Bank Check; Reports tie-out and the audit pack.
3. **The deploy script** runs the event-table tests and the demo Playwright on localhost, and pushes only if both are green and the tree is clean. After the push it checks `/health`, runs Reset demo, runs the demo Playwright on the live URL, and rolls back automatically on red.
4. When live is green, tag the commit **`demo-ready`** and push the tag. Finish with Reset demo, so live is clean.

## Not in scope (production, after the demo)
XSUAA login, S21 field mapping with treasury, calibration, rule sign-off, UAT, the TESTRUN write path (01_FINAL_PLAN §8).

## Acceptance
1. **Action Queue**: every item opens a case or a bank, with no duplicates. Treasury (you) includes S070, S062, S039. No "Limit near full" at a % that differs from Limits. Report the blocker count before and after.
2. **Overview**: no ₹0 tile that contradicts another tile; the expiry ladder is filled; Needs you today leads with case items; one break age; top 5 deals.
3. **Bank Check**: every break shows its case. Uploading the sample statements matches the expected lines. The S062 "Margin refunded" check ticks from the statement.
4. **Clock**: +7d moves S039 and delivers the scripted advice. S079 gets a chase item.
5. **Import**: the result list shows New / Changed / Failed. S001 fills from the PO.
6. **Event-table API tests**: all green.
7. **Demo script on the live URL**: green, with screenshots at each step.
8. `/health` commitSha = the pushed commit, the tree was clean, and the `demo-ready` tag exists.

Send the report (each item PASS/FAIL + screenshot), the SHA, and wait for "deploy".
