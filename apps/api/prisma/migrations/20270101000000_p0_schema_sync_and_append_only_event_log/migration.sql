-- P0 Schema Sync & Append-Only Event Log (FND-01, FND-05, FND-07)
-- Idempotent migration aligning Prisma schema with SQLAlchemy engine models
-- and enforcing append-only immutability on event_log.

-- 1. Instrument provenance & SAP maker/checker columns
ALTER TABLE instrument ADD COLUMN IF NOT EXISTS created_by TEXT;
ALTER TABLE instrument ADD COLUMN IF NOT EXISTS checked_by TEXT;
ALTER TABLE instrument ADD COLUMN IF NOT EXISTS activity_status TEXT;
ALTER TABLE instrument ADD COLUMN IF NOT EXISTS source_mode TEXT;

-- 2. Document extraction & verification columns
ALTER TABLE document ADD COLUMN IF NOT EXISTS fields_json JSONB;
ALTER TABLE document ADD COLUMN IF NOT EXISTS state TEXT DEFAULT 'REQUIRED';
ALTER TABLE document ADD COLUMN IF NOT EXISTS verified_by BIGINT;
ALTER TABLE document ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ;
ALTER TABLE document ADD COLUMN IF NOT EXISTS reject_reason TEXT;

-- 3. Drop stale doc_type check constraint that rejected VERIFICATION_FAILED / new advice types
ALTER TABLE document DROP CONSTRAINT IF EXISTS document_doc_type_check;

-- 4. Allow ENGINE and PIPELINE actor types in event_log
ALTER TABLE event_log DROP CONSTRAINT IF EXISTS event_log_actor_type_check;
ALTER TABLE event_log ADD CONSTRAINT event_log_actor_type_check
  CHECK (actor_type = ANY (ARRAY['USER'::text, 'SYSTEM'::text, 'AGENT'::text, 'ENGINE'::text, 'PIPELINE'::text]));

-- 5. Add actor_role and input_hash for tamper-evident audit trail (FND-05)
ALTER TABLE event_log ADD COLUMN IF NOT EXISTS actor_role TEXT;
ALTER TABLE event_log ADD COLUMN IF NOT EXISTS input_hash TEXT;

-- 6. Drop overly-broad alert_one_live unique index (blocked parallel LC & BG alerts per bank)
DROP INDEX IF EXISTS alert_one_live;

-- 7. Enforce append-only event_log via PostgreSQL trigger (FND-05)
CREATE OR REPLACE FUNCTION prevent_event_log_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'event_log is append-only: % is not permitted (FND-05)', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_event_log_no_update ON event_log;
CREATE TRIGGER trg_event_log_no_update
  BEFORE UPDATE ON event_log
  FOR EACH ROW
  EXECUTE FUNCTION prevent_event_log_mutation();

DROP TRIGGER IF EXISTS trg_event_log_no_delete ON event_log;
CREATE TRIGGER trg_event_log_no_delete
  BEFORE DELETE ON event_log
  FOR EACH ROW
  EXECUTE FUNCTION prevent_event_log_mutation();
