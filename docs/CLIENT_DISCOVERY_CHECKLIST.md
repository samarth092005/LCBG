# Client Discovery & Rule Sign-Off Checklist (Week-1 Pack)

> Combines the 12 prerequisites from the internal LC & BG Agentic AI brief with TradeDesk's SAP read-only adapter setup ([S21_CONNECTION.md](S21_CONNECTION.md)).
> **Rule:** Zero live SAP writes. Complete this checklist in Week 1 before enabling any live connector or email intake.

---

## 1. SAP Edition & Source of Truth
Confirm which mode to set in `.env` (`SAP_EDITION`):

- [ ] **SAP Edition:**
  - [ ] `onprem_s21` — S/4HANA On-Premise / Private Edition (TRM / Transaction Manager, `VTBFHA` / `VTBFHAPO` / `ACDOCA`)
  - [ ] `public_cloud` — S/4HANA Cloud Public Edition (`FTRTLC00`, released OData APIs & Communication Arrangements)
  - [ ] `excel_fallback` — Local SE16N / ALV Excel/CSV exports (`config/sap_columns.yaml`)
- [ ] **Exact Record Source of Truth** (check all that apply):
  - [ ] SAP Trade Finance / TRM
  - [ ] SAP FI only
  - [ ] Custom app / register / Excel tracker
  - [ ] Shared drive / email PDFs
- [ ] **Installed Release & Activated Scope Items:**
  - [ ] Exact S/4HANA release & support pack
  - [ ] Letter of Credit Management (`49D`) active & licensed? `YES / NO / N/A`
  - [ ] Bank Guarantee Management (`2NZ`) active & licensed? `YES / NO / N/A`
  - [ ] Company codes in scope (default: `1000`)

---

## 2. Read-Only Access, APIs & Security (Basis / ABAP / Cloud Admin)
- [ ] **Technical Identity (no personal logins):**
  - On-Prem: `LCBG_READ` with role `Z_LCBG_READONLY` (display activity `03` only)
  - Public Cloud: Dedicated Communication User + Communication Arrangement (read-only)
- [ ] **Verified Read-Only API List** (replace `CONFIRM_WITH_CLIENT` placeholders in `config/public_cloud_connection.yaml` or verify `config/s21_connection.yaml`):
  - [ ] Deals / Instruments endpoint & `$filter`/`$select` paging support
  - [ ] Flows endpoint
  - [ ] FI Postings endpoint (restricted to Finance/Approver roles)
  - [ ] Business Partner / Bank master endpoint
  - [ ] PO / Sales Order link field confirmed
  - [ ] FX rates & bank statement items (`FEBKO`/`FEBEP` or MT940/CAMT.053)
- [ ] **Network & TLS:** HTTPS URL, `sap-client`, root CA certificate (if internal), firewall rule from portal host.
- [ ] **Safety Acknowledgement:** Confirm `S21_READ_ONLY_ACK=true` or `SAP_PUBLIC_CLOUD_READ_ONLY_ACK=true` only after display-only role is verified.

---

## 3. Current-State Workflow & Evidence (Finance / Treasury)
- [ ] Anonymised sample set collected (active BG, expiring BG, expired-in-claim-period BG, dead/past-claim BG, received BG, import LC, amended LC).
- [ ] Sample bank statements (`.xlsx`/MT940/CAMT.053) and bank sanction letters / fee tariffs.
- [ ] Sample closure evidence (bank cancellation advice, original BG return receipt, discharge letter).
- [ ] Validate real workflow steps: request intake → creation → tracking → PO/contract matching → renewal/release/closure → reporting/audit.

---

## 4. Business Rules & Closure Criteria (`config/doa.yaml` / `config/thresholds.yaml`)
- [ ] **BG Expiry vs Claim Period Rule:** Confirm an expired date alone never closes a BG; confirm exact claim-period buffer and mandatory closure documents (`C1–C5`).
- [ ] **Reminder / Escalation Thresholds:** Confirm warning windows (default: 30 / 15 / 7 days).
- [ ] **Received BG Verification SLA (UC3):** Confirm banking-day SLA before advance release (default: 5 banking days).
- [ ] **Discrepancy / Amendment Rules (UC4):** Confirm presentation period (default: 21 days) & waiver SLA (default: 2 banking days).
- [ ] **DoA & Segregation of Duties:** Confirm approval bands (`MAKER` ≠ `APPROVER` / CFO; board escalation threshold).
- [ ] **Regulatory Checks:** Confirm RBI IDPMS (180d) / EDPMS (270d) and Ind AS 21 FX revaluation reporting needs.

---

## 5. Document Intake, AI Controls & Audit
- [ ] **Bank Connectivity / Document Intake:**
  - [ ] Manual upload (`/uploads/*`)
  - [ ] Watched folder drop (`EMAIL_INGEST_PROVIDER=folder`, `data/inbox/email/`)
  - [ ] Dedicated mailbox (`imap` / Microsoft `graph` — requires security sign-off)
- [ ] **Approved AI Provider:** `gemini` (cloud) / `ollama` (on-prem/HF) / `stub` (offline). Confirm `AI_ALLOW_REAL_DATA` policy with InfoSec.
- [ ] **Confidence & Human Review:** Confirm `LOW`-confidence OCR fields always route to `NEEDS_HUMAN_REVIEW`.
- [ ] **Retention & Audit:** Confirm document retention period (years), immutable `event_log` expectations, and backup/support owner.

---

## 6. Week-1 Exit Criteria & Stakeholder Sign-Off

| Role | Name / Owner | Area Confirmed | Sign-Off Date | Status |
| :--- | :--- | :--- | :--- | :--- |
| Treasury / Finance Owner | | Source of truth, rules, UC1 closure evidence | | `PENDING` |
| SAP Basis / Cloud Admin | | Read-only user, TLS, network, edition | | `PENDING` |
| ABAP / API Lead | | Verified APIs, entity sets, field mapping | | `PENDING` |
| InfoSec / Compliance | | AI provider, data privacy, email intake policy | | `PENDING` |
| Approver (CFO / Head) | | DoA bands, PoC success criteria, UAT scope | | `PENDING` |

**Week-1 Exit Gate:** Source of truth, SAP edition, sample records, read-only access plan, Treasury rules, and open questions are documented and signed off. If live access is delayed, Week 2 proceeds with clearly labelled sample-data simulation (`excel_fallback`).
