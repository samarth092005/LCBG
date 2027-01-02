# TradeDesk final plan

## 1. What the product is
A treasury user opens TradeDesk and knows at once three things: how much bank limit, margin and commission is tied up in LCs and BGs; what needs them today; and what was freed. The rest is done by rules and agents in the background: pull, match, check documents, chase, draft, reconcile. A person approves only at the gates.

## 2. Principles
1. **The Register is the spine.** Every case is a Register row, and every action is taken on a case. Every other page is a view over the same cases, and nothing is entered twice.
2. **One computed state and card per case.** Row, drawer, case page, Overview, Action Queue, Limits and Reports all read it; no page computes its own answer.
3. **Rules decide, AI reads and drafts, people approve.** AI never changes a status, sends anything or writes to SAP.
4. **Flag, never guess.** Missing or low-confidence data is shown with the reason; nothing ticks without proof.
5. **Every value has a source** (S21, EXCEL, DOCUMENT, BANK, PERSON, MOCK), and every case is badged Live or Mock.
6. **SAP is read-only** until a TESTRUN write path is approved (R15).

## 3. Roles
| Who | How | Login |
|---|---|---|
| Treasury user | Does everything: requests, uploads, bank events, checks, close | Yes, the only role (`TREASURY`) |
| Approver (Vikram Mehta, per DoA band) | Approval request by link: summary, evidence, recommendation, then Approve or Return | Approval page only |
| Auditor | Audit pack export or a read-only share link | No |

Approval policy is set in Settings:
- **Off**: the user self-confirms with a reason and evidence, logged as `SELF_CONFIRMED`.
- **Above amount** (the default): the user self-confirms below the DoA band; above it, the request goes to the approver by link.
- **Always**: every gate goes to the approver.

The second-user confirmation of a cancellation advice (R11) follows the same policy. In the demo, the approval page opens in a side panel.

## 4. The flow
Import (S21 pull, Excel) → import checks → Register row (status, flag, next step) → case card (options) → proof (document or bank event) → engine re-check → Bank Check, Limits and Overview update by themselves. This repeats until the case is Closed.

| Event | Register | Case card | Bank Check | Limits | Overview |
|---|---|---|---|---|---|
| New deal imported | Row, "Imported - checking" | Import checks; a failure becomes a "Fix this" card | Expected margin and commission lines | Utilisation goes up | Limit tied up goes up |
| Check fails | "Fix: …" | One action | — | — | Needs you today |
| All checks pass | Active | Timers start | — | — | — |
| Date near (expiry, shipment, usance, claim) | Flag and next step | Playbook card | — | — | Needs you today |
| Option chosen | Next step moves | Draft, approval or upload | Expected line if money will move | — | — |
| Document matched | Journey step green | Next situation | — | — | — |
| Bank event (payment, cancellation, margin release) | Status moves | Next situation | Waits for the matching statement line | Released | Freed (once proven) |
| Statement uploaded | — | Money checks tick; a break opens on the case | Lines matched | Margin confirmed | Breaks count |
| Case closed | Closed | Money freed card | All matched, or the break named | Limit released | Freed this month |

## 5. Case page
Tabs: **Now · Documents · Details · History**.

The Now tab has five parts:
1. Header.
2. What is happening: ₹ at stake, whose move, the deadline.
3. Choose one: 2–3 options, each saying what happens and what comes next.
4. Documents for this step, with "we check: …" before upload and Matched / Needs your check / Does not match after.
5. The journey, where a step turns green only on proof.

Checks live inside their step. Terms, SAP vs bank and money details move to the Details tab. Situations come from `config/playbooks.yaml`; the list is in `prompts/DEPLOY_1_cases_are_real.md` §C.

## 6. Page by page (the sidebar keeps all 7 pages)
| Page | Keep | Remove | Add |
|---|---|---|---|
| Overview | Exposure, limit by bank, expiry ladder, top deals | "Demo snapshot" label, numbers not from cases | 4 money numbers, Needs you today, demo bar (demo mode) |
| LC & BG Register | 5 tabs, search, Request, Import, Export | L1–L8 / B3 chips, old status filter, SC-S### refs | New status + flag filter, REQ number, next step from the card |
| Quick drawer | Summary, journey, money | Its own next-step text | The same card as the case |
| Case page | Journey, money, documents, history | Checks & Close tab; the "Nothing overdue / Monitor" block; the "Next move" banner; the status note; the extend chip; header "Draft chase letter"; the extra "Draft extension letter" | Now · Documents · Details · History; money freed card |
| Action Queue | The page and its tabs | INFO notes in Exceptions; duplicates across Alerts and Blockers | Items from cards, grouped by who must act; approvals by link |
| Bank Check | Differences, By bank, Statements, Sign-off | Breaks not tied to a case | Expected lines per case, statement match, break on the case |
| Limits | Bank cards, What-If | Stored snapshot numbers | Computed from open cases; margin from flows |
| Reports | All reports, audit pack | — | Ind AS and margin from cases |
| Settings | Data sources | The 9-user role list, the raw settings list, "agents enabled" | Users + approval policy + DoA (Vikram Mehta); demo tools (Reset, Advance clock); Advanced |
| Login | Demo login | 3 persona buttons | One "Treasury (demo)" |
| Request / Import | Both | Approver-only import | Request filled from S21 PO or tender; import result list |

## 7. Three deploys
| Deploy | Theme | Done when |
|---|---|---|
| 1 | **Cases are real**: all 100 built like S062; status from YAML; card for all situations; one source for every page; Limits and Overview from cases | 10 cases (one per group) pass in Playwright; Overview, Limits and Reports tie to the register |
| 2 | **Simple for one user**: one role and login; approval policy and link; all the removals in §6; case page tabs and card; Overview numbers and demo bar | The 15-minute demo script runs in Playwright with one login |
| 3 | **Connected and safe**: expected bank lines and statement match; clock with scripted replies; import result list and PO fill; CI deploys only on green; `demo-ready` tag | The event table in §4 passes as an API test; the demo passes on the live URL |

## 8. After the three deploys (production)
XSUAA login; S21 deal field mapping; the first 5 live LCs calibrated with treasury (templates/CALIBRATION_LOG.md); rule sign-off (templates/RULE_SIGNOFF_SHEET.md); UAT (templates/UAT_CHECKLIST.md); then BG live and the TESTRUN write path.
