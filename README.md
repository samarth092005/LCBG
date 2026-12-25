# LC & BG Reconciliation Control Tower

Add-on reconciliation and closure portal for companies running **SAP TRM (Trade Finance)** on S21.

> **Read-Only Safety:** Zero write-back to SAP S21. Draft bank letters are generated for human review only (never sent automatically). Phase 3 agents are feature-flagged (`AGENTS_ENABLED=false`) with deterministic guardrails (`G1–G11`) and a stub LLM provider.

## Repository Layout

- `services/engine/` — Python processing engine (`lcbg_engine`): pure calculations (`16`), validations `V1–V23`, status/milestones/closure, limits & what-if, reconciliation `R1–R6`, alerts `A1–A24`, Phase 3 guardrails `G1–G11`, read-only OData interface, and deterministic dummy generator (`--as-of 2027-03-24 --seed 42`).
- `apps/api/` — NestJS + Prisma REST API (`/api/v1`, Swagger at `/api/docs`), dev role switcher (`X-Dev-User`), strict RBAC (`reference_key` and FI postings restricted to `FINANCE`/`TREASURY_HEAD`), period sign-off 409 blocker, draft letter templates.
- `apps/web/` — React 18 + TypeScript + IBM Carbon v11 (`white` light theme default + `g100` dark toggle), Indian formatting (`Rs cr`/`L`, `24 Mar 2027`), all core screens.
- `infra/` — `docker-compose.yml` (PostgreSQL 16 + MailHog + API + Web + Engine), `db/init.sql` (complete DDL + immutable `event_log` trigger), `cron/crontab`.
- `config/sap_columns.yaml` — SAP S21 ALV Excel/CSV column synonym mapping.

## Quick Verification

### 1. Python Engine & Dummy Generator (Verified ✅)
```powershell
$env:PYTHONPATH = "services/engine"
python -m unittest discover -s services/engine/tests -v
python -m lcbg_engine.cli dummy-report --as-of 2027-03-24 --seed 42
python -m lcbg_engine.cli generate-dummy --as-of 2027-03-24 --seed 42 --out data/inbox/sap
```

### 2. Database & MailHog (Optional via Docker)
```powershell
docker compose -f infra/docker-compose.yml up -d db mailhog
```

### 3. API & Web Portal
```powershell
npm install
npm run dev:api   # http://localhost:3000/api/v1 (Swagger: /api/docs)
npm run dev:web   # http://localhost:5173
```
