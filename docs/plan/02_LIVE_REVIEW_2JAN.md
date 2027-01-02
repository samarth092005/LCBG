# Live review, 2 Jan 2027 (commit 23e9b16)

Checked live as Treasury Ops. Every sidebar page, every Register tab and every case tab for KOTAK-BG-2025-0316, S062 and S027.

## The scene
- Reset works: exactly 100 cases (50 LC, 33 issued BG, 11 received BG, 6 closed).
- But each case is only a row: statuses fall back to Requested, every next step is "Monitor", all money is 0, the Documents tab is empty, check names are blank, history text is blank, Linked Deals is empty, Bank Check shows one old break, and Limits are stale.
- The roles model is half-changed: 3 persona buttons, 9 old users in Settings, and S21 sync and the clock are approver-only.

## Five root causes
1. The 100 cases carry a row, not a case (no flows, postings, statement lines, slots, checks, links).
2. Status and next step are not derived from facts; the flag is ignored.
3. Every screen computes its own answer.
4. The roles model is half-changed.
5. Nothing is tested the way a user works (no UI test before deploy).

## Issues

| ID | Plan step | Priority | Area | Issue | Seen live (2 Jan, 23e9b16) | Fix | Done when |
|---|---|---|---|---|---|---|---|
| LR-01 | 1 | P0 | Deal state | Scenario statuses collapse to Requested | Utilised, Amended, Extended, Reduced, Released, Expired, Imported-checking, Issued-awaiting all show Requested (S027 chip Requested, summary UTILISED) | Keep the YAML status; map every status in the model; never fall back | No paid/amended/released case shows Requested |
| LR-02 | 2 | P0 | Deal state | Next step is Monitor on every scenario | Case says 'Nothing overdue today' even when flagged (S062 expires in 30 days) | Next step from the playbook card | No flagged case shows Monitor |
| LR-03 | 2 | P0 | Deal state | Attention flag not used by case logic | Flag only shown in register | Flag selects the situation/playbook | S062 opens on the extend-or-release card |
| LR-04 | 1 | P0 | Mock data | Scenario cases carry no money | Margin, commission, flows, postings all 0 | Reset creates flows, postings, margin FD per scenario | Home and case money non-zero and tie out |
| LR-05 | 1 | P0 | Limits | Limits from stale stored snapshot | HDFC BG 101.7% and Rs 122 cr used, unrelated to the 100 cases; margin FD 0 | Compute utilisation from live cases | Limits = sum of open cases per bank |
| LR-06 | 1 | P0 | Documents | Documents tab empty | 'No required documents listed' while count says 31/0; no upload slot | Required-document slots per step; show pack rows | Every case lists its documents and accepts upload |
| LR-07 | 1 | P0 | Checks | Check names blank | Checks & Close shows PENDING/VERIFIED with no labels (KOTAK-BG-2025-0316 1/9) | Create named closure checks; fix label mapping | Every check has a name |
| LR-08 | 1 | P1 | History | Timeline entries blank | History shows a dot with no text | Fix event label mapping | Each entry shows what, who, when |
| LR-09 | 1 | P1 | Register | Linked Deals empty after reset | S093-S096 links not created | Create links in reset | 2 groups with exposure vs PO |
| LR-10 | 2 | P1 | Queue | Blockers only for received BGs | 11 DB-02; S082 verified still blocked; none for LC/issued BG | Blockers from engine per scenario | Blockers match scenario open items |
| LR-11 | 6 | P1 | Queue | No deal alerts for scenarios | 8 alerts, all bank level | Deal situations feed Home | Home lists case actions |
| LR-12 | 6 | P2 | Queue | Exceptions list is noise | 72, mostly BG-04 INFO | Only actionable items; INFO on the case | No INFO in the action list |
| LR-13 | 1 | P1 | Bank Check | Planted breaks missing | Only 1 old break; S077, S078, S097-S099 absent | Reset creates statement lines and breaks | All planted breaks visible on their cases |
| LR-14 | 6 | P1 | Overview | Overview numbers wrong | All CFO numbers 0; '0 dead BGs' with S069/S070; empty expiry ladder; 'Demo snapshot' label in DB mode; 43 vs 50 open LCs | Home computed from cases | Numbers tie to register |
| LR-15 | 1 | P1 | Reports | Reports show zero contingent liability | Ind AS 37 Rs 0 with 33 issued BGs open; margin 0 | Fixed by complete case data | Ind AS 37 = open issued BGs |
| LR-16 | 3 | P0 | Roles | Settings lists 9 users with old roles | CFO Rajesh Mehta, Treasury Head Priya Nair, Vikram Rao Finance etc.; contradicts single approver | One TREASURY role; approvers per DoA band | Settings shows users + approval policy |
| LR-17 | 3 | P1 | Import | Treasury user cannot sync S21 | 'Only APPROVER can run SAP S21 sync'; OData Live off; no result list | Open to treasury; show new/changed/failed | Sync result lists cases |
| LR-18 | 2 | P2 | Register | Status filter has old values | Filter lists Expiring soon, Payment due etc. | Filter by new status + flag | Filter matches statuses |
| LR-19 | 2 | P2 | Register | Internal refs shown | SC-S008 style refs for requests | Show REQ number until bank ref exists | No SC- refs in UI |
| LR-20 | 2 | P1 | Register | Received BG wording wrong | 'Decide extend or release' on received BGs; 'Verify with issuing bank' on verified | Received BG playbooks | Correct next step per received BG |
| LR-21 | 4 | P0 | Case page | Too many buttons for one step | KOTAK shows 6 actions (chase, draft, release/close, upload, confirm, extend chip) | One card, 2-3 options | One decision per card |
| LR-22 | 4 | P1 | Case page | Extend cost shown where irrelevant | On BG past claim expiry; Rs 0 (0%) on scenarios without rate | Show only in extend situations, with real rate | No extend chip outside expiry situations |
| LR-23 | 4 | P1 | Case page | Commission numbers disagree | Wasted Rs 44,128 vs paid so far Rs 0 | Both from flows | Wasted <= paid |
| LR-24 | 2 | P1 | Case page | LC text wrong | S027 'active, nothing overdue' though expired and IDPMS overdue; LC uses BG wording | LC playbooks | S027 shows BoE card |
| LR-25 | 2 | P2 | Case page | Journey does not match instrument | BG journey 'Claim ✓ / Pay out not needed'; paid LC journey not ticked | Journey per kind from proof | Journey matches status |
| LR-26 | 2 | P1 | Drawer | Drawer and row disagree | Row 'Send cancellation request', drawer 'Collect bank cancellation advice' | Both read the card | Same text everywhere |
| LR-27 | 4 | P2 | Request | Request form generic | No 'fill from S21 PO'; MT700 fields not shown by default | Type-specific form, fill from PO/tender | S001 filled from PO |
| LR-28 | 7 | P1 | Ops | Deploy not gated by UI tests | Builds and unit tests pass while Documents/Checks regress | Playwright on deployed app; deploy on green | Red test blocks deploy |
| LR-29 | 6 | P2 | Navigation | Maker lands on Action Queue | First screen is a list of bank alerts | Land on Home | Login opens Home |
| LR-30 | 3 | P1 | Demo | Advance clock approver-only | One demo user cannot advance the clock | Treasury user in demo mode | Clock button visible to demo user |
