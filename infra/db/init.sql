-- LC & BG Reconciliation Control Tower — PostgreSQL 16 Schema
-- Complete DDL mirroring 04_DATA_MODEL.md (core + extended)

-- ===== Reference and settings =====
create table if not exists setting (
  key text primary key,
  value jsonb not null,
  description text,
  updated_by text,
  updated_at timestamptz default now()
);

create table if not exists code_map (
  id bigserial primary key,
  system text not null default 'S21',
  field text not null,              -- product_type | transaction_type | flow_type | update_type | doc_type
  code text not null,
  maps_to text not null,
  description text,
  unique (system, field, code)
);

create table if not exists app_user (
  id bigserial primary key,
  email text unique not null,
  name text not null,
  role text not null check (role in ('CFO','TREASURY_HEAD','TREASURY','FINANCE','BUSINESS','VIEWER','ADMIN')),
  is_finance_controller boolean default false,
  profit_centers text[] default '{}',
  active boolean default true
);

create table if not exists bank (
  id bigserial primary key,
  bp_no text unique,
  name text not null,
  short_code text not null,
  branch text, swift_bic text, ifsc text,
  rm_name text, rm_email text,
  source text, source_ref text, loaded_at timestamptz default now()
);

create table if not exists bank_alias (
  id bigserial primary key,
  bank_id bigint references bank(id),
  alias text not null unique
);

create table if not exists counterparty (
  id bigserial primary key,
  bp_no text unique,
  legal_name text not null,
  address text, city text, country text default 'IN',
  vendor_no text, customer_no text,
  is_government boolean default false,
  source text, source_ref text, loaded_at timestamptz default now()
);

create table if not exists facility_limit (
  id bigserial primary key,
  bank_id bigint references bank(id),
  limit_type text not null check (limit_type in ('TOTAL','LC','BG')),
  sanctioned_inr numeric(18,2) not null,
  interchangeable boolean default false,
  interchange_cap_inr numeric(18,2),
  margin_pct numeric(9,6),
  commission_rate numeric(9,6),
  min_commission_inr numeric(18,2),
  sblc_bucket text check (sblc_bucket in ('LC','BG')),
  commission_on_tolerance boolean default false,
  commission_billing_cycle text default 'QUARTERLY_ADVANCE',
  quarter_basis text default 'ISSUE_DATE' check (quarter_basis in ('ISSUE_DATE','CALENDAR')),
  temporary boolean default false,
  valid_from date, valid_to date,
  sanction_ref text,
  source text default 'PORTAL', updated_by text, loaded_at timestamptz default now(),
  unique (bank_id, limit_type, valid_from)
);

create table if not exists fx_rate (
  currency text not null,
  rate_date date not null,
  inr_per_unit numeric(18,6) not null,
  source text,
  primary key (currency, rate_date)
);

-- ===== Core instrument =====
create table if not exists instrument (
  id bigserial primary key,
  company_code text not null,
  deal_no text not null,
  kind text not null check (kind in ('IMPORT_LC','EXPORT_LC','INLAND_LC','SBLC','ISSUED_BG','RECEIVED_BG')),
  bg_type text check (bg_type in ('BID','PERFORMANCE','ADVANCE','RETENTION','WARRANTY','FINANCIAL','CUSTOMS','TAX_COURT','PAYMENT','SHIPPING','CREDIT','OTHER')),
  product_type text, transaction_type text,
  direction text not null check (direction in ('ISSUED','RECEIVED')),
  bank_id bigint references bank(id),
  confirming_bank_id bigint references bank(id),
  bank_ref_no text,
  counterparty_id bigint references counterparty(id),
  amount numeric(18,2) not null,
  original_amount numeric(18,2),
  currency text not null default 'INR',
  amount_inr numeric(18,2),
  tolerance_pct numeric(9,6) default 0,
  paid_amount_inr numeric(18,2) default 0,
  start_date date not null,
  end_date date not null,
  claim_expiry_date date,
  latest_shipment_date date, presentation_days int, usance_days int default 0,
  acceptance_date date, maturity_date date,
  cancellation_date date, release_date date,
  contract_end_date date,
  first_demand boolean,
  auto_renewal boolean default false,
  place_of_expiry text,
  place_of_expiry_tz text default 'Asia/Kolkata',
  conditions_text text,
  profit_center text, cost_center text, business text,
  owner_user_id bigint references app_user(id),
  margin_pct numeric(9,6), commission_rate numeric(9,6),
  margin_fd_no text,
  required_margin_inr numeric(18,2),
  -- Extended subtype/flag fields
  lc_payment_type text check (lc_payment_type in ('SIGHT','USANCE_ACCEPTANCE','DEFERRED_PAYMENT','NEGOTIATION','MIXED_PAYMENT','UPAS')),
  usance_base text check (usance_base in ('BL_DATE','INVOICE_DATE','ACCEPTANCE_DATE','SIGHT')),
  confirmed boolean default false,
  confirmation_fee_by text check (confirmation_fee_by in ('APPLICANT','BENEFICIARY')),
  revolving boolean default false,
  revolving_basis text check (revolving_basis in ('TIME','VALUE')),
  revolving_cumulative boolean,
  revolve_period_months int, revolve_count int, revolutions_used int default 0,
  transferable boolean default false,
  back_to_back boolean default false,
  red_clause boolean default false, green_clause boolean default false,
  incoterm text, eucp boolean default false,
  bg_structure text default 'DIRECT' check (bg_structure in ('DIRECT','COUNTER_GUARANTEE','CONSORTIUM','CO_ACCEPTANCE')),
  sblc_type text check (sblc_type in ('FINANCIAL','PERFORMANCE','COMMERCIAL','ADVANCE_PAYMENT','BID','INSURANCE','COUNTER','DIRECT_PAY')),
  conditional boolean default false,
  reducing boolean default false,
  partial_invocation_allowed boolean default true,
  claim_period_months int,
  renewal_period_months int, non_renewal_notice_days int, final_expiry_date date,
  e_bg boolean default false, nesl_ebg_id text,
  sfms_advised boolean default false, sfms_ref text,
  stamp_duty_state text, estamp_cert_no text,
  governing_rules text check (governing_rules in ('UCP600','URDG758','ISP98','INDIAN_LAW','OTHER')),
  format_ref text,
  cross_border boolean default false,
  invoked_paid_inr numeric(18,2) default 0,
  accepted_not_paid_inr numeric(18,2) default 0,
  utilised_inr numeric(18,2) default 0,
  legacy boolean default false,
  kind_override text, kind_override_reason text,
  closed_reason text check (closed_reason in ('NORMAL','REPLACED','REVERSED_IN_SAP','INVOKED_PAID','EXPIRED_UNUSED','CANCELLED_UNUSED')),
  -- derived nightly
  status text not null default 'REQUESTED',
  milestone text,
  version_no int not null default 1,
  days_to_end int, days_to_claim_expiry int, days_overdue int,
  commission_wasted_to_date numeric(18,2) default 0,
  closure_items_done int default 0, closure_items_total int default 0,
  data_issue boolean default false,
  source_missing boolean default false,
  source text not null, source_ref text, loaded_at timestamptz default now(),
  derived_at timestamptz,
  unique (company_code, deal_no)
);
create index if not exists idx_instrument_status on instrument (status);
create index if not exists idx_instrument_bank_kind on instrument (bank_id, kind);
create index if not exists idx_instrument_end_date on instrument (end_date);
create index if not exists idx_instrument_claim_expiry on instrument (claim_expiry_date);
create index if not exists idx_instrument_bank_ref on instrument (bank_ref_no);

create table if not exists instrument_version (
  id bigserial primary key,
  instrument_id bigint references instrument(id),
  version_no int not null,
  change_type text not null check (change_type in ('CREATE','AMEND','EXTEND','REDUCE','INCREASE','OTHER')),
  field text, old_value text, new_value text,
  effective_date date,
  approval_ref text,
  source text, source_ref text, loaded_at timestamptz default now()
);

create table if not exists flow (
  id bigserial primary key,
  instrument_id bigint references instrument(id),
  sap_flow_id text,
  flow_type text not null,
  category text not null check (category in ('NOMINAL','COMMISSION','GST','CHARGE','MARGIN','SETTLEMENT','DRAWDOWN','INVOCATION','REMAINING_CREDIT','STAMP_DUTY','OTHER')),
  update_type text,
  amount numeric(18,2) not null, currency text not null, amount_inr numeric(18,2),
  due_date date, period_from date, period_to date,
  posted boolean default false,
  source text, source_ref text, loaded_at timestamptz default now(),
  unique (instrument_id, sap_flow_id)
);

create table if not exists fi_posting (
  id bigserial primary key,
  instrument_id bigint references instrument(id),
  flow_id bigint references flow(id),
  fi_doc_no text not null, fiscal_year int not null, line_no int,
  gl_account text, amount numeric(18,2), currency text,
  tax_code text, posting_date date,
  reference_key text,                        -- INTERNAL ONLY
  profit_center text,
  source text, source_ref text, loaded_at timestamptz default now()
);

create table if not exists link (
  id bigserial primary key,
  instrument_id bigint references instrument(id),
  link_type text not null check (link_type in ('PO','SO','CONTRACT','TENDER','WBS','ADVANCE')),
  ref_no text not null,
  ref_value_inr numeric(18,2),
  ref_party text,
  unique (instrument_id, link_type, ref_no)
);

create table if not exists document (
  id bigserial primary key,
  instrument_id bigint references instrument(id),
  doc_type text not null check (doc_type in ('APPLICATION','ISSUE_ADVICE','BG_SCAN','LC_COPY','AMENDMENT_ADVICE','DOC_ARRIVAL_ADVICE','ACCEPTANCE_ADVICE','DISCREPANCY_NOTICE','CHARGE_ADVICE','DEMAND_LETTER','EXTEND_OR_PAY','RELEASE_LETTER','ORIGINAL_RETURNED','CANCELLATION_ADVICE','BANK_VERIFICATION','BILL_OF_ENTRY','CONTRACT','OTHER')),
  doc_date date,
  file_name text, file_path text, sha256 text, mime_type text, size_bytes bigint,
  uploaded_by bigint references app_user(id), uploaded_at timestamptz default now(),
  note text
);

create table if not exists custody_log (
  id bigserial primary key,
  instrument_id bigint references instrument(id),
  holder text not null,
  since date not null, note text, recorded_by bigint references app_user(id)
);

create table if not exists lc_discrepancy (
  id bigserial primary key,
  instrument_id bigint references instrument(id),
  presentation_no int, notice_date date,
  discrepancies text,
  decision text check (decision in ('PENDING','WAIVED','REJECTED')) default 'PENDING',
  decided_by bigint references app_user(id), decided_at timestamptz, reason text, charges_inr numeric(18,2)
);

create table if not exists lc_drawing (
  id bigserial primary key,
  instrument_id bigint references instrument(id),
  presentation_no int not null,
  presentation_date date, shipment_date date, bl_no text,
  amount numeric(18,2), currency text, amount_inr numeric(18,2),
  payment_type text check (payment_type in ('SIGHT','ACCEPTANCE','DEFERRED','NEGOTIATION','ADVANCE')),
  exam_deadline date,
  compliant boolean, discrepancy_id bigint references lc_discrepancy(id),
  accepted_date date, maturity_date date, paid_date date, paid_amount_inr numeric(18,2),
  boe_no text, boe_date date,
  realised_date date, shipping_bill_no text,
  fx_booking_rate numeric(18,6), fx_payment_rate numeric(18,6)
);

create table if not exists lc_transfer (
  id bigserial primary key,
  instrument_id bigint references instrument(id),
  second_beneficiary text not null, amount numeric(18,2), transfer_date date, note text
);

create table if not exists instrument_relation (
  id bigserial primary key,
  from_instrument_id bigint references instrument(id),
  to_instrument_id bigint references instrument(id),
  relation text not null check (relation in ('BACK_TO_BACK','COUNTER_GUARANTEE_OF','REPLACED_BY','BID_TO_PERFORMANCE','SAME_DEAL')),
  unique (from_instrument_id, to_instrument_id, relation)
);

create table if not exists bg_reduction_schedule (
  id bigserial primary key,
  instrument_id bigint references instrument(id),
  due_date date, milestone text, new_amount numeric(18,2) not null,
  applied_version_no int, status text default 'PLANNED' check (status in ('PLANNED','APPLIED','MISSED'))
);

create table if not exists bg_share (
  id bigserial primary key,
  instrument_id bigint references instrument(id),
  bank_id bigint references bank(id), share_pct numeric(9,6), share_amount numeric(18,2),
  bank_ref_no text
);

create table if not exists charge_tariff (
  id bigserial primary key,
  bank_id bigint references bank(id),
  instrument_kind text, charge_type text not null,
  basis text check (basis in ('PCT_PA','PCT_FLAT','FLAT','PER_QUARTER_OR_PART')),
  rate numeric(9,6), flat_inr numeric(18,2), min_inr numeric(18,2), max_inr numeric(18,2),
  rate_slab jsonb, valid_from date, valid_to date
);

create table if not exists stamp_duty_rule (
  id bigserial primary key,
  state text not null, instrument_kind text,
  pct numeric(9,6), min_inr numeric(18,2), max_inr numeric(18,2), flat_inr numeric(18,2),
  valid_from date, note text
);

create table if not exists holiday_calendar (
  country text not null, holiday_date date not null, name text,
  bank_holiday boolean default true, primary key (country, holiday_date)
);

create table if not exists daily_exposure_snapshot (
  as_of date not null, bank_id bigint references bank(id), kind text,
  exposure_inr numeric(18,2), count int, primary key (as_of, bank_id, kind)
);

-- ===== Bank statements and reconciliation =====
create table if not exists bank_statement (
  id bigserial primary key,
  bank_id bigint references bank(id),
  statement_date date not null,
  file_name text, sha256 text,
  uploaded_by bigint references app_user(id), uploaded_at timestamptz default now(),
  limit_sanctioned_inr numeric(18,2), limit_used_inr numeric(18,2),
  status text default 'UPLOADED' check (status in ('UPLOADED','PARSED','RECONCILED','FAILED'))
);

create table if not exists bank_statement_line (
  id bigserial primary key,
  statement_id bigint references bank_statement(id),
  bank_ref_no text, instrument_type text, counterparty_name text,
  amount numeric(18,2), currency text,
  issue_date date, expiry_date date, claim_expiry_date date,
  status text,
  charges_period_inr numeric(18,2), margin_held_inr numeric(18,2),
  matched_instrument_id bigint references instrument(id),
  match_method text
);

create table if not exists recon_break (
  id bigserial primary key,
  check_id text not null check (check_id in ('R1','R2','R3','R4','R5','R6')),
  break_type text not null,
  instrument_id bigint references instrument(id),
  bank_id bigint references bank(id),
  statement_line_id bigint references bank_statement_line(id),
  field text, sap_value text, bank_value text, diff_inr numeric(18,2),
  owner_user_id bigint references app_user(id),
  status text not null default 'OPEN' check (status in ('OPEN','IN_PROGRESS','RESOLVED','ACCEPTED')),
  opened_at timestamptz default now(), closed_at timestamptz,
  last_seen_run_id bigint,
  note text, accepted_reason text
);
create index if not exists idx_recon_break_status_bank on recon_break (status, bank_id);

create table if not exists period_signoff (
  id bigserial primary key,
  period text not null,
  bank_id bigint references bank(id),
  tm_total_inr numeric(18,2), fi_total_inr numeric(18,2), bank_total_inr numeric(18,2),
  open_breaks int,
  signed_by bigint references app_user(id), signed_at timestamptz default now(),
  snapshot jsonb
);

-- ===== Alerts, closure, money released =====
create table if not exists alert (
  id bigserial primary key,
  rule_id text not null,
  instrument_id bigint references instrument(id),
  break_id bigint references recon_break(id),
  bank_id bigint references bank(id),
  severity text not null check (severity in ('LOW','MEDIUM','HIGH','CRITICAL')),
  title text not null, detail text,
  due_date date, days_to_due int,
  owner_user_id bigint references app_user(id),
  recommended_action text,
  status text not null default 'OPEN' check (status in ('OPEN','ACKNOWLEDGED','ACTIONED','RESOLVED')),
  decision text, decision_note text, decided_by bigint references app_user(id), decided_at timestamptz,
  opened_at timestamptz default now(), resolved_at timestamptz,
  last_notified_at timestamptz
);
create unique index if not exists alert_one_live
  on alert (rule_id, coalesce(instrument_id,0), coalesce(break_id,0), coalesce(bank_id,0))
  where status in ('OPEN','ACKNOWLEDGED','ACTIONED');

create table if not exists closure_check (
  id bigserial primary key,
  instrument_id bigint references instrument(id),
  item_code text not null,
  item_label text not null,
  done boolean default false,
  auto boolean default false,
  evidence_document_id bigint references document(id),
  done_by bigint references app_user(id), done_at timestamptz,
  unique (instrument_id, item_code)
);

create table if not exists money_released (
  id bigserial primary key,
  instrument_id bigint references instrument(id) unique,
  bank_id bigint references bank(id),
  closed_on date not null,
  limit_freed_inr numeric(18,2), margin_released_inr numeric(18,2), yearly_commission_avoided_inr numeric(18,2)
);

create table if not exists limit_snapshot (
  id bigserial primary key,
  as_of date not null,
  bank_id bigint references bank(id),
  limit_type text not null,
  sanctioned_inr numeric(18,2), used_inr numeric(18,2), headroom_inr numeric(18,2), utilisation_pct numeric(7,2),
  unique (as_of, bank_id, limit_type)
);

-- ===== Pipeline, validation, staging, audit =====
create table if not exists pipeline_run (
  id bigserial primary key,
  started_at timestamptz default now(), finished_at timestamptz,
  as_of date not null, source_mode text not null,
  status text not null default 'RUNNING' check (status in ('RUNNING','SUCCESS','FAILED','PARTIAL')),
  stats jsonb, error text
);

create table if not exists stg_row (
  id bigserial primary key,
  run_id bigint references pipeline_run(id),
  entity text not null,
  source_ref text, payload jsonb not null
);

create table if not exists validation_result (
  id bigserial primary key,
  run_id bigint references pipeline_run(id),
  instrument_id bigint references instrument(id),
  rule_id text not null, severity text not null check (severity in ('BLOCKING','WARNING')),
  message text, created_at timestamptz default now()
);

create table if not exists event_log (
  id bigserial primary key,
  occurred_at timestamptz default now(),
  actor_type text not null check (actor_type in ('USER','PIPELINE','AGENT','SYSTEM')),
  actor_id text,
  instrument_id bigint,
  entity text, entity_id text,
  event_type text not null,
  before jsonb, after jsonb
);

-- Prevent accidental update/delete on append-only audit log
create or replace function prevent_event_log_mutation() returns trigger as $$
begin
  raise exception 'event_log is append-only; UPDATE/DELETE is forbidden';
end;
$$ language plpgsql;

drop trigger if exists trg_event_log_immutable on event_log;
create trigger trg_event_log_immutable
  before update or delete on event_log
  for each row execute function prevent_event_log_mutation();

-- ===== Agents (phase 3) =====
create table if not exists agent_proposal (
  id bigserial primary key,
  agent text not null,
  instrument_id bigint references instrument(id),
  proposal_type text not null,
  payload jsonb not null,
  confidence numeric(5,4),
  guardrail_result jsonb,
  status text not null default 'PENDING' check (status in ('PENDING','APPROVED','REJECTED','APPLIED','BLOCKED')),
  reviewed_by bigint references app_user(id), reviewed_at timestamptz, review_note text,
  created_at timestamptz default now()
);
