# All issues (103), by phase

Priority: P0 = blocks the demo or a control; P1 = wrong result or missing check; P2 = incomplete or cleanup.

## P0: Foundation and one truth for deployments (12 issues, score 5.0 -> 5.5)

| ID | Area | Priority | Issue | Problem today | Fix | Done when | Source |
|---|---|---|---|---|---|---|---|
| FND-01 | Foundation | P0 | Data resets on every deploy | CF runs FORCE_DEMO_SNAPSHOT=true; Postgres connected but unused; maker work lost 3+ times in testing | Postgres is the only store; snapshot only seeds an empty DB; flag removed from manifest | Redeploy keeps every case, upload and approval | Live test 30-31 Dec |
| FND-02 | Foundation | P0 | Code on CF differs from git | Fixes pushed to CF before commit; 15 modified files uncommitted on 31 Dec; 4 deleted files | Deploy only from a tagged commit via CI; git status must be clean | CF app shows commit SHA in /health = HEAD of branch | Chat 03 |
| FND-03 | Foundation | P0 | Deploy wipes secrets | cf push -f manifest.yml clears GEMINI_API_KEY and resets AI_ALLOW_REAL_DATA | Secrets in a user-provided service or CF credhub; manifest holds no secret env | Two pushes in a row keep OCR working | Chat 03, live test |
| FND-04 | Foundation | P0 | deal-state returns 500 on CF | API spawns python; Node container has no python (spawn python ENOENT) | API calls the engine over ENGINE_URL only; remove runPythonJson paths | No 5xx in CF logs during a full demo run | Chat 03 |
| FND-05 | Foundation | P1 | Event log is not append-only | logEvent rows can be updated/deleted; reviewer identity weak | DB trigger blocks UPDATE/DELETE; every row has actor, role, timestamp, input hash | Audit test proves rows cannot change | Review 11 §1.6 |
| FND-06 | Foundation | P0 | Two different 'today's | Case page counts from real date, register/uploads from 24 Mar 2027 | One clock service; header shows 'Demo date' in MOCK mode, real date in S21 mode | All screens compute days from the same date (test) | Live test TD-05 |
| FND-07 | Foundation | P0 | No source on values | source_mode empty on all deals; every mock deal counts as real | Every field carries source (S21, EXCEL, DOCUMENT, BANK, PERSON, MOCK); case shows Live/Mock badge | Badge on every case; AI guard reads it | Review G2 |
| FND-08 | Foundation | P1 | No data-mode switch per dataset | Only app-wide SOURCE_MODE | Settings: MOCK / EXCEL / S21 per dataset (LC deals, BG deals, PO, SO, BP, statements) | LC=S21 and BG=MOCK can run together | Target design §2 |
| FND-09 | Foundation | P2 | God controller | instruments.controller.ts 1,756 lines mixes intake, events, closure, UC3 | Split into intake, lifecycle, closure, verification, documents services | No controller above 500 lines | Repo |
| FND-10 | Foundation | P0 | Errors are silent in the UI | 409/500 responses show nothing (payment event, guardrail block) | Global error toast with rule ID and reason; API returns {code, rule, reason} | Every refused action shows why | Live test TD-01/TD-02 |
| OPS-02 | Tests / ops | P0 | CI does not gate deploy | CI exists; deploys by hand | CI: engine + API + web + E2E, deploy on green | Red CI blocks deploy | Review A1 |
| OPS-03 | Tests / ops | P1 | Latest commit not retested | 7851b35 fixes unverified live | Retest after P0 | Retest log | Assessment |

## P1: Curated mock data and one deal state (16 issues, score 5.5 -> 6.5)

| ID | Area | Priority | Issue | Problem today | Fix | Done when | Source |
|---|---|---|---|---|---|---|---|
| DAT-01 | Mock data | P0 | 216 random deals | Random amounts and dates; scenario tags are rule codes (SC-B1, BG-44); nothing proves a branch | Generator reads config/demo_scenarios.yaml (100 curated scenarios) | Exactly 100 deals; each scenario ID = one deal | Chat today |
| DAT-02 | Mock data | P0 | Warnings stored as statuses | Expiring soon, Payment due, Overdue used as status | Status from the model; warnings become attention flags | Register shows status + flag columns | Target design §4 |
| DAT-03 | Mock data | P0 | Mock PDFs unreadable | reportlab ASCII85 streams; extractor returns 'reference not found' | Text-layer PDFs (useA85=0) + scanned copies; wrong documents per scenario | Each correct doc MATCHED, each wrong doc flagged with its rule | Live test |
| DAT-04 | Mock data | P1 | No simulated outside world | Bank and seller never reply; SLAs and chases cannot be shown | Simulator clock + scripted replies in config/sim_scripts | Advancing the demo clock delivers a bank advice and clears a blocker | Chat 10 |
| DAT-05 | Mock data | P1 | No reset before a demo | Test data pollutes the demo (DEMO/TEST docs left in cases) | Admin-only POST /admin/demo/reset reloads the 100 scenarios | Reset returns the register to the same 100 cases | Chat 03 cleanup list |
| DAT-06 | Mock data | P2 | Mock links to fake POs | PO numbers invented though S21 has 2,479 real POs | Link import-LC and received-BG scenarios to real S21 POs/BPs where available | Scenario 1 opens a real S21 PO | Chat 04 |
| DAT-07 | Mock data | P1 | Old tests tied to 216 deals | Tests assert ICICI 92.5%, >=8 overdue | Keep legacy generator behind DEMO_DATA=legacy for those tests; new tests on scenarios | CI green on both | Repo |
| STA-01 | Deal state | P0 | Status model is not the brief's | Statuses go backwards (Payment due -> Requested after payment) | Brief §10 model; status only moves forward on evidence | Transition test for every status | Live test |
| STA-02 | Deal state | P0 | Two sources of truth for blockers | blockers.util.ts (API) and engine blockers.py both create blockers | Engine computes blockers from rules.yaml; API only stores/serves | blockers.util.ts has no rule logic | Review F1 |
| STA-03 | Deal state | P0 | Screens disagree | Register 'No action' while 58 alerts; drawer vs page milestones | One deal_state JSON per deal read by every screen | Test compares register, case, queue, overview for all 100 | Chat 10 S1-S10 |
| STA-04 | Deal state | P1 | Status chip stale after Gate 1 / payment | Stays Requested after approval | Status from deal_state only | Scenario S002 -> S003 shows new status at once | Live test |
| STA-05 | Deal state | P1 | Next step text stale | 'Upload Bill of Entry' after it was uploaded | Next step derived from open items | No next step names a done item (test) | Live test |
| STA-06 | Deal state | P1 | Exception count jumps | 36 -> 161 after fixes | Exceptions = open attention flags + blockers, deduplicated per deal and rule | Count stable across reloads; equals sum by group | Live test |
| STA-07 | Deal state | P0 | MISMATCH documents tick the journey | LC journey ticks Shipped/Checked on mismatched docs | A step ticks only on MATCHED or person-confirmed evidence | No tick on any wrong document in the packs | Live test |
| STA-08 | Deal state | P2 | Due dates wrong | 'Review 30 days before expiry' due = expiry | Due = rule date (expiry - 30) | Test on S062 | Chat 10 S6 |
| OPS-01 | Tests / ops | P0 | No test reaches Closed | Unit tests only | Playwright E2E per headline scenario (maker and approver) | S027, S071 reach Closed and S081 is verified in CI | Assessment |

## P2: Intake, rules and gates: three journeys reach Closed (22 issues, score 6.5 -> 7.5)

| ID | Area | Priority | Issue | Problem today | Fix | Done when | Source |
|---|---|---|---|---|---|---|---|
| INT-05 | SAP / intake | P1 | Approval from TRM not read | Maker 01 / checker 02 activities not mapped | Read activities; count as approval record for path B | S010 flagged when no activity 02 | Review H5 |
| INT-06 | SAP / intake | P0 | No matching of requests to TRM deals | Request ID not carried into SAP | Match order: request ID in external ref, deal no, bank ref, PO+bank+amount (propose only) | S003 links automatically after pull | Target design §3 |
| INT-07 | SAP / intake | P0 | Import checks not a set | Checks scattered; no 'Imported - checking' status | Implement the import-check table for path A and B | S004-S010 end in the expected status | Target design §3 |
| INT-08 | SAP / intake | P1 | No duplicate detection | Same PO+bank+amount can exist twice | Block with reason; never merge | S009 blocked | Target design §3 |
| RUL-01 | Rules / treasury | P1 | R02 name check is 'not empty' | 'NHAI' accepted as legal name | Exact match vs BP master / PO / contract; fuzzy -> review with diff | S007 shows diff | Review E3 |
| RUL-02 | Rules / treasury | P1 | R03 on request and MT700 | Added on request only | Also on MT700 upload and amendments | S008, S013 fire R03 | Review E4 |
| RUL-03 | Rules / treasury | P1 | R05 sanction table | Margin/commission from bank row only | Sanction table per bank and instrument type with validity | S099 break vs tariff | Brief R05 |
| RUL-05 | Rules / treasury | P1 | Discrepancy SLAs | No 5-banking-day / 2-day clocks with holidays | Clock on holiday_calendar | S021 shows 1 banking day left | Brief R07 |
| RUL-07 | Rules / treasury | P0 | Extend-or-release decision | Costed modal built in queue only; not in case journey | 30/15/7 alerts to owner with both options; decision saved and approved | S062-S066 behave as listed | Brief R09 |
| RUL-08 | Rules / treasury | P0 | Received BG gate | IFSC/SFMS format only; no BG vs PO compare; no 5-day timer | Compare panel + timer + advance block | S081-S090 behave as listed | Review D4/D5 |
| RUL-09 | Rules / treasury | P0 | BG closure evidence | Approver cannot see Confirm Cancellation; closure blocked | Cancellation advice + second user + money-back checks | S072 -> S073 closes | Live test UC3 |
| RUL-11 | Rules / treasury | P0 | DoA | One approver for all amounts | config/doa.yaml bands; seed 2+ approvers; escalation | S059 needs CFO; approver's own proposal approvable by other | Review B3 |
| RUL-13 | Rules / treasury | P0 | Commission wasted wrong | Rs 44,128 wasted > Rs 38,245 paid | Compute from flows: commission after the date it should have stopped | S070 shows correct Rs | Live test |
| RUL-14 | Rules / treasury | P0 | Margin released shown falsely | VERIFIED while Rs 20 L held | Only from margin credit on statement or release advice | S010-type cases never show released without proof | Live test |
| RUL-15 | Rules / treasury | P0 | LC closure checks that never change | TRM settled / bank statement checks stay PENDING | Derive from TRM status and statement matching; else manual confirm with evidence + checker | S027 closes end to end | Live test UC2 |
| WF-01 | Workflow / gates | P0 | Guardrail block names no rule | 409 'blocked by G1-G11' | Return failing rule(s) and evidence; show in approval card | Every block names its rule | Live test |
| WF-02 | Workflow / gates | P0 | Single approver deadlock | Approver-created proposals unapprovable | Seed 2 approvers; maker != checker by user, not role | Approver A's proposal approved by B | Live test |
| WF-03 | Workflow / gates | P1 | Approvals not in History | Timeline misses approvals | Every gate decision is an event on the case | History shows requester, approver, time, DoA tier | Live test |
| WF-04 | Workflow / gates | P1 | Gates 2-5 not created by actions | Only names | Amend, waiver, invocation, closure-without-original create gates | S031, S021, S075, S074 open gates | Review E2 |
| WF-05 | Workflow / gates | P0 | No contract-owner step | Treasury does owner's decision | Owner named on deal; decision request by email/Teams link; answer stored as evidence | S062 decided by owner | Brief UC1 |
| WF-06 | Workflow / gates | P1 | Return vs reject | Fixed to RETURNED; rework loop unclear | Returned goes back to maker with reason; resubmit keeps history | Regression test | Chat 03 TD-16 |
| SEC-03 | Security | P1 | Approver does maker work | Approver can upload and clear checks | Maker actions for maker role; approver only decides | 403 test | Live test TD-18 |

## P3: Documents the system can actually read (9 issues, score 7.5 -> 8.0)

| ID | Area | Priority | Issue | Problem today | Fix | Done when | Source |
|---|---|---|---|---|---|---|---|
| DOC-01 | Documents / OCR | P0 | OCR off or stub | ocr_provider null; stub-fallback MISMATCH | Gemini (or approved provider) always on for scans; clear error when unavailable | Scanned pack reads fields with confidence | Live test |
| DOC-02 | Documents / OCR | P0 | Wrong critical fields per doc type | expiry_date required on invoices | Field list per document type | No false NEEDS_REVIEW on correct docs | Chat 03 bug 1 |
| DOC-03 | Documents / OCR | P0 | No cross-document checks | Each doc checked alone | Invoice vs LC vs B/L vs packing list vs CoO vs 45A/46A | S016-S018 caught | Chat 03 plan |
| DOC-04 | Documents / OCR | P1 | No classification / wrong slot | Slot decides type | Classify and warn DOC_TYPE_MISMATCH | B/L in invoice slot flagged | Chat 03 |
| DOC-05 | Documents / OCR | P1 | 46A not parsed | Required documents not a checklist | Parse 46A/47A into checks once per LC | S015 shows CoO missing | Chat 10 §7 |
| DOC-06 | Documents / OCR | P1 | No side-by-side confirm | Low confidence fields not reviewable | Review panel: page image + field + confidence + confirm | S020 confirmed by maker | Chat 10 §7 |
| DOC-07 | Documents / OCR | P1 | Bank ref from file name | ISSUED event set bank ref from file | From MT700 :20: / BG number, confirmed | S004 bank ref equals MT700 field 20 | Review E5 |
| DOC-08 | Documents / OCR | P2 | Document hash and retention | Hash stored; retention undefined | Hash in event log; retention policy config | Policy documented | Explanation §8 |
| BIZ-02 | Business / people | P1 | No real samples | Training samples only | 10 BG formats, 5 LC applications with MT700, 5 discrepancy notices, anonymised | Samples in eval set | Brief §11 |

## P4: Agents and the CFO experience (13 issues, score 8.0 -> 8.75)

| ID | Area | Priority | Issue | Problem today | Fix | Done when | Source |
|---|---|---|---|---|---|---|---|
| WF-07 | Workflow / gates | P1 | Bank chase as a case | Chase is one letter; no reminders | Case history: sent, reminders day 3/7/12, reply, result | S079 shows 12 days, 2 reminders | Chat 10 §8 |
| AGT-01 | Agents / AI | P0 | Orchestrator is a keyword router | No execution graph | Per-UC state machine (LangGraph or equivalent) woken by events and clock | Scenario journeys run without manual pokes | Repo |
| AGT-02 | Agents / AI | P0 | AI guard switched off by hand | AI_ALLOW_REAL_DATA=true on CF | Guard uses source per field; mock allowed, S21 needs approved provider | Guard test for MOCK vs S21 | Chat 03 |
| AGT-03 | Agents / AI | P1 | Gates and AI suggestions share one table | agent_proposals used for approvals | Approvals table separate from AI proposals | Approvals page lists gates only | Review I2 |
| AGT-04 | Agents / AI | P1 | No eval set | Extraction accuracy unknown | Golden set from the 100 packs + real samples; score per field | Accuracy report in CI | Brief §11 |
| AGT-05 | Agents / AI | P1 | Draft letters not per blocker | Few templates | Template per blocker type (bank cancellation, release request, chase, waiver, refund) | Each open blocker offers its draft | Chat 10 §7 |
| AGT-06 | Agents / AI | P1 | Ask AI answers without case scope | Routed by keywords; stub answers | Tool-grounded answers with links; 'not in data' when missing | Eval of 20 questions | Chat 03 |
| UI-01 | UI / CFO | P0 | No CFO value view | Overview is charts, not money tied up/freed | Four numbers: limit tied up, margin blocked, commission on dead BGs, freed this month | CFO answers 'what is stuck' in one screen | Assessment |
| UI-02 | UI / CFO | P0 | No 'decisions waiting on me' | Approver hunts in Action Queue | One line per gate with recommendation and days left | Approve from the line | Target design §7 |
| UI-03 | UI / CFO | P1 | Queue not grouped by who must act | Alerts by rule | Group: Bank, Seller/Beneficiary, Our team (named), Data | Each line shows owner and days left | Chat 10 |
| UI-04 | UI / CFO | P1 | Case page has no one-line summary | Many panels | Top sentence: what, whose move, by when | All 100 cases show a sentence | Target design §7 |
| UI-05 | UI / CFO | P1 | Extension letter has no new date | Copy-only text | Date picker + cost | S066 extension letter shows date | Chat 03 TD-19b |
| UI-06 | UI / CFO | P2 | Weekly digest | None | Email digest of the CFO home | Digest sent in demo | Target design §7 |

## P5: Remaining use cases and reports (10 issues, score 8.75 -> 9.25)

| ID | Area | Priority | Issue | Problem today | Fix | Done when | Source |
|---|---|---|---|---|---|---|---|
| RUL-04 | Rules / treasury | P1 | Partial drawings | LcDrawing table not in UI; 1 LC = 1 payment | Running balance amount x (1+tol) - drawings | S019 shows balance | Chat 01 Group E |
| RUL-06 | Rules / treasury | P1 | Amendment acceptance | No versioned terms screen or acceptance tracking | Versions with old/new; hold until acceptance | S031-S033 behave as listed | Brief R08 |
| RUL-10 | Rules / treasury | P1 | IDPMS / EDPMS ageing | BoE check only; no ageing | Ageing buckets 150/180 days import, 9 months export | S027, S028, S044, S045 flagged | Brief R12 |
| RUL-12 | Rules / treasury | P2 | FX revaluation | Not in use | Period-end revaluation of USD/EUR instruments | S026 shows revaluation line | Brief R14 |
| WF-08 | Workflow / gates | P1 | Invocation flow | Demand handling not a journey | Demand validity check, gate, payment, recovery log | S075-S076 behave as listed | Brief UC1 |
| UI-07 | UI / CFO | P1 | Linked deals are passive | No link/unlink; no PO exposure | Link/unlink; PO value vs LC+BG exposure | S093-S095 show group exposure | Chat 03 |
| RPT-01 | Reports / recon | P1 | Exception list not in brief format | Lines lack R-ID, days to deadline, owner, next action | Brief §8 exception format, 11 daily exceptions as tests | One test per exception | Brief §8 |
| RPT-02 | Reports / recon | P1 | UC7 tie-out on mock only | TRM=FI=bank not on a date with sign-off | Month-end pack per bank with breaks, owner, lock on sign-off | S097-S099 appear; sign-off locks | Brief UC7 |
| RPT-03 | Reports / recon | P2 | Statutory notes | Ind AS 37/7 notes from snapshot | From deal state on the period date | Numbers trace to deals | Brief §8 |
| RPT-04 | Reports / recon | P2 | Usance maturity ladder | Not shown | Weekly ladder 90 days feeding cash forecast | S024-S026 on ladder | Brief §8 |

## P6: Security, live S21 LC and UAT (16 issues, score 9.25 -> 9.75)

| ID | Area | Priority | Issue | Problem today | Fix | Done when | Source |
|---|---|---|---|---|---|---|---|
| INT-01 | SAP / intake | P0 | No real TRM deals | S21 TRM services return 0 rows | Treasury creates and settles first 311 LCs with the entry checklist | Five live LCs visible in TradeDesk | Chat 04 |
| INT-02 | SAP / intake | P0 | Deal field mapping incomplete | No amount, currency, dates, claim date, tolerance, beneficiary | Read $metadata; finish s21_connection.yaml mapping | Calibration log shows every field matched | Review H1 |
| INT-03 | SAP / intake | P1 | Delta and key date | P_KeyDate helper added; delta on LastChangeDate unverified | Hourly delta + nightly full; raw pull stored with hash | Second pull only fetches changed deals | Review H2 |
| INT-04 | SAP / intake | P1 | Flows not linked to deals | FTR_POS_FLOWS keyed by position | Map position -> financial transaction | Margin and commission flows appear on the right LC | Review H4 |
| INT-09 | SAP / intake | P1 | Personal SAP login | int_samarth used | Display-only technical user LCBG_READ | Connector config uses technical user | Chat 04 |
| INT-10 | SAP / intake | P2 | Purchase contract service 403 | API_PURCHASECONTRACT_PROCESS_SRV forbidden | Basis grants S_SERVICE | 200 OK | Chat 04 |
| INT-11 | SAP / intake | P1 | No Excel register import for BG | EXCEL mode only for ALV exports | Fixed BG register template + loader | Sample register loads 10 BGs with source=EXCEL | Brief §3 |
| INT-12 | SAP / intake | P1 | No Cloud Connector / destination | Live pull only from laptop | BTP destination S21_TRADEFIN_READONLY via Cloud Connector | CF app pulls S21 | Chat 04 |
| RUL-16 | Rules / treasury | P1 | Rules not signed off | Thresholds and windows not approved by Treasury | Rule sign-off sheet (template) signed | Signed sheet in repo | Explanation §11 |
| SEC-01 | Security | P0 | No real login on BTP | AUTH_MODE=dev; OIDC NotImplemented; XSUAA not deployed | XSUAA with 3 role collections; approuter | Login through BTP IdP | Repo |
| SEC-02 | Security | P0 | Demo login in production | DEMO_AUTO_LOGIN=true | Only in the demo space; off in UAT/prod | Prod has no demo buttons | Repo |
| SEC-04 | Security | P1 | AI privacy approval | No approved AI service for real data | IT review; approved provider (AI Core or enterprise Gemini) | Written approval | Review 11 §2 |
| OPS-04 | Tests / ops | P2 | No monitoring or backup | No alerts on errors; DB backup unknown | CF logging, health incl. engine and DB, daily backup | Alert fires on a 500 | Ops |
| BIZ-01 | Business / people | P0 | Owners not named | Approvers, contract owners, DoA amounts unknown | Named list per role and amount bands | Signed list | Explanation §8 |
| BIZ-03 | Business / people | P0 | No UAT | Success criterion 7 missing | One week UAT with treasury on live LCs | Signed UAT note | Explanation §11 |
| BIZ-04 | Business / people | P2 | Edition and API decision not written | PDFs disagree (Public vs Private Cloud) | Decision record: S21 Private Cloud, client 200, released OData v2 read-only | ADR in docs | PDFs |

## P7: BG live, write path and packaging (5 issues, score 9.75 -> 10)

| ID | Area | Priority | Issue | Problem today | Fix | Done when | Source |
|---|---|---|---|---|---|---|---|
| WF-09 | Workflow / gates | P2 | External request links | Bank/seller cannot respond | Secure single-deal expiring upload links | Seller uploads corrected invoice via link | Chat 10 §8 |
| LIVE-01 | SAP / intake | P1 | BG live cutover | BG deals mock until S21 86A data | Same checklist for 86A; flip BG deals = S21; calibrate 5 BGs | Five live BGs calibrated | Target design §9 |
| SAP-W1 | SAP / intake | P2 | SAP write path | Read-only; no TESTRUN | BAPI/OData payload builder with TESTRUN, BAPIRET2 parsing, 2 safe retries, approval before commit (R15) | TESTRUN passes on sandbox for a BG order | Brief R15 |
| PKG-01 | Architecture | P2 | Packaging as BTP extension | Node + Python on CF | Decide CAP service for event log, AI Core/Joule for agents; keep Python engine as a service | Decision record + deployable mta | Brief §9 hosting |
| PERF-01 | Tests / ops | P2 | Scale | Tested on 216 deals | Load test 5,000 instruments; pull and deal-state under 2 s per case | Load test report | Ops |
