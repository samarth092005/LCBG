# PX prompt for Antigravity: one user, guided cases

Read the Claude doc "TradeDesk simplification: one user, guided cases" first. This prompt replaces the UI part of PW. The backend wiring in PW still applies.

## 0. The Register is the spine (the rule behind everything below)
The app works in parts today. The target is one connected flow: import → checks → Register row → case card → proof → engine re-check → Bank Check, Limits and Home update by themselves → repeat until Closed.
- Every action is a case action, taken through `POST /instruments/:id/actions/:option`. Nothing changes a case's status, money or documents from any other page.
- After every case action, upload, bank event, statement upload and S21 pull, re-run `deal_state` for the affected cases in the same request, and return the new card.
- Bank Check stores **expected lines** per case (margin debit, commission, payment, margin release, refund), created by the case's events. A statement upload matches statement lines to expected lines. A matched line ticks the case's money check. An unmatched line opens an open item on that case, not in a separate list.
- Limits are computed from the cases' live status and amounts (issued minus released). They are never edited by hand.
- Home numbers and Reports are queries over the same cases and expected lines.
- Test: run the doc's event table as one API test. For each event, assert the expected change in Register, card, Bank Check, Limits and Home.

## 1. Fix the demo data (do this first)
- `POST /admin/demo/reset`: in one transaction, delete every `source_mode = MOCK` instrument together with its flows, postings, documents, alerts, blockers, proposals and statement lines. Keep the event log and write a DEMO_RESET event. Then load the 100 scenarios with their flows, postings, statement lines, document packs and blockers.
- Status mapping from the YAML: Requested, In approval, Approved - create in SAP, Imported - checking, Issued - awaiting advice, Active, Amended, Extended, Reduced, Utilised, Invoked, Released, Expired, Closed, On hold. Nothing may fall back to Requested. `attention_flag` stays in its own field; do not store it in `milestone`.
- After reset, the register shows 53 LCs, 35 issued BGs and 12 received BGs. No L1 to L8 codes appear anywhere in the UI.

## 2. Roles: one working user
- Replace MAKER, APPROVER and VIEWER with one role, `TREASURY`. Remove the persona buttons from login. Keep one demo login: "Treasury (demo)".
- `config/doa.yaml` bands each get an `approver` entry (name and email), for example Vikram Mehta, CFO.
- Add Settings → Approvals with a policy of `OFF`, `ABOVE_AMOUNT` (the default) or `ALWAYS`.
  - OFF, or an amount below the band: the same user confirms the gate with a reason and evidence. Log it as `SELF_CONFIRMED`.
  - Otherwise: create an approval request and send a token link, which covers one gate, expires in 7 days and is logged. The link opens `/approve/:token`. That page shows the summary, the evidence, the recommendation and Approve / Return with a reason. It needs no workspace login.
  - Demo: the case page shows "Open as approver (demo)", which opens the same approval page in a side panel.
- The R11 second-user confirmation follows the same policy.
- Auditor: an "Audit pack" export and a read-only share link. There is no viewer role.
- Delete: assertApprover and maker-only 403 checks, the approver-cannot-create rule, and the Vikram-only login.

## 3. Playbooks and the situation card
- Add `config/playbooks.yaml` with one entry per situation, as the doc's tables list them. Each entry has `id`, `applies_to` (kind + conditions on facts), `headline_template`, `why_template` (must include the ₹ at stake and the deadline), `options`, `documents_for_step` (each with `checks_shown`) and `next_status` per option. Each option has `label`, `action` (DRAFT, GATE, BANK_EVENT, UPLOAD or CONFIRM), `what_happens`, `then`, and `needs_approval` (yes or no, from the DoA band).
- Add engine `situation(deal_state) -> card`. It returns the matching playbook filled with the case's facts. If no playbook matches, return an explicit `NO_PLAYBOOK` card and log it. Never fall back silently to "Monitor".
- `GET /instruments/:id/card` returns the card. The register's "Next step" column shows the card's first option label.

## 4. Case page
- Tabs: **Now · Documents · Details · History**.
- Now: header → What is happening → Choose one (buttons from options) → Documents for this step (drop zone, "We check: …" lines, then Matched / Needs your check / Does not match with the rule) → Journey (steps per kind, with the current decision shown as a step; a step is green only on proof).
- Documents: a library grouped by step, with a count like "3 of 5 needed so far".
- Details: terms, money, SAP vs bank, limits.
- Remove the Checks & Close tab; each check moves into the step it belongs to.
- Remove the generic banner text "Next move: Treasury Ops · valid until …".

## 5. Home
- Home replaces Overview and the Action Queue. It shows four numbers (limit tied up, margin blocked, commission on dead BGs, freed this month) and "Needs you today": the first option of every card that has a deadline, sorted by days left.
- Alerts, blockers and exceptions collapse into one open item per case per situation.
- Left menu: Home, Register, Bank & Recon, Reports, Settings.

## 6. Tests
- Unit: each of the 100 scenarios returns a card with at least one option, and no card is `NO_PLAYBOOK`.
- API: S039 (LC lapse), S062 (BG release) and S016 (waiver through the approval link) reach their next statuses through the card's actions.
- Playwright: the doc's 15-minute demo as one test, run against the deployed app with one login.

Report each item with the commit and the test that proves it. Commit, let CI pass, then deploy.
