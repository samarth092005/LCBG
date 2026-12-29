# Schema Reconciliation Plan (P0-04 / AR-1)

Currently the repository contains **3 schema definitions**:
1. `services/engine/lcbg_engine/db/models.py` — **Canonical target (51 tables, SQLAlchemy ORM)**
2. `apps/api/prisma/schema.prisma` — **Generated/introspected client (47 models incl. AI persistence)**
3. `infra/db/init.sql` — **Legacy Docker bootstrap (38 tables)**

## Single-Source-of-Truth Rule (ADR-02)
1. **Engine ORM (`db/models.py`)** + **Alembic migrations** are the single authoritative schema owner going forward.
2. **Prisma (`schema.prisma`)** must be kept in sync via `prisma db pull && prisma generate` against the migrated database — never hand-diverged.
3. **`infra/db/init.sql`** is frozen for fresh-container bootstrap only until Alembic baseline replaces it.

## Missing / Pending Tables to Reconcile
- `approval`, `amendment`, `fact`, `data_quality_issue`, `run_report` (workflow tables — DB-1)
- `agent_conversation`, `agent_message`, `agent_tool_run`, `ai_call_log` (already added to `schema.prisma`, to be mirrored in Alembic)
- `document_chunks` (pgvector schema in `infra/db/rag_pgvector.sql`)

## Verification Gate
CI should stand up a clean PostgreSQL 16 container, run the single migration history from scratch, introspect Prisma, and verify zero schema drift.
