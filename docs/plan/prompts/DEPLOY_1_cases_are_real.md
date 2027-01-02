# DEPLOY 1 of 3: "Cases are real"

**Goal:** every one of the 100 scenarios behaves the way S062 does now. It opens on the right card, its documents are listed, its money is real, and every screen that shows it agrees with the others.

Pattern to copy: S062 (`SBI-BG-27-0062`, commit 8e72ae3). It has the card, a margin FD, 5 document slots, named checks and readable history.

Read `docs/plan/00_README.md` first. Its rules apply to this deploy.

---

## A. Reset builds every scenario completely
`POST /admin/demo/reset` builds each row of `config/demo_scenarios.yaml` as S062 is built, in one transaction, and keeps event_log. Replace the S062-only `hydrate-s062` with this generic reset.

| Data | Rule |
|---|---|
| Margin FD flow | Every issued instrument (issued BG, import LC, inland LC, SBLC). Use the margin % from the sanction table per bank and type; if none, the Settings default (BG 10%, LC 15%). FD number `FD-<BANK>-<YYYY>-<NNNN>`. |
| Commission + GST flows | Quarterly, from the issue date to the demo date, at the bank's commission rate; GST is 18%. For released or cancelled instruments, stop at the cancellation date. S077 deliberately has one charge after cancellation. |
| Payment flows | Utilised / paid LCs (S024–S030, S091): the debit on the payment date. Partial drawings for S019 (1 of 2) and S035 (revolving). |
| Margin release flow | Closed and Released scenarios, on the close date. S078 deliberately has none (margin not refunded). |
| FI postings | Mirror every flow. S098 has no noted item. S097 has a noted item with no TRM deal. |
| Bank statement lines | One line per flow, per bank. S099 has its commission 0.2% above tariff. |
| Required-document slots | Per instrument kind, grouped by step (see D). Attach the `docs_correct` / `docs_wrong` pack rows to their slots. For completed steps, mark the slot MATCHED with the pack document. |
| Closure checks | Named checks per kind (see D). Tick the checks that the scenario's stage has already passed. |
| History events | The scenario's past events (issued, approved, amended, documents received, paid and so on), each on its own date, with the actor `Vikram Mehta (Approver)`, `Treasury Ops` or `System`. Never use the reset time, and never cfo@demo.local. |
| Links | S093, S094 and S095 on PO 4500012340. S096 on SO 1002000. |
| Blockers | One per scenario open item, created by the engine from the card (see C). S082 is verified, so it gets no DB-02 blocker. |
| Bank / limit data | Facility limits per bank stay as configured. Utilisation is not stored; it is computed (see B). |

## B. One source for every screen
- Register row, quick drawer, case page, Overview, Action Queue, Limits and Reports all read from the instrument + flows + card. No page computes its own next step or money.
- **Limits:** utilisation per bank and type is the sum of the open instruments' INR amounts (issued and not closed, released or expired). Margin FD held is the sum of margin flows not yet released. This applies to every bank, not only S062.
- **Overview:** open exposure, limit tied up, margin blocked, commission on BGs past claim expiry, freed this month (from money_released), top blocked deals, expiry ladder. All of these come from the cases. Show the "Demo date" label only in demo mode, and remove "Demo snapshot".
- **Reports:** Ind AS 37 is computed from the open issued BGs, and restricted margin from the margin flows.
- **Action Queue:** one item per case per situation, taken from the card. Alerts and blockers must not repeat the same item, and the Exceptions tab drops INFO-only notes. Do not change the page's tabs yet.

## C. Status and card
- Store the YAML `status` as it is. Supported statuses: Requested, In approval, Approved - create in SAP, Imported - checking, Issued - awaiting advice, Active, Amended, Extended, Reduced, Utilised, Invoked, Released, Expired, Closed, On hold. **Never fall back to Requested.**
- `attention_flag` is stored in its own field, not in `milestone`.
- Add `config/playbooks.yaml` and the engine function `situation(deal) -> card`, which picks the situation from status + flag + facts. If nothing matches, return `NO_PLAYBOOK` and log it.
- Add `GET /instruments/:id/card` for every case. The card has:
  - `headline`
  - `why` (₹ at stake + deadline)
  - `options[]`, each with `label`, `action`, `what_happens`, `then`, `needs_approval`
  - `documents_for_step[]`, each with `checks_shown`
  - `next_status`

**Situations to cover (at least):**

| Kind | Situation | Options | Documents for the step |
|---|---|---|---|
| Import LC | New request | Fill from PO + pro forma → Submit | PO, pro forma |
| Import LC | Approved, not in SAP | "I have created it in TRM" (shows the TRM steps) | — |
| Import LC | Issued, MT700 missing / differs | Upload MT700 · Fix TRM · Ask bank for MT707 | MT700 |
| Import LC | Expiring, nothing shipped | Supplier will ship: extend · Will not ship: let it lapse | Supplier reply (optional), then MT707 or cancellation advice |
| Import LC | Shipment date near / passed | Chase supplier · Extend shipment date | — |
| Import LC | Documents arrived | Upload the set (46A list shown) | Invoice, B/L, packing list, CoO, insurance |
| Import LC | Discrepancy | Waive · Reject (banking days left shown) | MT734 / bank notice |
| Import LC | Accepted, payment due | Confirm funds · Record payment | Acceptance advice, payment advice |
| Import LC | Paid, BoE pending | Upload BoE (IDPMS days shown) | Bill of Entry |
| Import LC | Ready to close | Close (limit + margin freed shown) | Margin release advice |
| Issued BG | New request | Fill from tender → Submit | Tender / contract, format |
| Issued BG | Expiring 30/15/7 days | Contract finished: release · Still needed: extend (cost) | Completion certificate / owner reply |
| Issued BG | Past validity, in claim period | Ask beneficiary for release letter / original | — |
| Issued BG | Release in progress | Upload release letter → ask bank to cancel | Release letter, cancellation advice |
| Issued BG | Past claim expiry, still open | Send cancellation request to bank | Cancellation advice |
| Issued BG | Original lost | Close without original (gate) | Indemnity bond, bank letter |
| Issued BG | Demand / extend-or-pay | Extend · Pay (both costed) | Demand letter |
| Received BG | Received | Compare with PO, send verification request | BG scan |
| Received BG | Verification reply | Verified: release advance · Failed: reject | Bank confirmation |
| Received BG | Expiring while PO open | Ask supplier to extend · Invoke | — |
| Received BG | Contract done | Return original | Return acknowledgement |
| Any | Data problem (name, duplicate, no approval, missing date) | Fix this (blocks the rest) | — |
| Export / inland LC | Use the same stages as Import LC, with export wording (present documents, realisation, EDPMS) | | |

Each situation uses words that fit the instrument. An LC never says "extend or release the guarantee", and a received BG never says "decide extend or release".

## D. Document slots and checks per kind
- **Issued BG:** BG copy, completion certificate, release letter, cancellation advice, FD release advice. Checks: release letter matched, cancellation advice matched, cancellation confirmed, claim expiry passed or cancelled earlier, margin FD credited.
- **Import LC:** MT700, invoice, B/L, packing list, CoO, insurance, acceptance advice, payment advice, Bill of Entry, margin release advice. Checks: documents matched, discrepancy decided, payment made, BoE recorded, unused balance cancelled, margin credited, charges settled.
- **Received BG:** BG scan, bank confirmation, PO, return acknowledgement. Checks: BG matches PO, bank verified, advance released after verification, original returned.

## E. S062 leftovers
- Remove the old block under the card: "Nothing overdue today", "Next step: Monitor validity" and "Draft extension letter".
- "Commission paid" reads the flows. Today it shows ₹0 although 4 commission flows exist.
- History uses the events' own dates and actors.
- Journey: no "Pay out: not needed" step on an issued BG in force. Show the current decision as the active step.

## Not in this deploy
Roles, renaming or removing tabs, the approval link, and connected bank lines all come in Deploy 2 and 3. **Do not touch the sidebar.**

---

## Acceptance (localhost first, then live)
Playwright opens these 10 cases and checks the status chip, the card headline and options, the documents list, the money and the history:

| Case | Expect |
|---|---|
| S001 | Requested; card "New request", fill from PO |
| S016 | Utilised; discrepancy: invoice over tolerance, waive / reject |
| S027 | Utilised; card "Paid, BoE pending"; payment flow shown |
| S039 | Active; "Expiring, nothing shipped": extend / let it lapse |
| S045 | Utilised; export EDPMS overdue wording |
| S062 | Active; extend / release; margin ₹20 L; commission paid > 0 |
| S070 | Expired; cancellation request; commission wasted ≤ paid |
| S081 | Imported - checking; received BG verification card |
| S093 | Active; linked with S094 and S095 under PO 4500012340 |
| S097 | Active; reconciliation break visible on the case |

Also check:
- No case shows Requested unless its YAML says so.
- No flagged case shows "Monitor".
- For all 100 cases, the register row, the drawer and the case page show the same next step.
- Overview, Limits and Reports are non-zero and equal the sums over the register.
- Bank Check shows the planted breaks.

Send: the Playwright report, screenshots of those 10 cases plus Overview, Limits and Reports, and the commit SHA. **Then wait for "deploy".**
