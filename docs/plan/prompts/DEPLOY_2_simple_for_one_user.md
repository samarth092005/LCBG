# Deploy 2: Simple for one user

Read `docs/plan/00_README.md` and `docs/plan/01_FINAL_PLAN.md` first. The rules in the README apply: localhost first, Playwright, report + SHA, wait for "deploy", one app `tradedesk`, no new helper modules, ask if unclear. **The sidebar keeps all 7 pages.** Every removal below happens inside a page.

Deploy 1 (commit 2fbff82) is live and passed. Do not change the case data, `situation()`, `playbooks.yaml` or the tie-outs, except for item A.

## A. Two leftovers from Deploy 1 (seen live on 2 Jan)
1. **Overview "Overdue for closure" shows 0.** S070 (Expired, past claim expiry) and S040 (Expired, limit and margin still blocked) must be counted. The rule: an issued BG or LC is overdue for closure if status = Expired, or the flag says past claim / overdue. Value = their amount, and commission wasted = the commission flows after the claim end date. The same number goes on the Overview tile, in "Needs you today" and in the dead BG figure.
2. **Overview "Open LCs" includes export LCs** (₹119.87 cr vs LC commitments ₹117.76 cr; the difference is S045). Split them: "Open import/inland LCs" (must equal LC commitments) and "Export LCs (we are beneficiary)" as a separate small line.

## B. One role and one login (PX §2, LR-16, LR-29, LR-30)
1. There is one working role, `TREASURY`. The login page has one button, **"Treasury (demo)"**. Remove the 3 persona buttons. Old sessions (`maker@demo.local`, role MAKER) must log out on load and show the login.
2. Every screen that shows a role or owner says "Treasury" or the person's name. Nothing says MAKER, CHECKER, APPROVER or CFO. Example: S062 says "Owner: MAKER" today; it must say "Owner: Treasury".
3. After login the user lands on **Overview**, not on the Action Queue.
4. The Treasury user can run Reset demo, Advance clock (demo mode only) and the S21 sync. Remove "Only APPROVER can run SAP S21 sync".
5. The approver is **Vikram Mehta** (per DoA band), from Settings. He has no login and no sidebar. He opens an approval page by link (`/approve/:token`): summary, evidence, recommendation, then **Approve** or **Return with a note**. In the demo the same page opens in a side panel from the case.
6. The auditor gets the audit pack export from Reports. No login.

## C. Approval policy (01_FINAL_PLAN §3)
1. Settings → Approvals: **Off / Above amount (default) / Always**, plus the DoA band amount and the approver name.
2. Off, or below the band: the user confirms with a reason and the evidence. Log it as `SELF_CONFIRMED` with the user, the time and the reason.
3. Above the band, or Always: the option creates an approval request, the case shows "Waiting for Vikram Mehta", and the approval link or side panel finishes it. Log it as `APPROVED_BY` or `RETURNED_BY` with the note.
4. The cancellation advice second check (R11) follows the same policy.
5. Action Queue → Approvals lists the open requests.

## D. Case page: Now · Documents · Details · History (01_FINAL_PLAN §5, LR-21, LR-22, LR-25)
Tabs: **Now · Documents · Details · History**. Remove the tabs "Overview", "Checks & Close", "History & Details" and "Money & Exposure" as separate blocks.

**Now tab, in this order and nothing else:**
1. Header: ref, status chip, bank, kind, Live/Mock badge.
2. What is happening: the card headline + why, the ₹ at stake, whose move, the deadline. Show it once.
3. Choose one: the card options (2–3), each with what happens and what comes next. Show a cost only if it belongs to that option (for example "Extend 6 months (₹1.20 L)").
4. Documents for this step: "we check: …" before upload; Matched / Needs your check / Does not match after.
5. The journey, per kind, where a step turns green only on proof.
6. When the case is Closed: the **money freed** card (limit, margin FD, commission stopped).

**Remove from the case page** (all seen live on S062):
- The "… — Next move: Treasury Ops · valid until …" banner.
- The headline repeated under NEXT STEP, and the "Status note" line.
- The separate "Extend 6m cost" chip.
- The header "Draft chase letter" button and "⋯ More" when they repeat an option. A letter is drafted only from an option.
- The "Nothing overdue / Monitor" block (check it stays gone for all 100 cases).

**Documents tab:** all slots for the case with state and the uploaded file.
**Details tab:** terms, SAP vs Bank, Money & Exposure, checks grouped by step (with names).
**History tab:** who, what, when, in plain words.

The quick drawer in the Register shows the same card (headline + first option) and the journey.

## E. Register (LR-18, LR-19, LR-20)
1. Remove the L1–L8 / B3 chips and the old status filter. Add a filter by the new status and by flag.
2. Do not show `SC-S###` anywhere. Before the bank ref exists, show a request number `REQ-2027-####`. After, show the bank ref.
3. Received BG rows use the received BG cards (never "Decide extend or release").
4. Next step in the row = the card's first option (already true; keep it).

## F. Action Queue (keep the page and its tabs)
1. Items come from the case cards, grouped by who must act: **Treasury (you)**, **Bank**, **Vikram Mehta (approvals)**.
2. Each item opens its case. One item per case and situation; no duplicates across Alerts and Blockers.
3. Remove INFO notes from Exceptions (today 72, mostly BG-04 INFO). INFO shows on the case, in Details.
4. Blockers only where the card says something blocks the next step (today 69; S082 must not be blocked).
5. The badge count in the sidebar = the count of open items for Treasury.

## G. Overview (01_FINAL_PLAN §6)
1. Four money numbers from the cases: **Limit used**, **Margin blocked**, **Commission on dead BGs**, **Freed this month**.
2. **Needs you today**: the Treasury items from the Action Queue, top 5, each opening its case.
3. Keep exposure, limit by bank, expiry ladder and top deals.
4. In demo mode, a thin **demo bar**: the demo date, Reset demo and Advance clock.

## H. Settings
Remove the 9-user role list, the raw settings list and "agents enabled". Keep: **Users** (the Treasury user + the approver + DoA band), **Approvals** (item C), **Data sources**, **Demo tools** (Reset, Advance clock), and **Advanced** (collapsed).

## Not in scope
Expected bank lines and statement match, scripted bank replies, the import result list, PO fill for requests, CI gating. These are Deploy 3.

## Acceptance (Playwright, real login with "Treasury (demo)", localhost then live)
Run `docs/plan/templates/DEMO_SCRIPT.md` end to end with one login:
1. Login shows one button and lands on Overview. The 4 money numbers are non-zero and equal the Limits, Reports and register sums. Overdue for closure counts S040 and S070.
2. **S062:** the Now tab shows one headline and 2 options, no banner, no status note, no extend chip, no "Draft chase letter" button. Choose Release & Close → upload the release letter and the cancellation advice (both Matched) → confirm (below the band: `SELF_CONFIRMED`) → Closed → money freed card. SBI limit used goes down by ₹2.00 cr, and Freed this month goes up.
3. **S039:** let it lapse → cancellation → margin back.
4. **S016:** waive the discrepancy → above the band → "Waiting for Vikram Mehta" → approve in the side panel → History shows `APPROVED_BY Vikram Mehta`.
5. Settings → Approvals → Always: a below-band action now goes to Vikram. Set it back.
6. **S001:** the new request shows `REQ-2027-####`, no `SC-` ref anywhere in the UI.
7. Action Queue: no INFO items, no duplicates, S082 not blocked, each item opens its case.
8. For all 100 cases: no text MAKER / CHECKER / APPROVER / CFO on screen; no `SC-S` on screen; the Now tab has at most 3 options.
9. Run Reset demo at the end, so the live app is ready for the demo.

Send the report (each step PASS/FAIL with a screenshot), the commit SHA, and wait for "deploy".
