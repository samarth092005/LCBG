# Target flow (agreed)

Full version: Claude doc "TradeDesk target design: agentic LC and BG flow".

## Principles
1. One record per instrument (versioned terms + dated events + SAP links); one computed deal state read by every screen.
2. Rules decide, AI reads and proposes, people approve at five gates: creation, increase/extension, discrepancy waiver, invocation response, closure without original.
3. Flag, never guess. 4. Every value shows its source; every case shows Live or Mock. 5. Read-only SAP until TESTRUN (R15). 6. Every open item names who must act. 7. One append-only event log; reports are queries over it.

## Data
Per dataset switch MOCK / EXCEL / S21: LC deals, BG deals, flows, postings, limits, PO, SO, BP, FX, documents, bank statements. Today: LC deals = S21 as soon as treasury enters them, BG deals = MOCK.
Pipeline for every source: extract -> stage -> normalise -> match and version -> validate -> deal state -> alerts and blockers. Hourly delta, nightly full, instant re-check on any event.

## Case birth
- Path A (request first): request -> pre-checks R01 R02 R03/R04 R05 R13 -> Gate 1 -> Approved - create in SAP -> treasury creates TRM deal with request ID -> pull matches it.
- Path B (SAP first): new TRM deal -> Imported - checking -> same import checks; approval record = Gate 1 or TRM maker/checker.
- Matching: request ID, deal no, bank ref auto; PO+bank+amount only proposed.
- Import checks: mandatory fields, claim expiry (BG), R03 (LC), R02 name, PO/SO link, R01 limit, R05 sanction, R13 approval + DoA, duplicate, bank advice matches TRM -> Active.

## Status model
Requested -> In approval -> Approved - create in SAP -> (Imported - checking) -> Issued - awaiting advice -> Active -> Amended / Extended / Reduced -> Utilised (LC) / Invoked (BG) / Released / Expired -> Closed; On hold at any time. Warnings are attention flags, never statuses.

## Journeys
UC4 import LC issuance, UC5 documents to payment to closure, UC6 amendments, UC1 BG expiry and release, UC2 BG issuance, UC3 received BG verification, UC7 month-end tie-out. Step tables are in the target design doc §5.

## Agents
Orchestrator (per-UC state machine on events + clock), Domain (classify, extract, draft), Guardrail (R01-R15, no LLM), SAP (read now, TESTRUN later), Reporting (exceptions, packs, CFO digest).

## People
Three roles: Treasury Ops (maker), CFO / Approver, Auditor (viewer). Contract owner and purchase are named on the deal and answer by link; their answer is evidence. DoA by amount from config; at least two approvers.
