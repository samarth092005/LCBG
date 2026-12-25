"""SQLAlchemy 2.0 ORM models mirroring infra/db/init.sql (PostgreSQL 16 + SQLite test compat)."""

from __future__ import annotations

from datetime import date, datetime, timezone
from decimal import Decimal
from typing import Any, Dict, List, Optional

from sqlalchemy import (
    BigInteger,
    Boolean,
    Date,
    DateTime,
    ForeignKey,
    Integer,
    JSON,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import ARRAY as PG_ARRAY, JSONB as PG_JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column
from sqlalchemy.types import TypeDecorator

# Dialect-portable types: PostgreSQL uses JSONB / text[]; SQLite uses JSON / JSON-encoded text.
JSONType = JSON().with_variant(PG_JSONB(), "postgresql")


class StringList(TypeDecorator):
    """Stores list[str] as PostgreSQL text[] or JSON array on SQLite."""

    impl = JSON
    cache_ok = True

    def load_dialect_impl(self, dialect):
        if dialect.name == "postgresql":
            return dialect.type_descriptor(PG_ARRAY(Text))
        return dialect.type_descriptor(JSON())

    def process_bind_param(self, value, dialect):
        return list(value) if value is not None else []

    def process_result_value(self, value, dialect):
        return list(value) if value is not None else []


# Primary key integer type: BigInteger on Postgres, Integer on SQLite (required for AUTOINCREMENT).
PKInt = BigInteger().with_variant(Integer(), "sqlite")


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Base(DeclarativeBase):
    pass


# ===== Reference and settings =====

class Setting(Base):
    __tablename__ = "setting"
    key: Mapped[str] = mapped_column(Text, primary_key=True)
    value: Mapped[Any] = mapped_column(JSONType, nullable=False)
    description: Mapped[Optional[str]] = mapped_column(Text)
    updated_by: Mapped[Optional[str]] = mapped_column(Text)
    updated_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), default=_utcnow)


class CodeMap(Base):
    __tablename__ = "code_map"
    __table_args__ = (UniqueConstraint("system", "field", "code", name="uq_code_map_sfc"),)
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    system: Mapped[str] = mapped_column(Text, nullable=False, default="S21")
    field: Mapped[str] = mapped_column(Text, nullable=False)
    code: Mapped[str] = mapped_column(Text, nullable=False)
    maps_to: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[Optional[str]] = mapped_column(Text)


class AppUser(Base):
    __tablename__ = "app_user"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    email: Mapped[str] = mapped_column(Text, unique=True, nullable=False)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    role: Mapped[str] = mapped_column(Text, nullable=False)
    is_finance_controller: Mapped[bool] = mapped_column(Boolean, default=False)
    profit_centers: Mapped[List[str]] = mapped_column(StringList, default=list)
    active: Mapped[bool] = mapped_column(Boolean, default=True)


class Bank(Base):
    __tablename__ = "bank"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    bp_no: Mapped[Optional[str]] = mapped_column(Text, unique=True)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    short_code: Mapped[str] = mapped_column(Text, nullable=False)
    branch: Mapped[Optional[str]] = mapped_column(Text)
    swift_bic: Mapped[Optional[str]] = mapped_column(Text)
    ifsc: Mapped[Optional[str]] = mapped_column(Text)
    rm_name: Mapped[Optional[str]] = mapped_column(Text)
    rm_email: Mapped[Optional[str]] = mapped_column(Text)
    source: Mapped[Optional[str]] = mapped_column(Text)
    source_ref: Mapped[Optional[str]] = mapped_column(Text)
    loaded_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), default=_utcnow)


class BankAlias(Base):
    __tablename__ = "bank_alias"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    bank_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("bank.id"))
    alias: Mapped[str] = mapped_column(Text, unique=True, nullable=False)


class Counterparty(Base):
    __tablename__ = "counterparty"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    bp_no: Mapped[Optional[str]] = mapped_column(Text, unique=True)
    legal_name: Mapped[str] = mapped_column(Text, nullable=False)
    address: Mapped[Optional[str]] = mapped_column(Text)
    city: Mapped[Optional[str]] = mapped_column(Text)
    country: Mapped[Optional[str]] = mapped_column(Text, default="IN")
    vendor_no: Mapped[Optional[str]] = mapped_column(Text)
    customer_no: Mapped[Optional[str]] = mapped_column(Text)
    is_government: Mapped[bool] = mapped_column(Boolean, default=False)
    source: Mapped[Optional[str]] = mapped_column(Text)
    source_ref: Mapped[Optional[str]] = mapped_column(Text)
    loaded_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), default=_utcnow)


class FacilityLimit(Base):
    __tablename__ = "facility_limit"
    __table_args__ = (UniqueConstraint("bank_id", "limit_type", "valid_from", name="uq_facility_limit_btv"),)
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    bank_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("bank.id"))
    limit_type: Mapped[str] = mapped_column(Text, nullable=False)
    sanctioned_inr: Mapped[Decimal] = mapped_column(Numeric(18, 2), nullable=False)
    interchangeable: Mapped[bool] = mapped_column(Boolean, default=False)
    interchange_cap_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    margin_pct: Mapped[Optional[Decimal]] = mapped_column(Numeric(9, 6))
    commission_rate: Mapped[Optional[Decimal]] = mapped_column(Numeric(9, 6))
    min_commission_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    sblc_bucket: Mapped[Optional[str]] = mapped_column(Text)
    commission_on_tolerance: Mapped[bool] = mapped_column(Boolean, default=False)
    commission_billing_cycle: Mapped[Optional[str]] = mapped_column(Text, default="QUARTERLY_ADVANCE")
    quarter_basis: Mapped[Optional[str]] = mapped_column(Text, default="ISSUE_DATE")
    temporary: Mapped[bool] = mapped_column(Boolean, default=False)
    valid_from: Mapped[Optional[date]] = mapped_column(Date)
    valid_to: Mapped[Optional[date]] = mapped_column(Date)
    sanction_ref: Mapped[Optional[str]] = mapped_column(Text)
    source: Mapped[Optional[str]] = mapped_column(Text, default="PORTAL")
    updated_by: Mapped[Optional[str]] = mapped_column(Text)
    loaded_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), default=_utcnow)


class FxRate(Base):
    __tablename__ = "fx_rate"
    currency: Mapped[str] = mapped_column(Text, primary_key=True)
    rate_date: Mapped[date] = mapped_column(Date, primary_key=True)
    inr_per_unit: Mapped[Decimal] = mapped_column(Numeric(18, 6), nullable=False)
    source: Mapped[Optional[str]] = mapped_column(Text)


# ===== Core instrument =====

class Instrument(Base):
    __tablename__ = "instrument"
    __table_args__ = (UniqueConstraint("company_code", "deal_no", name="uq_instrument_cc_deal"),)
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    company_code: Mapped[str] = mapped_column(Text, nullable=False)
    deal_no: Mapped[str] = mapped_column(Text, nullable=False)
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    bg_type: Mapped[Optional[str]] = mapped_column(Text)
    product_type: Mapped[Optional[str]] = mapped_column(Text)
    transaction_type: Mapped[Optional[str]] = mapped_column(Text)
    direction: Mapped[str] = mapped_column(Text, nullable=False)
    bank_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("bank.id"))
    confirming_bank_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("bank.id"))
    bank_ref_no: Mapped[Optional[str]] = mapped_column(Text)
    counterparty_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("counterparty.id"))
    amount: Mapped[Decimal] = mapped_column(Numeric(18, 2), nullable=False)
    original_amount: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    currency: Mapped[str] = mapped_column(Text, nullable=False, default="INR")
    amount_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    tolerance_pct: Mapped[Optional[Decimal]] = mapped_column(Numeric(9, 6), default=Decimal("0"))
    paid_amount_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2), default=Decimal("0"))
    start_date: Mapped[date] = mapped_column(Date, nullable=False)
    end_date: Mapped[date] = mapped_column(Date, nullable=False)
    claim_expiry_date: Mapped[Optional[date]] = mapped_column(Date)
    latest_shipment_date: Mapped[Optional[date]] = mapped_column(Date)
    presentation_days: Mapped[Optional[int]] = mapped_column(Integer)
    usance_days: Mapped[Optional[int]] = mapped_column(Integer, default=0)
    acceptance_date: Mapped[Optional[date]] = mapped_column(Date)
    maturity_date: Mapped[Optional[date]] = mapped_column(Date)
    cancellation_date: Mapped[Optional[date]] = mapped_column(Date)
    release_date: Mapped[Optional[date]] = mapped_column(Date)
    contract_end_date: Mapped[Optional[date]] = mapped_column(Date)
    first_demand: Mapped[Optional[bool]] = mapped_column(Boolean)
    auto_renewal: Mapped[bool] = mapped_column(Boolean, default=False)
    place_of_expiry: Mapped[Optional[str]] = mapped_column(Text)
    place_of_expiry_tz: Mapped[Optional[str]] = mapped_column(Text, default="Asia/Kolkata")
    conditions_text: Mapped[Optional[str]] = mapped_column(Text)
    profit_center: Mapped[Optional[str]] = mapped_column(Text)
    cost_center: Mapped[Optional[str]] = mapped_column(Text)
    business: Mapped[Optional[str]] = mapped_column(Text)
    owner_user_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("app_user.id"))
    margin_pct: Mapped[Optional[Decimal]] = mapped_column(Numeric(9, 6))
    commission_rate: Mapped[Optional[Decimal]] = mapped_column(Numeric(9, 6))
    margin_fd_no: Mapped[Optional[str]] = mapped_column(Text)
    required_margin_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    # Extended subtype/flag fields
    lc_payment_type: Mapped[Optional[str]] = mapped_column(Text)
    usance_base: Mapped[Optional[str]] = mapped_column(Text)
    confirmed: Mapped[bool] = mapped_column(Boolean, default=False)
    confirmation_fee_by: Mapped[Optional[str]] = mapped_column(Text)
    revolving: Mapped[bool] = mapped_column(Boolean, default=False)
    revolving_basis: Mapped[Optional[str]] = mapped_column(Text)
    revolving_cumulative: Mapped[Optional[bool]] = mapped_column(Boolean)
    revolve_period_months: Mapped[Optional[int]] = mapped_column(Integer)
    revolve_count: Mapped[Optional[int]] = mapped_column(Integer)
    revolutions_used: Mapped[int] = mapped_column(Integer, default=0)
    transferable: Mapped[bool] = mapped_column(Boolean, default=False)
    back_to_back: Mapped[bool] = mapped_column(Boolean, default=False)
    red_clause: Mapped[bool] = mapped_column(Boolean, default=False)
    green_clause: Mapped[bool] = mapped_column(Boolean, default=False)
    incoterm: Mapped[Optional[str]] = mapped_column(Text)
    eucp: Mapped[bool] = mapped_column(Boolean, default=False)
    bg_structure: Mapped[Optional[str]] = mapped_column(Text, default="DIRECT")
    sblc_type: Mapped[Optional[str]] = mapped_column(Text)
    conditional: Mapped[bool] = mapped_column(Boolean, default=False)
    reducing: Mapped[bool] = mapped_column(Boolean, default=False)
    partial_invocation_allowed: Mapped[bool] = mapped_column(Boolean, default=True)
    claim_period_months: Mapped[Optional[int]] = mapped_column(Integer)
    renewal_period_months: Mapped[Optional[int]] = mapped_column(Integer)
    non_renewal_notice_days: Mapped[Optional[int]] = mapped_column(Integer)
    final_expiry_date: Mapped[Optional[date]] = mapped_column(Date)
    e_bg: Mapped[bool] = mapped_column(Boolean, default=False)
    nesl_ebg_id: Mapped[Optional[str]] = mapped_column(Text)
    sfms_advised: Mapped[bool] = mapped_column(Boolean, default=False)
    sfms_ref: Mapped[Optional[str]] = mapped_column(Text)
    stamp_duty_state: Mapped[Optional[str]] = mapped_column(Text)
    estamp_cert_no: Mapped[Optional[str]] = mapped_column(Text)
    governing_rules: Mapped[Optional[str]] = mapped_column(Text)
    format_ref: Mapped[Optional[str]] = mapped_column(Text)
    cross_border: Mapped[bool] = mapped_column(Boolean, default=False)
    invoked_paid_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2), default=Decimal("0"))
    accepted_not_paid_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2), default=Decimal("0"))
    utilised_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2), default=Decimal("0"))
    legacy: Mapped[bool] = mapped_column(Boolean, default=False)
    kind_override: Mapped[Optional[str]] = mapped_column(Text)
    kind_override_reason: Mapped[Optional[str]] = mapped_column(Text)
    closed_reason: Mapped[Optional[str]] = mapped_column(Text)
    created_by: Mapped[Optional[str]] = mapped_column(Text)
    checked_by: Mapped[Optional[str]] = mapped_column(Text)
    activity_status: Mapped[Optional[str]] = mapped_column(Text)
    # derived nightly
    status: Mapped[str] = mapped_column(Text, nullable=False, default="REQUESTED")
    milestone: Mapped[Optional[str]] = mapped_column(Text)
    version_no: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    days_to_end: Mapped[Optional[int]] = mapped_column(Integer)
    days_to_claim_expiry: Mapped[Optional[int]] = mapped_column(Integer)
    days_overdue: Mapped[Optional[int]] = mapped_column(Integer)
    commission_wasted_to_date: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2), default=Decimal("0"))
    closure_items_done: Mapped[int] = mapped_column(Integer, default=0)
    closure_items_total: Mapped[int] = mapped_column(Integer, default=0)
    data_issue: Mapped[bool] = mapped_column(Boolean, default=False)
    source_missing: Mapped[bool] = mapped_column(Boolean, default=False)
    source: Mapped[str] = mapped_column(Text, nullable=False)
    source_ref: Mapped[Optional[str]] = mapped_column(Text)
    loaded_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), default=_utcnow)
    derived_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))


class InstrumentMilestone(Base):
    __tablename__ = "instrument_milestone"
    __table_args__ = (UniqueConstraint("instrument_id", "milestone_id", name="uq_inst_milestone"),)
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    instrument_id: Mapped[int] = mapped_column(PKInt, ForeignKey("instrument.id"), nullable=False)
    milestone_id: Mapped[str] = mapped_column(Text, nullable=False)
    label: Mapped[str] = mapped_column(Text, nullable=False)
    track: Mapped[str] = mapped_column(Text, nullable=False, default="MAIN")  # MAIN | EVENT
    reached: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    reached_on: Mapped[Optional[date]] = mapped_column(Date)
    evidence_type: Mapped[Optional[str]] = mapped_column(Text)
    evidence_ref: Mapped[Optional[str]] = mapped_column(Text)
    source: Mapped[Optional[str]] = mapped_column(Text)
    out_of_order: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    updated_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), default=_utcnow)


class FlowStep(Base):
    __tablename__ = "flow_step"
    __table_args__ = (UniqueConstraint("instrument_id", "step_id", name="uq_flow_step_inst"),)
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    instrument_id: Mapped[int] = mapped_column(PKInt, ForeignKey("instrument.id"), nullable=False)
    step_id: Mapped[str] = mapped_column(Text, nullable=False)
    label: Mapped[str] = mapped_column(Text, nullable=False)
    lane: Mapped[str] = mapped_column(Text, nullable=False)
    track: Mapped[str] = mapped_column(Text, nullable=False, default="MAIN")  # MAIN | EVENT
    step_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    step_type: Mapped[str] = mapped_column(Text, nullable=False, default="AUTO")  # AUTO | CONFIRM | AUTO_DOC
    requires_checker: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    state: Mapped[str] = mapped_column(Text, nullable=False, default="NOT_STARTED")
    waiting_on_party: Mapped[Optional[str]] = mapped_column(Text)
    waiting_on_detail: Mapped[Optional[str]] = mapped_column(Text)
    due_date: Mapped[Optional[date]] = mapped_column(Date)
    reached_on: Mapped[Optional[date]] = mapped_column(Date)
    evidence_ids: Mapped[Optional[Any]] = mapped_column(JSONType)
    checks_json: Mapped[Optional[Any]] = mapped_column(JSONType)
    override_by: Mapped[Optional[str]] = mapped_column(Text)
    override_reason: Mapped[Optional[str]] = mapped_column(Text)
    updated_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), default=_utcnow)


class RequiredDocument(Base):
    __tablename__ = "required_document"
    __table_args__ = (UniqueConstraint("instrument_id", "doc_type", name="uq_req_doc_inst_type"),)
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    instrument_id: Mapped[int] = mapped_column(PKInt, ForeignKey("instrument.id"), nullable=False)
    doc_type: Mapped[str] = mapped_column(Text, nullable=False)
    label: Mapped[str] = mapped_column(Text, nullable=False)
    copies: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    due_date: Mapped[Optional[date]] = mapped_column(Date)
    state: Mapped[str] = mapped_column(Text, nullable=False, default="REQUIRED")  # REQUIRED|DUE|RECEIVED|VERIFIED|REJECTED|WAIVED
    document_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("document.id"))
    reject_reason: Mapped[Optional[str]] = mapped_column(Text)
    updated_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), default=_utcnow)


class PartyCheck(Base):
    __tablename__ = "party_check"
    __table_args__ = (UniqueConstraint("instrument_id", "step_id", "code", name="uq_party_check_inst_step_code"),)
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    instrument_id: Mapped[int] = mapped_column(PKInt, ForeignKey("instrument.id"), nullable=False)
    step_id: Mapped[str] = mapped_column(Text, nullable=False)
    code: Mapped[str] = mapped_column(Text, nullable=False)
    party: Mapped[str] = mapped_column(Text, nullable=False)  # BANK | BUYER | SELLER | APPLICANT | BENEFICIARY
    label: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(Text, nullable=False, default="UNKNOWN")  # PASS | FAIL | WARN | UNKNOWN
    detail: Mapped[Optional[str]] = mapped_column(Text)
    as_of: Mapped[Optional[date]] = mapped_column(Date)
    override_by: Mapped[Optional[str]] = mapped_column(Text)
    override_reason: Mapped[Optional[str]] = mapped_column(Text)
    updated_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), default=_utcnow)


class InstrumentVersion(Base):
    __tablename__ = "instrument_version"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    instrument_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("instrument.id"))
    version_no: Mapped[int] = mapped_column(Integer, nullable=False)
    change_type: Mapped[str] = mapped_column(Text, nullable=False)
    field: Mapped[Optional[str]] = mapped_column(Text)
    old_value: Mapped[Optional[str]] = mapped_column(Text)
    new_value: Mapped[Optional[str]] = mapped_column(Text)
    effective_date: Mapped[Optional[date]] = mapped_column(Date)
    approval_ref: Mapped[Optional[str]] = mapped_column(Text)
    source: Mapped[Optional[str]] = mapped_column(Text)
    source_ref: Mapped[Optional[str]] = mapped_column(Text)
    loaded_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), default=_utcnow)


class Flow(Base):
    __tablename__ = "flow"
    __table_args__ = (UniqueConstraint("instrument_id", "sap_flow_id", name="uq_flow_inst_sap"),)
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    instrument_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("instrument.id"))
    sap_flow_id: Mapped[Optional[str]] = mapped_column(Text)
    flow_type: Mapped[str] = mapped_column(Text, nullable=False)
    category: Mapped[str] = mapped_column(Text, nullable=False)
    update_type: Mapped[Optional[str]] = mapped_column(Text)
    amount: Mapped[Decimal] = mapped_column(Numeric(18, 2), nullable=False)
    currency: Mapped[str] = mapped_column(Text, nullable=False)
    amount_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    due_date: Mapped[Optional[date]] = mapped_column(Date)
    period_from: Mapped[Optional[date]] = mapped_column(Date)
    period_to: Mapped[Optional[date]] = mapped_column(Date)
    posted: Mapped[bool] = mapped_column(Boolean, default=False)
    source: Mapped[Optional[str]] = mapped_column(Text)
    source_ref: Mapped[Optional[str]] = mapped_column(Text)
    loaded_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), default=_utcnow)


class FiPosting(Base):
    __tablename__ = "fi_posting"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    instrument_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("instrument.id"))
    flow_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("flow.id"))
    fi_doc_no: Mapped[str] = mapped_column(Text, nullable=False)
    fiscal_year: Mapped[int] = mapped_column(Integer, nullable=False)
    line_no: Mapped[Optional[int]] = mapped_column(Integer)
    gl_account: Mapped[Optional[str]] = mapped_column(Text)
    amount: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    currency: Mapped[Optional[str]] = mapped_column(Text)
    tax_code: Mapped[Optional[str]] = mapped_column(Text)
    posting_date: Mapped[Optional[date]] = mapped_column(Date)
    reference_key: Mapped[Optional[str]] = mapped_column(Text)
    profit_center: Mapped[Optional[str]] = mapped_column(Text)
    source: Mapped[Optional[str]] = mapped_column(Text)
    source_ref: Mapped[Optional[str]] = mapped_column(Text)
    loaded_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), default=_utcnow)


class Link(Base):
    __tablename__ = "link"
    __table_args__ = (UniqueConstraint("instrument_id", "link_type", "ref_no", name="uq_link_inst_type_ref"),)
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    instrument_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("instrument.id"))
    link_type: Mapped[str] = mapped_column(Text, nullable=False)
    ref_no: Mapped[str] = mapped_column(Text, nullable=False)
    ref_value_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    ref_party: Mapped[Optional[str]] = mapped_column(Text)


class Document(Base):
    __tablename__ = "document"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    instrument_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("instrument.id"))
    doc_type: Mapped[str] = mapped_column(Text, nullable=False)
    doc_date: Mapped[Optional[date]] = mapped_column(Date)
    file_name: Mapped[Optional[str]] = mapped_column(Text)
    file_path: Mapped[Optional[str]] = mapped_column(Text)
    sha256: Mapped[Optional[str]] = mapped_column(Text)
    mime_type: Mapped[Optional[str]] = mapped_column(Text)
    size_bytes: Mapped[Optional[int]] = mapped_column(BigInteger)
    uploaded_by: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("app_user.id"))
    uploaded_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), default=_utcnow)
    note: Mapped[Optional[str]] = mapped_column(Text)
    fields_json: Mapped[Optional[Any]] = mapped_column(JSONType)
    state: Mapped[str] = mapped_column(Text, nullable=False, default="RECEIVED")  # RECEIVED | VERIFIED | REJECTED | WAIVED
    verified_by: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("app_user.id"))
    verified_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))
    reject_reason: Mapped[Optional[str]] = mapped_column(Text)


class CustodyLog(Base):
    __tablename__ = "custody_log"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    instrument_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("instrument.id"))
    holder: Mapped[str] = mapped_column(Text, nullable=False)
    since: Mapped[date] = mapped_column(Date, nullable=False)
    note: Mapped[Optional[str]] = mapped_column(Text)
    recorded_by: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("app_user.id"))


class LcDiscrepancy(Base):
    __tablename__ = "lc_discrepancy"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    instrument_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("instrument.id"))
    presentation_no: Mapped[Optional[int]] = mapped_column(Integer)
    notice_date: Mapped[Optional[date]] = mapped_column(Date)
    discrepancies: Mapped[Optional[str]] = mapped_column(Text)
    decision: Mapped[Optional[str]] = mapped_column(Text, default="PENDING")
    decided_by: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("app_user.id"))
    decided_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))
    reason: Mapped[Optional[str]] = mapped_column(Text)
    charges_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))


class LcDrawing(Base):
    __tablename__ = "lc_drawing"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    instrument_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("instrument.id"))
    presentation_no: Mapped[int] = mapped_column(Integer, nullable=False)
    presentation_date: Mapped[Optional[date]] = mapped_column(Date)
    shipment_date: Mapped[Optional[date]] = mapped_column(Date)
    bl_no: Mapped[Optional[str]] = mapped_column(Text)
    amount: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    currency: Mapped[Optional[str]] = mapped_column(Text)
    amount_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    payment_type: Mapped[Optional[str]] = mapped_column(Text)
    exam_deadline: Mapped[Optional[date]] = mapped_column(Date)
    compliant: Mapped[Optional[bool]] = mapped_column(Boolean)
    discrepancy_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("lc_discrepancy.id"))
    accepted_date: Mapped[Optional[date]] = mapped_column(Date)
    maturity_date: Mapped[Optional[date]] = mapped_column(Date)
    paid_date: Mapped[Optional[date]] = mapped_column(Date)
    paid_amount_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    boe_no: Mapped[Optional[str]] = mapped_column(Text)
    boe_date: Mapped[Optional[date]] = mapped_column(Date)
    realised_date: Mapped[Optional[date]] = mapped_column(Date)
    shipping_bill_no: Mapped[Optional[str]] = mapped_column(Text)
    fx_booking_rate: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 6))
    fx_payment_rate: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 6))


class LcTransfer(Base):
    __tablename__ = "lc_transfer"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    instrument_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("instrument.id"))
    second_beneficiary: Mapped[str] = mapped_column(Text, nullable=False)
    amount: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    transfer_date: Mapped[Optional[date]] = mapped_column(Date)
    note: Mapped[Optional[str]] = mapped_column(Text)


class InstrumentRelation(Base):
    __tablename__ = "instrument_relation"
    __table_args__ = (UniqueConstraint("from_instrument_id", "to_instrument_id", "relation", name="uq_inst_rel"),)
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    from_instrument_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("instrument.id"))
    to_instrument_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("instrument.id"))
    relation: Mapped[str] = mapped_column(Text, nullable=False)


class BgReductionSchedule(Base):
    __tablename__ = "bg_reduction_schedule"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    instrument_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("instrument.id"))
    due_date: Mapped[Optional[date]] = mapped_column(Date)
    milestone: Mapped[Optional[str]] = mapped_column(Text)
    new_amount: Mapped[Decimal] = mapped_column(Numeric(18, 2), nullable=False)
    applied_version_no: Mapped[Optional[int]] = mapped_column(Integer)
    status: Mapped[Optional[str]] = mapped_column(Text, default="PLANNED")


class BgShare(Base):
    __tablename__ = "bg_share"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    instrument_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("instrument.id"))
    bank_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("bank.id"))
    share_pct: Mapped[Optional[Decimal]] = mapped_column(Numeric(9, 6))
    share_amount: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    bank_ref_no: Mapped[Optional[str]] = mapped_column(Text)


class ChargeTariff(Base):
    __tablename__ = "charge_tariff"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    bank_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("bank.id"))
    instrument_kind: Mapped[Optional[str]] = mapped_column(Text)
    charge_type: Mapped[str] = mapped_column(Text, nullable=False)
    basis: Mapped[Optional[str]] = mapped_column(Text)
    rate: Mapped[Optional[Decimal]] = mapped_column(Numeric(9, 6))
    flat_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    min_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    max_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    rate_slab: Mapped[Optional[Any]] = mapped_column(JSONType)
    valid_from: Mapped[Optional[date]] = mapped_column(Date)
    valid_to: Mapped[Optional[date]] = mapped_column(Date)


class StampDutyRule(Base):
    __tablename__ = "stamp_duty_rule"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    state: Mapped[str] = mapped_column(Text, nullable=False)
    instrument_kind: Mapped[Optional[str]] = mapped_column(Text)
    pct: Mapped[Optional[Decimal]] = mapped_column(Numeric(9, 6))
    min_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    max_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    flat_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    valid_from: Mapped[Optional[date]] = mapped_column(Date)
    note: Mapped[Optional[str]] = mapped_column(Text)


class HolidayCalendar(Base):
    __tablename__ = "holiday_calendar"
    country: Mapped[str] = mapped_column(Text, primary_key=True)
    holiday_date: Mapped[date] = mapped_column(Date, primary_key=True)
    name: Mapped[Optional[str]] = mapped_column(Text)
    bank_holiday: Mapped[bool] = mapped_column(Boolean, default=True)


class DailyExposureSnapshot(Base):
    __tablename__ = "daily_exposure_snapshot"
    as_of: Mapped[date] = mapped_column(Date, primary_key=True)
    bank_id: Mapped[int] = mapped_column(PKInt, ForeignKey("bank.id"), primary_key=True)
    kind: Mapped[str] = mapped_column(Text, primary_key=True)
    exposure_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    count: Mapped[Optional[int]] = mapped_column(Integer)


# ===== Bank statements and reconciliation =====

class BankStatement(Base):
    __tablename__ = "bank_statement"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    bank_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("bank.id"))
    statement_date: Mapped[date] = mapped_column(Date, nullable=False)
    file_name: Mapped[Optional[str]] = mapped_column(Text)
    sha256: Mapped[Optional[str]] = mapped_column(Text)
    uploaded_by: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("app_user.id"))
    uploaded_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), default=_utcnow)
    limit_sanctioned_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    limit_used_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    status: Mapped[Optional[str]] = mapped_column(Text, default="UPLOADED")


class BankStatementLine(Base):
    __tablename__ = "bank_statement_line"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    statement_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("bank_statement.id"))
    bank_ref_no: Mapped[Optional[str]] = mapped_column(Text)
    instrument_type: Mapped[Optional[str]] = mapped_column(Text)
    counterparty_name: Mapped[Optional[str]] = mapped_column(Text)
    amount: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    currency: Mapped[Optional[str]] = mapped_column(Text)
    issue_date: Mapped[Optional[date]] = mapped_column(Date)
    expiry_date: Mapped[Optional[date]] = mapped_column(Date)
    claim_expiry_date: Mapped[Optional[date]] = mapped_column(Date)
    status: Mapped[Optional[str]] = mapped_column(Text)
    charges_period_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    margin_held_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    matched_instrument_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("instrument.id"))
    match_method: Mapped[Optional[str]] = mapped_column(Text)


class ReconBreak(Base):
    __tablename__ = "recon_break"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    check_id: Mapped[str] = mapped_column(Text, nullable=False)
    break_type: Mapped[str] = mapped_column(Text, nullable=False)
    instrument_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("instrument.id"))
    bank_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("bank.id"))
    statement_line_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("bank_statement_line.id"))
    field: Mapped[Optional[str]] = mapped_column(Text)
    sap_value: Mapped[Optional[str]] = mapped_column(Text)
    bank_value: Mapped[Optional[str]] = mapped_column(Text)
    diff_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    owner_user_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("app_user.id"))
    status: Mapped[str] = mapped_column(Text, nullable=False, default="OPEN")
    opened_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), default=_utcnow)
    closed_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))
    last_seen_run_id: Mapped[Optional[int]] = mapped_column(BigInteger)
    note: Mapped[Optional[str]] = mapped_column(Text)
    accepted_reason: Mapped[Optional[str]] = mapped_column(Text)


class PeriodSignoff(Base):
    __tablename__ = "period_signoff"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    period: Mapped[str] = mapped_column(Text, nullable=False)
    bank_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("bank.id"))
    tm_total_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    fi_total_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    bank_total_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    open_breaks: Mapped[Optional[int]] = mapped_column(Integer)
    signed_by: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("app_user.id"))
    signed_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), default=_utcnow)
    snapshot: Mapped[Optional[Any]] = mapped_column(JSONType)


# ===== Alerts, closure, money released =====

class Alert(Base):
    __tablename__ = "alert"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    rule_id: Mapped[str] = mapped_column(Text, nullable=False)
    instrument_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("instrument.id"))
    break_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("recon_break.id"))
    bank_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("bank.id"))
    severity: Mapped[str] = mapped_column(Text, nullable=False)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    detail: Mapped[Optional[str]] = mapped_column(Text)
    due_date: Mapped[Optional[date]] = mapped_column(Date)
    days_to_due: Mapped[Optional[int]] = mapped_column(Integer)
    owner_user_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("app_user.id"))
    recommended_action: Mapped[Optional[str]] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text, nullable=False, default="OPEN")
    decision: Mapped[Optional[str]] = mapped_column(Text)
    decision_note: Mapped[Optional[str]] = mapped_column(Text)
    decided_by: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("app_user.id"))
    decided_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))
    opened_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), default=_utcnow)
    resolved_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))
    last_notified_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))


class ClosureCheck(Base):
    __tablename__ = "closure_check"
    __table_args__ = (UniqueConstraint("instrument_id", "item_code", name="uq_closure_inst_code"),)
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    instrument_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("instrument.id"))
    item_code: Mapped[str] = mapped_column(Text, nullable=False)
    item_label: Mapped[str] = mapped_column(Text, nullable=False)
    done: Mapped[bool] = mapped_column(Boolean, default=False)
    auto: Mapped[bool] = mapped_column(Boolean, default=False)
    evidence_document_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("document.id"))
    done_by: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("app_user.id"))
    done_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))


class MoneyReleased(Base):
    __tablename__ = "money_released"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    instrument_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("instrument.id"), unique=True)
    bank_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("bank.id"))
    closed_on: Mapped[date] = mapped_column(Date, nullable=False)
    limit_freed_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    margin_released_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    yearly_commission_avoided_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))


class LimitSnapshot(Base):
    __tablename__ = "limit_snapshot"
    __table_args__ = (UniqueConstraint("as_of", "bank_id", "limit_type", name="uq_limit_snap_abt"),)
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    as_of: Mapped[date] = mapped_column(Date, nullable=False)
    bank_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("bank.id"))
    limit_type: Mapped[str] = mapped_column(Text, nullable=False)
    sanctioned_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    used_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    headroom_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    utilisation_pct: Mapped[Optional[Decimal]] = mapped_column(Numeric(7, 2))


# ===== Pipeline, validation, staging, audit =====

class PipelineRun(Base):
    __tablename__ = "pipeline_run"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    started_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), default=_utcnow)
    finished_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))
    as_of: Mapped[date] = mapped_column(Date, nullable=False)
    source_mode: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(Text, nullable=False, default="RUNNING")
    stats: Mapped[Optional[Any]] = mapped_column(JSONType)
    error: Mapped[Optional[str]] = mapped_column(Text)


class StgRow(Base):
    __tablename__ = "stg_row"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    run_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("pipeline_run.id"))
    entity: Mapped[str] = mapped_column(Text, nullable=False)
    source_ref: Mapped[Optional[str]] = mapped_column(Text)
    payload: Mapped[Any] = mapped_column(JSONType, nullable=False)


class ValidationResult(Base):
    __tablename__ = "validation_result"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    run_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("pipeline_run.id"))
    instrument_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("instrument.id"))
    rule_id: Mapped[str] = mapped_column(Text, nullable=False)
    severity: Mapped[str] = mapped_column(Text, nullable=False)
    message: Mapped[Optional[str]] = mapped_column(Text)
    created_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), default=_utcnow)


class EventLog(Base):
    __tablename__ = "event_log"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    occurred_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), default=_utcnow)
    actor_type: Mapped[str] = mapped_column(Text, nullable=False)
    actor_id: Mapped[Optional[str]] = mapped_column(Text)
    instrument_id: Mapped[Optional[int]] = mapped_column(BigInteger)
    entity: Mapped[Optional[str]] = mapped_column(Text)
    entity_id: Mapped[Optional[str]] = mapped_column(Text)
    event_type: Mapped[str] = mapped_column(Text, nullable=False)
    before: Mapped[Optional[Any]] = mapped_column(JSONType)
    after: Mapped[Optional[Any]] = mapped_column(JSONType)


class AgentProposal(Base):
    __tablename__ = "agent_proposal"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    agent: Mapped[str] = mapped_column(Text, nullable=False)
    instrument_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("instrument.id"))
    proposal_type: Mapped[str] = mapped_column(Text, nullable=False)
    payload: Mapped[Any] = mapped_column(JSONType, nullable=False)
    confidence: Mapped[Optional[Decimal]] = mapped_column(Numeric(5, 4))
    guardrail_result: Mapped[Optional[Any]] = mapped_column(JSONType)
    status: Mapped[str] = mapped_column(Text, nullable=False, default="PENDING")
    reviewed_by: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("app_user.id"))
    reviewed_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))
    review_note: Mapped[Optional[str]] = mapped_column(Text)
    created_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), default=_utcnow)


# ===== TradeVault v2: Money Chain, Document Desk, Timers, Tasks & Tie-Out =====

class MoneyLeg(Base):
    __tablename__ = "money_leg"
    __table_args__ = (UniqueConstraint("instrument_id", "leg_code", "drawing_id", name="uq_money_leg_inst_code"),)
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    instrument_id: Mapped[int] = mapped_column(PKInt, ForeignKey("instrument.id"), nullable=False)
    leg_code: Mapped[str] = mapped_column(Text, nullable=False)  # ML-1..ML-15
    drawing_id: Mapped[Optional[int]] = mapped_column(Integer, default=0)
    direction: Mapped[str] = mapped_column(Text, nullable=False)  # OUT | IN
    from_party: Mapped[str] = mapped_column(Text, nullable=False)
    to_party: Mapped[str] = mapped_column(Text, nullable=False)
    expected_amount: Mapped[Decimal] = mapped_column(Numeric(18, 2), default=Decimal("0"))
    currency: Mapped[str] = mapped_column(Text, default="INR")
    expected_inr: Mapped[Decimal] = mapped_column(Numeric(18, 2), default=Decimal("0"))
    expected_date: Mapped[Optional[date]] = mapped_column(Date)
    tolerance_inr: Mapped[Decimal] = mapped_column(Numeric(18, 2), default=Decimal("1"))
    trm_flow_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("flow.id"))
    fi_posting_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("fi_posting.id"))
    bank_line_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("bank_statement_line.id"))
    evidence_document_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("document.id"))
    matched_amount_inr: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    status: Mapped[str] = mapped_column(Text, nullable=False, default="EXPECTED")
    break_code: Mapped[Optional[str]] = mapped_column(Text)
    updated_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), default=_utcnow)


class RemittanceEvidence(Base):
    __tablename__ = "remittance_evidence"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    instrument_id: Mapped[int] = mapped_column(PKInt, ForeignKey("instrument.id"), nullable=False)
    drawing_id: Mapped[Optional[int]] = mapped_column(Integer)
    evidence_type: Mapped[str] = mapped_column(Text, nullable=False)  # MT103|UTR|BANK_ADVICE|SUPPLIER_CONFIRMATION|FIRC|REALISATION_ADVICE
    reference: Mapped[Optional[str]] = mapped_column(Text)
    amount: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    currency: Mapped[str] = mapped_column(Text, default="INR")
    value_date: Mapped[Optional[date]] = mapped_column(Date)
    document_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("document.id"))
    source: Mapped[Optional[str]] = mapped_column(Text)


class DocumentExtraction(Base):
    __tablename__ = "document_extraction"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    document_id: Mapped[int] = mapped_column(PKInt, ForeignKey("document.id"), nullable=False)
    field: Mapped[str] = mapped_column(Text, nullable=False)
    value_text: Mapped[Optional[str]] = mapped_column(Text)
    value_norm: Mapped[Optional[str]] = mapped_column(Text)
    confidence: Mapped[Optional[Decimal]] = mapped_column(Numeric(5, 4))
    page: Mapped[int] = mapped_column(Integer, default=1)
    bbox: Mapped[Optional[Any]] = mapped_column(JSONType)
    method: Mapped[str] = mapped_column(Text, default="REGEX")  # REGEX | TABLE | LLM
    confirmed_by: Mapped[Optional[str]] = mapped_column(Text)
    confirmed_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))


class DocumentCheck(Base):
    __tablename__ = "document_check"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    document_id: Mapped[int] = mapped_column(PKInt, ForeignKey("document.id"), nullable=False)
    rule_code: Mapped[str] = mapped_column(Text, nullable=False)  # DC-xx | DL-xx | DB-xx
    result: Mapped[str] = mapped_column(Text, nullable=False)  # PASS | FAIL | WARN | NA
    expected: Mapped[Optional[str]] = mapped_column(Text)
    found: Mapped[Optional[str]] = mapped_column(Text)
    message: Mapped[Optional[str]] = mapped_column(Text)


class Timer(Base):
    __tablename__ = "timer"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    instrument_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("instrument.id"))
    bank_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("bank.id"))
    code: Mapped[str] = mapped_column(Text, nullable=False)  # T-01..T-21
    due_date: Mapped[Optional[date]] = mapped_column(Date)
    basis_text: Mapped[Optional[str]] = mapped_column(Text)
    earlier_of_json: Mapped[Optional[Any]] = mapped_column(JSONType)
    state: Mapped[str] = mapped_column(Text, nullable=False, default="OK")  # OK|DUE_SOON|DUE_TODAY|OVERDUE|MET|NOT_APPLICABLE
    met_on: Mapped[Optional[date]] = mapped_column(Date)
    owner_role: Mapped[Optional[str]] = mapped_column(Text)
    last_reminder_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))


class Task(Base):
    __tablename__ = "task"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    source: Mapped[str] = mapped_column(Text, nullable=False)  # STEP | BREAK | TIMER | DOCUMENT
    source_id: Mapped[Optional[str]] = mapped_column(Text)
    instrument_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("instrument.id"))
    title: Mapped[str] = mapped_column(Text, nullable=False)
    waiting_on_party: Mapped[Optional[str]] = mapped_column(Text)
    owner_user_id: Mapped[Optional[int]] = mapped_column(PKInt, ForeignKey("app_user.id"))
    due_date: Mapped[Optional[date]] = mapped_column(Date)
    state: Mapped[str] = mapped_column(Text, nullable=False, default="OPEN")  # OPEN | DONE | CANCELLED
    created_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), default=_utcnow)
    done_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))


class TrmActivity(Base):
    __tablename__ = "trm_activity"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    instrument_id: Mapped[int] = mapped_column(PKInt, ForeignKey("instrument.id"), nullable=False)
    activity_no: Mapped[str] = mapped_column(Text, nullable=False)  # 01 | 02 | SETTLE
    user_id: Mapped[Optional[str]] = mapped_column(Text)
    occurred_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))
    status_after: Mapped[Optional[str]] = mapped_column(Text)


class BankOutstandingStatement(Base):
    __tablename__ = "bank_outstanding_statement"
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    bank_id: Mapped[int] = mapped_column(PKInt, ForeignKey("bank.id"), nullable=False)
    statement_date: Mapped[date] = mapped_column(Date, nullable=False)
    bank_ref_no: Mapped[str] = mapped_column(Text, nullable=False)
    kind: Mapped[Optional[str]] = mapped_column(Text)
    amount: Mapped[Optional[Decimal]] = mapped_column(Numeric(18, 2))
    currency: Mapped[str] = mapped_column(Text, default="INR")
    bank_status: Mapped[str] = mapped_column(Text, default="OPEN")  # OPEN | EXPIRED | CANCELLED


class PeriodTieout(Base):
    __tablename__ = "period_tieout"
    __table_args__ = (UniqueConstraint("period", "bank_id", name="uq_period_tieout_pb"),)
    id: Mapped[int] = mapped_column(PKInt, primary_key=True, autoincrement=True)
    period: Mapped[str] = mapped_column(Text, nullable=False)
    bank_id: Mapped[int] = mapped_column(PKInt, ForeignKey("bank.id"), nullable=False)
    trm_total: Mapped[Decimal] = mapped_column(Numeric(18, 2), default=Decimal("0"))
    fi_total: Mapped[Decimal] = mapped_column(Numeric(18, 2), default=Decimal("0"))
    bank_total: Mapped[Decimal] = mapped_column(Numeric(18, 2), default=Decimal("0"))
    diff: Mapped[Decimal] = mapped_column(Numeric(18, 2), default=Decimal("0"))
    explained_by_breaks: Mapped[int] = mapped_column(Integer, default=0)
    signed_off_by: Mapped[Optional[str]] = mapped_column(Text)
