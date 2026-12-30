# Canonical Rule Map (I-14 — Single Source of Truth)

Maps the 30-page Brief's **R01–R15** to TradeVault's deterministic guardrails (`guardrails.py`), daily exceptions (`exceptions.py`), workflow blockers (`blockers.py`), and declarative YAML configs (`config/`).

> **Role model:** Strictly 3 roles — `MAKER`, `APPROVER` (**= CFO**), `VIEWER`. Thresholds live in `config/doa.yaml` and `config/thresholds.yaml`.

| Brief Rule | Rule Summary | Guardrail (`guardrails.py`) | Exception (`exceptions.py`) | Blocker / Config (`blockers.py` / `config/rules.yaml`) | Source |
|---|---|---|---|---|---|
| **R01** | NFB facility limit & LC/BG sub-limit headroom | `G1` (total + LC/BG sub-limit + FX check) | `EX-12` (utilisation ≥ 90%) | `R01` in `rules.yaml` | Bank sanction letter |
| **R02** | Exact legal name, address & bank details match | `G2` (preserves suffix + structured `diff`) | — | `R02` in `rules.yaml` | UCP 600 art. 14 / URDG 758 art. 19 |
| **R03** | LC expiry ≥ latest shipment + presentation (21d) | `G3` (calendar or banking days) | `EX-02` (LC expired), `EX-08` | `R03`, `DL-06` in `rules.yaml` | UCP 600 art. 6(d), 14(c) |
| **R04** | BG validity ≥ contract end + warranty; claim expiry > validity | `G4` (`warranty_period_days`, strict `>`) | `EX-02` (`IN_CLAIM_PERIOD` vs `EXPIRED_NO_CLAIM_DATE`), `EX-03`, `EX-04` | `R04`, `DB-01` in `rules.yaml` | Contract / Indian Contract Act s.28 |
| **R05** | Margin % & commission rate match sanction tariff | `G5` (`margin_tolerance_pct`, `commission_tolerance_pct`) | — | `R05` in `rules.yaml` | Bank sanction letter |
| **R06** | Drawdown / claim ≤ face × (1 + tolerance), incl. cumulative | `G6` (`cumulative_drawdowns + claim`) | `EX-11` (amount ≤ 0) | `R06`, `DC-01` in `rules.yaml` | UCP 600 art. 30 |
| **R07** | Discrepancy notice / waiver SLA (2 banking days) | `R07` (banking-day check) | `EX-16` (> 2 banking days pending) | `R07`, `LC-03`, `DC-02`, `DC-03` | UCP 600 art. 14, 16 |
| **R08** | LC amendment effective only on beneficiary acceptance | `G7` (`HOLD` until accepted) | — | `R08` in `rules.yaml` | UCP 600 art. 10 |
| **R09** | BG expiry / extend-or-pay escalation (30/15/7d tiered) | — | `EX-05` (`MEDIUM`/`HIGH`/`CRITICAL`) | `R09` in `rules.yaml` | Client policy (configurable) |
| **R10** | Received BG bank verification before advance (5 banking days SLA) | `G8` (`BLOCK` on `RELEASE_ADVANCE`) | `EX-06`, `EX-07`, `EX-15` (> 5bd SLA) | `R10`, `DB-02` in `rules.yaml` | RBI fraud advisories (UC3) |
| **R11** | BG closure requires cancellation advice or original returned | `G9` (`BLOCK` `CLOSE_BG`) | `EX-02` (`DEAD_PAST_CLAIM`), `EX-10` | `R11`, `DB-03`, `CLOSE-BG` | Bank practice |
| **R12** | RBI IDPMS (Import BOE, 180d) & EDPMS (Export, 270d) | `R12` (optional check) | `EX-09`, `EX-13` (≥150d/180d), `EX-14` (≥240d/270d) | `R12`, `LC-05` (150d warn / 180d crit) | RBI / FEMA |
| **R13** | DoA threshold + SoD (`creator_id != approver_id`) | `G10` (reads `config/doa.yaml`, `APPROVER = CFO`, >50 Cr `BOARD_ESCALATION`) | — | `R13` in `rules.yaml`, `config/doa.yaml` | Client DoA policy |
| **R14** | Period-end FX revaluation reporting (Ind AS 21) | `R14` (optional warn) | — | `R14` in `rules.yaml` | Ind AS 21 |
| **R15** | Zero unapproved SAP writes / `TESTRUN=X` preview only | `G11` (`BLOCK` write without test run) | `EX-01` (`MISSING_IN_SAP`) | `R15` in `rules.yaml`, `S21ReadOnlyClient` | SAP S21 read-only safety guardrail |

## Audit Completeness (`audit_checks.py`)
- **Cut-off report:** `build_cutoff_report(deals, period_end, window_days=5)`
- **Segregation of Duties:** `check_segregation_of_duties(events)`
- **Original BG custody log:** `check_original_bg_custody(deals)`
- **Beneficiary bank-detail changes:** `check_beneficiary_bank_changes(events)`

## Read-Only Draft Package (`draft_package.py`)
- **Endpoints:** `POST /audit/checks`, `POST /draft/package` (`services/engine/lcbg_engine/http_service.py`)
- Produces structured **MT700** (LC) or **MT760** (BG) fields + dry-run SAP TRM payload (`TESTRUN: "X"`, `mode: "PREVIEW_ONLY_NOT_SENT"`). Never writes to SAP S21.
