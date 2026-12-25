# TradeVault — LC & BG Control Tower

Add-on reconciliation, milestone tracking, and closure portal for companies running **SAP TRM (Trade Finance)** on S21.

> **Read-Only Safety:** Zero write-back to SAP S21 (HTTP `GET` only in OData mode). Draft bank letters are generated for human review only (never sent automatically to banks). Phase 3 agents are feature-flagged (`AGENTS_ENABLED=false`) with deterministic guardrails (`G1–G11`) and a stub LLM provider.

## Repository Layout

- `services/engine/` — Python processing engine (`lcbg_engine`):
  - 9-step pipeline (`run-pipeline`, `reconcile`, `send-alerts`): Extract (`excel_loader.py` + read-only `odata_client.py`) → Stage (`stg_row`) → Normalise (`code_map`) → Merge & Versioning (`instrument_version`, EX-01 `source_missing`) → Derive two-track gated milestones (`instrument_milestone`: `MAIN` vs `EVENT`, `out_of_order` detection), closure checklists (`C1–C5`: unknown = NOT done), and status (`REQUESTED`..`CLOSED`, `DATA_ISSUE`, `INVOKED`) → Validate (`V1–V24` → `validation_result`) → Reconcile (`R1–R6`, `bank_statement_line`, `recon_break`) → Alerts (`A1–A24`, decision suppression, `DEADLINE_MISSED` escalation, immutable `event_log`).
  - SQLAlchemy 2.0 DB layer (`lcbg_engine/db/`) supporting PostgreSQL 16 and SQLite for local dev & fast automated tests.
  - Deterministic dummy generator (`--as-of 2027-03-24 --seed 42`): **216 instruments**, **1,008 flows**, **717 FI postings**, **5 bank statements** (`.xlsx`), sample PDFs, all **177 scenario IDs**, all 11 lifecycle statuses, `lc_transfer`, `lc_drawing`, `lc_discrepancy`, `bg_reduction_schedule`, `instrument_relation`, `bg_share`, `custody_log`, `holiday_calendar`, `charge_tariff`, `stamp_duty_rule`, and `bank_alias`.
  - **25 automated unit & scenario tests** (`test_engine.py`, `test_pipeline.py`, `test_scenarios_and_odata.py`, `test_scenarios.py` including multi-date `2027-03-24 → 2027-04-20` transition regression).
- `apps/api/` — NestJS + Prisma REST API (`/api/v1`, Swagger at `/api/docs`, **TradeVault API**):
  - Database-backed via Prisma with automatic SQLite/snapshot sync (`persistSnapshot()`). Engine is the sole source of truth.
  - Immutable `event_log` audit trail on writes, dev role switcher (`X-Dev-User`), strict RBAC (`reference_key` and FI postings restricted to `FINANCE`/`TREASURY_HEAD`), period sign-off 409 blocker.
  - Multipart uploads (`/uploads/bank-statement`, `/uploads/document`, `/uploads/sap-export`) with 20 MB limit, allow-list, and SHA-256 duplicate rejection.
  - Reports `RP-01…RP-21` (`GET /reports/:id?format=json|csv|xlsx|pdf` using `exceljs` and `pdfkit`), `GET /instruments/export.csv`, `POST /pipeline/run`, `POST /recon/run`, and `/facility-limits`, `/admin/*`.
- `apps/web/` — React 18 + TypeScript + IBM Carbon v11 (`white` light theme default + `g100` dark toggle), **TradeVault** branding & SVG favicon, 2-box **Import Data** modal (SAP S21 read-only sync vs Manual Upload), dedicated `/deals` page, two-track connected milestone stepper (`MAIN` progress % vs `EVENT` badges), `Esc`-dismissible detail drawer, and inline doc uploads.
- `infra/` — `docker-compose.yml` (PostgreSQL 16 + MailHog + API + Web + Engine + Scheduler), `db/init.sql` (complete DDL + immutable `event_log` trigger), `cron/crontab`.
- `config/sap_columns.yaml` — SAP S21 ALV Excel/CSV column synonym mapping.
- `.github/workflows/ci.yml` — GitHub Actions CI running engine tests, Prisma generate, API build + Jest tests, and Web build.

## Quick Start

### One-command setup (`Makefile`)
```bash
make dev
```

### Engine tests & dummy generation (Verified)
```powershell
$env:PYTHONPATH = "services/engine"
python -m lcbg_engine.cli generate-dummy --as-of 2027-03-24 --seed 42 --out data/inbox/sap
python -m lcbg_engine.cli dummy-report --as-of 2027-03-24 --seed 42
python -m unittest discover -s services/engine/tests -v
```

### API & Web Portal
```powershell
npm.cmd --workspace apps/api run build
npm.cmd --workspace apps/api test
npm.cmd --workspace apps/web run build
```
