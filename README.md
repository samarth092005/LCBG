# LC & BG Reconciliation Control Tower

Add-on reconciliation and closure portal for companies running **SAP TRM (Trade Finance)** on S21.

> **Read-Only Safety:** Zero write-back to SAP S21 (HTTP `GET` only in OData mode). Draft bank letters are generated for human review only (never sent automatically to banks). Phase 3 agents are feature-flagged (`AGENTS_ENABLED=false`) with deterministic guardrails (`G1–G11`) and a stub LLM provider.

## Repository Layout

- `services/engine/` — Python processing engine (`lcbg_engine`):
  - 9-step pipeline (`run-pipeline`, `reconcile`, `send-alerts`): Extract (`excel_loader.py` + read-only `odata_client.py`) → Stage (`stg_row`) → Normalise (`code_map`) → Merge & Versioning (`instrument_version`, EX-01 `source_missing`) → Validate (`V1–V23` → `validation_result`) → Derive (`status`, milestones, `closure_check`, idempotent `money_released`, `limit_snapshot`, `daily_exposure_snapshot`) → Reconcile (`R1–R6`, `bank_statement_line`, `recon_break`) → Alerts (`A1–A24`, dedupe, auto-resolve, escalation).
  - SQLAlchemy 2.0 DB layer (`lcbg_engine/db/`) supporting PostgreSQL 16 and SQLite for fast automated tests.
  - Deterministic dummy generator (`--as-of 2027-03-24 --seed 42`): **194 instruments**, **904 flows**, **648 FI postings**, **5 bank statements** (`.xlsx`), sample PDFs, all **177 scenario IDs**, `INLAND_LC`, `EX-01..EX-40` references, holiday calendar, charge tariffs, stamp duty rules, and bank aliases.
- `apps/api/` — NestJS + Prisma REST API (`/api/v1`, Swagger at `/api/docs`):
  - Database-backed via Prisma (engine is the sole source of truth for status, limits, recon, and alerts).
  - Immutable `event_log` audit trail on writes, dev role switcher (`X-Dev-User`), strict RBAC (`reference_key` and FI postings restricted to `FINANCE`/`TREASURY_HEAD`), period sign-off 409 blocker.
  - Multipart uploads (`/uploads/bank-statement`, `/uploads/document`, `/uploads/sap-export`) with 20 MB limit, allow-list, and SHA-256 duplicate rejection.
  - Reports `RP-01…RP-21` (`GET /reports/:id?format=json|csv`), `GET /instruments/export.csv`, `POST /pipeline/run`, `POST /recon/run`, and `/facility-limits`, `/admin/code-map`, `/admin/holidays`, `/admin/tariffs`, `/admin/bank-aliases`.
- `apps/web/` — React 18 + TypeScript + IBM Carbon v11 (`white` light theme default + `g100` dark toggle), Indian formatting (`Rs cr`/`L`, `24 Mar 2027`), Uploads screen with **Run pipeline now**, and Reports/Register views.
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
