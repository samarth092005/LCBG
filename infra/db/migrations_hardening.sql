-- Phase 3 Database Hardening Migration (DB-1, DB-2/SEC-12, DB-3, DB-5)
-- Safe, idempotent PostgreSQL 16 DDL. Run after base schema initialization.

-- DB-1: Missing workflow & governance tables
CREATE TABLE IF NOT EXISTS approval (
  id             BIGSERIAL PRIMARY KEY,
  gate           TEXT NOT NULL,
  entity         TEXT NOT NULL,
  entity_id      TEXT NOT NULL,
  requested_by   TEXT NOT NULL,
  approver_email TEXT NULL,
  status         TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED','CANCELLED')),
  amount_inr     NUMERIC(18,2) NULL,
  decision_note  TEXT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at     TIMESTAMPTZ NULL
);

CREATE TABLE IF NOT EXISTS amendment (
  id               BIGSERIAL PRIMARY KEY,
  instrument_id    BIGINT NOT NULL,
  version_no       INT NOT NULL,
  change_summary   TEXT NOT NULL,
  old_terms        JSONB NOT NULL,
  new_terms        JSONB NOT NULL,
  status           TEXT NOT NULL DEFAULT 'PENDING_ACCEPTANCE' CHECK (status IN ('DRAFT','PENDING_ACCEPTANCE','ACCEPTED','REJECTED')),
  requested_by     TEXT NOT NULL,
  accepted_at      TIMESTAMPTZ NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS fact (
  id             BIGSERIAL PRIMARY KEY,
  instrument_id  BIGINT NOT NULL,
  fact_key       TEXT NOT NULL,
  fact_value     JSONB NOT NULL,
  source         TEXT NOT NULL,
  verified_by    TEXT NULL,
  recorded_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (instrument_id, fact_key)
);

CREATE TABLE IF NOT EXISTS data_quality_issue (
  id             BIGSERIAL PRIMARY KEY,
  run_id         BIGINT NULL,
  deal_no        TEXT NULL,
  issue_type     TEXT NOT NULL,
  severity       TEXT NOT NULL DEFAULT 'HIGH',
  detail         TEXT NOT NULL,
  raw_payload    JSONB NULL,
  status         TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','RESOLVED','WAIVED')),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS run_report (
  id                    BIGSERIAL PRIMARY KEY,
  run_id                BIGINT NULL,
  as_of                 DATE NOT NULL,
  source                TEXT NOT NULL,
  rows_received         INT NOT NULL DEFAULT 0,
  rows_loaded           INT NOT NULL DEFAULT 0,
  rows_quarantined      INT NOT NULL DEFAULT 0,
  rows_missing_in_sap   INT NOT NULL DEFAULT 0,
  duration_ms           INT NOT NULL DEFAULT 0,
  status                TEXT NOT NULL DEFAULT 'SUCCESS',
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS rule_result (
  id             BIGSERIAL PRIMARY KEY,
  deal_no        TEXT NOT NULL,
  rule_id        TEXT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('PASS','FAIL','WARN','HOLD','UNKNOWN')),
  message        TEXT NOT NULL,
  source         TEXT NOT NULL DEFAULT 'engine',
  run_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- DB-2 / SEC-12: Enforce append-only event_log (block UPDATE & DELETE)
CREATE OR REPLACE FUNCTION enforce_event_log_append_only()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'event_log is append-only: % operations are prohibited.', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_event_log_no_update ON event_log;
CREATE TRIGGER trg_event_log_no_update
  BEFORE UPDATE ON event_log
  FOR EACH ROW EXECUTE FUNCTION enforce_event_log_append_only();

DROP TRIGGER IF EXISTS trg_event_log_no_delete ON event_log;
CREATE TRIGGER trg_event_log_no_delete
  BEFORE DELETE ON event_log
  FOR EACH ROW EXECUTE FUNCTION enforce_event_log_append_only();

-- DB-3: Performance indexes
CREATE INDEX IF NOT EXISTS idx_instrument_status_end_bank
  ON instrument (status, end_date, bank_id);

CREATE INDEX IF NOT EXISTS idx_rule_result_deal_rule_run
  ON rule_result (deal_no, rule_id, run_at DESC);

CREATE INDEX IF NOT EXISTS idx_dq_issue_status_created
  ON data_quality_issue (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_run_report_as_of
  ON run_report (as_of DESC);

-- DB-5: Retention prune helper (keep latest N pipeline runs of stg_row & validation_result)
CREATE OR REPLACE FUNCTION prune_old_staging_runs(keep_runs INT DEFAULT 30)
RETURNS TABLE(stg_deleted BIGINT, validation_deleted BIGINT) AS $$
DECLARE
  v_cutoff_run_id BIGINT;
  v_stg BIGINT := 0;
  v_val BIGINT := 0;
BEGIN
  SELECT MIN(id) INTO v_cutoff_run_id
  FROM (SELECT id FROM pipeline_run ORDER BY id DESC LIMIT keep_runs) recent;

  IF v_cutoff_run_id IS NOT NULL THEN
    DELETE FROM stg_row WHERE run_id < v_cutoff_run_id;
    GET DIAGNOSTICS v_stg = ROW_COUNT;

    DELETE FROM validation_result WHERE run_id < v_cutoff_run_id;
    GET DIAGNOSTICS v_val = ROW_COUNT;
  END IF;

  RETURN QUERY SELECT v_stg, v_val;
END;
$$ LANGUAGE plpgsql;
