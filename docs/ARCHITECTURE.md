# TradeVault Architecture (Single Source of Truth — DOC-1)

> This document supersedes conflicting legacy descriptions in `README.md`.

## System Boundaries

```text
React + Carbon SPA (apps/web)
        │  HTTPS / REST (Bearer token, global ValidationPipe)
        ▼
NestJS API (apps/api)
  ├── AuthService (rate-limited login, token revocation, role enforcement)
  ├── PrismaService (PostgreSQL 16; read-only snapshot fallback for demo)
  ├── AgentOrchestratorService (LC_AGENT / BG_AGENT / RECON_AGENT)
  ├── AgentToolsService (read-only tool registry + guardrails)
  └── EngineClientService ── HTTP (ENGINE_URL) ──► Python Engine (services/engine)
                                                     ├── lcbg_engine.http_service (/health, /ready, /guardrails, /exceptions)
                                                     ├── lcbg_engine.connectors.s21 (STRICT GET-ONLY, client 200)
                                                     ├── lcbg_engine.merge.merger (duplicate quarantine + MISSING_IN_SAP)
                                                     └── lcbg_engine.agents.guardrails (G1–G11 deterministic rules)
```

## Non-Negotiable Safety & Architecture Rules
1. **SAP S21 is strictly read-only (`GET` only)** — enforced in `S21ReadOnlyClient` (`ReadOnlyViolation`).
2. **Single DB schema target:** `services/engine/lcbg_engine/db/models.py` + migrations (`infra/db/migrations_hardening.sql` & Alembic). See `infra/db/SCHEMA_RECONCILIATION.md`.
3. **Append-only audit trail:** `event_log` blocks `UPDATE` and `DELETE` via PostgreSQL triggers (`trg_event_log_no_update`, `trg_event_log_no_delete`).
4. **AI reads, rules decide, humans approve:** AI agents have zero SAP write tools; every proposal runs `G1–G11` guardrails and blocks approval when `overall === "BLOCK"`.
5. **Authorization:**
   - Settings, period sign-off, SAP export upload, and pipeline runs require `APPROVER`.
   - FI postings require `FINANCE_ROLES` (`APPROVER`, `FINANCE`, `TREASURY_HEAD`, `CFO`, `AUDITOR`, `ADMIN`) — not every `MAKER`.
6. **Observability:**
   - API: `GET /api/v1/health`, `GET /api/v1/ready`
   - Engine: `GET /health`, `GET /ready` (structured JSON logs)

## Running the Engine HTTP Service
```bash
PYTHONPATH=services/engine python -m lcbg_engine.http_service --host 0.0.0.0 --port 8001
```
Set `ENGINE_URL=http://localhost:8001` in `apps/api` to route engine calls over HTTP instead of subprocesses.
