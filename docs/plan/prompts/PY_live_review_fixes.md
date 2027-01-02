# PY prompt for Antigravity: live review fixes (2 Jan, commit 23e9b16)

Read these first:
- The Claude doc "TradeDesk live review: flow, every tab and the plan".
- The "Live review 2 Jan" sheet of the issue tracker (LR-01 to LR-30).
- PX_one_user_guided_cases.md.

Do the steps in order. Add no new helper modules; fill and wire what already exists.

**Rule for "done":** an item is done only when it can be seen on the deployed app and a Playwright or API test proves it.

## Step 1: Complete the 100 cases (LR-04 to LR-09, LR-13, LR-15)
`/admin/demo/reset` must create, for each scenario:
- Flows:
  - Margin FD for every issued instrument, using the margin % from the sanction table per bank and type (the defaults are BG 10% and LC 15% from Settings).
  - Commission and GST from issue date to the demo date.
  - Payments for Utilised and paid scenarios.
  - Margin release for Closed and Released scenarios.
- FI postings that mirror those flows. Leave S098 without its noted item.
- Bank statement lines that match the flows. Plant the breaks: S077 (commission after cancellation), S078 (margin not refunded), S099 (charge above tariff), and S097 (a noted item with no TRM deal).
- Required-document slots for each step of the instrument's journey. Link the pack rows that already exist (2,663 of them) to their slots, so the Documents tab lists them.
- Closure checks with names (LC_1 to LC_7, BG_1 to BG_9), and fix the label mapping so no name is blank.
- History events with text: at least the issue and approval events, plus every scenario event already done.
- Links: S093, S094 and S095 on PO 4500012340; S096 on SO 1002000.
- Blockers from the engine for each scenario's open item, not only DB-02.

Acceptance: Home, Limits and Reports show non-zero money that ties to the register. Ind AS 37 equals the open issued BGs. Every case lists its documents. Linked Deals shows 2 groups. Bank Check shows the 3 planted breaks on their cases.

## Step 2: Status and next step from the engine (LR-01 to LR-03, LR-10 to LR-12, LR-14, LR-18 to LR-20, LR-24 to LR-26)
- Store the YAML status as it is. Support every status in the model, and never fall back to Requested.
- `attention_flag` selects the playbook situation (PX §3).
- Register row, drawer, case page and Home all read `GET /instruments/:id/card`. Nothing computes the next step on its own.
- The register's status filter uses the new statuses, with a separate flag filter.
- Show the REQ number instead of SC-S###.
- Received BG and LC use their own playbooks (received-BG wording; LC expiring with nothing shipped; paid with BoE pending).

Acceptance: no paid, amended or released case shows Requested. No flagged case says "Monitor" or "Nothing overdue". For all 100 cases, the row, the drawer and the case show the same next step.

## Step 3: One user (LR-16, LR-17, LR-29, LR-30 + PX §2)
- One TREASURY role. Settings shows the users, the approval policy and the DoA bands with a named approver. Remove the old 9-user role list.
- A treasury user can sync S21, reset the demo and advance the clock (the clock only in demo mode).
- Login opens Home.

## Step 4: Guided case (LR-21 to LR-23, LR-27 + PX §3-4)
- Tabs: Now · Documents · Details · History. One card per situation, with 2-3 options; remove the extra buttons.
- Show the extend cost only in extend situations, using the real rate. Commission wasted must never be more than commission paid.
- The request form depends on the type and can be filled from an S21 PO or a tender.

## Step 5: Connected flow (PX §0)
- Each case event creates expected bank lines. A statement upload matches lines to them.
- Limits are computed from the open cases.
- A break opens an open item on its case.

## Step 6: Home (replaces Overview and the Action Queue)

## Step 7: Tests that gate the deploy (LR-28)
- Playwright runs the 15-minute demo script against the deployed app, with one login.
- Also test one case per group for the card, the documents and the next status.
- CI deploys only when these pass. `/health` commit must equal the git HEAD that was tested.

Report back per LR ID: done or not, the commit, and the test that proves it.
