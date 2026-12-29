"""End-to-end automated tests for P0/P1 engine pipeline (Issues #1-#6, #8-#11)."""

from __future__ import annotations

import shutil
import tempfile
import unittest
from datetime import date, timedelta
from decimal import Decimal
from pathlib import Path

from sqlalchemy import func, select

from lcbg_engine.db.models import (
    Alert,
    BankAlias,
    BankStatement,
    BankStatementLine,
    BgReductionSchedule,
    BgShare,
    ChargeTariff,
    ClosureCheck,
    CustodyLog,
    EventLog,
    FiPosting,
    Flow,
    HolidayCalendar,
    Instrument,
    InstrumentRelation,
    InstrumentVersion,
    LcDiscrepancy,
    LcDrawing,
    LimitSnapshot,
    MoneyReleased,
    PipelineRun,
    ReconBreak,
    StampDutyRule,
    StgRow,
    ValidationResult,
)
from lcbg_engine.db.session import get_engine, session_scope
from lcbg_engine.dummy.generator import write_dummy_bundle
from lcbg_engine.extract.excel_loader import (
    ExcelSapLoader,
    parse_sap_date,
    parse_sap_decimal,
)
from lcbg_engine.pipeline import run_pipeline, run_reconcile_only, send_alerts


class TestExcelLoaderEdgeCases(unittest.TestCase):
    def test_ex12_date_formats(self) -> None:
        self.assertEqual(parse_sap_date("24.03.2027"), date(2027, 3, 24))
        self.assertEqual(parse_sap_date("24/03/2027"), date(2027, 3, 24))
        self.assertEqual(parse_sap_date("2027-03-24"), date(2027, 3, 24))
        self.assertEqual(parse_sap_date("20270324"), date(2027, 3, 24))
        self.assertIsNone(parse_sap_date("00.00.0000"))

    def test_ex13_decimal_formats(self) -> None:
        self.assertEqual(parse_sap_decimal("1,234.56"), Decimal("1234.56"))
        self.assertEqual(parse_sap_decimal("1.234,56"), Decimal("1234.56"))
        self.assertEqual(parse_sap_decimal("1,23,456.78"), Decimal("123456.78"))
        self.assertEqual(parse_sap_decimal("1234.56-"), Decimal("-1234.56"))
        self.assertEqual(parse_sap_decimal("Rs 5,00,000.00"), Decimal("500000.00"))

    def test_ex14_skips_total_rows_and_maps_synonyms(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "deals_20270324.csv"
            p.write_text(
                "CoCd,RFHA,SGSART,SFHAART,Amount,Curr,StartDate,EndDate\n"
                "1000,3000099001,86A,100,\"1,00,000.00\",INR,01.01.2027,31.12.2027\n"
                "*,Total,,,\"1,00,000.00\",INR,,\n"
                "Subtotal,,,,\"1,00,000.00\",INR,,\n",
                encoding="utf-8",
            )
            loader = ExcelSapLoader(tmp)
            deals = loader.load_deals()
            self.assertEqual(len(deals), 1)
            self.assertEqual(deals[0]["company_code"], "1000")
            self.assertEqual(deals[0]["deal_no"], "3000099001")
            self.assertEqual(deals[0]["amount"], Decimal("100000.00"))
            self.assertEqual(deals[0]["start_date"], date(2027, 1, 1))
            self.assertEqual(deals[0]["end_date"], date(2027, 12, 31))


class TestPipelineEndToEnd(unittest.TestCase):
    def setUp(self) -> None:
        self._engines = []
        self.tmp = Path(tempfile.mkdtemp(prefix="lcbg_test_"))
        self.inbox = self.tmp / "inbox"
        self.db_path = self.tmp / "test.db"
        self.db_url = f"sqlite:///{self.db_path.as_posix()}"
        write_dummy_bundle(self.inbox, as_of=date(2027, 3, 24), seed=42)

    def _get_engine(self):
        eng = get_engine(self.db_url)
        self._engines.append(eng)
        return eng

    def tearDown(self) -> None:
        for eng in self._engines:
            eng.dispose()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_dummy_bundle_writes_all_sap_files(self) -> None:
        expected = [
            "deals_20270324.xlsx",
            "flows_20270324.xlsx",
            "postings_20270324.xlsx",
            "partners_20270324.xlsx",
            "po_20270324.xlsx",
            "so_20270324.xlsx",
            "fx_20270324.xlsx",
            "dataset.json",
            "facility_limits.json",
            "users.json",
            "documents_manifest.csv",
        ]
        for fname in expected:
            self.assertTrue((self.inbox / fname).exists(), f"Missing {fname}")
        stmts = list((self.inbox / "bank_statements").glob("bankstmt_*.xlsx"))
        self.assertEqual(len(stmts), 5)
        pdfs = list((self.inbox / "documents").glob("*.pdf"))
        self.assertGreater(len(pdfs), 0)

    def test_9_step_pipeline_populates_all_tables_and_finds_planted_breaks(self) -> None:
        res = run_pipeline(
            as_of=date(2027, 3, 24),
            source_mode="excel",
            inbox_dir=self.inbox,
            database_url=self.db_url,
        )
        self.assertEqual(res["status"], "SUCCESS")

        engine = self._get_engine()
        with session_scope(engine) as s:
            self.assertGreater(s.scalar(select(func.count()).select_from(Instrument)), 90)
            self.assertGreater(s.scalar(select(func.count()).select_from(Flow)), 100)
            self.assertGreater(s.scalar(select(func.count()).select_from(FiPosting)), 100)
            self.assertGreater(s.scalar(select(func.count()).select_from(StgRow)), 100)
            self.assertGreater(s.scalar(select(func.count()).select_from(LimitSnapshot)), 0)
            self.assertGreater(s.scalar(select(func.count()).select_from(ClosureCheck)), 0)
            self.assertGreater(s.scalar(select(func.count()).select_from(ValidationResult)), 0)
            self.assertGreater(s.scalar(select(func.count()).select_from(Alert)), 0)
            self.assertGreater(s.scalar(select(func.count()).select_from(EventLog)), 0)
            self.assertGreater(s.scalar(select(func.count()).select_from(MoneyReleased)), 0)
            self.assertEqual(s.scalar(select(func.count()).select_from(BankStatement)), 5)
            self.assertGreater(s.scalar(select(func.count()).select_from(BankStatementLine)), 10)
            self.assertEqual(s.scalar(select(func.count()).select_from(PipelineRun)), 1)

            # N1: Reference tables populated
            self.assertGreater(s.scalar(select(func.count()).select_from(HolidayCalendar)), 0)
            self.assertGreater(s.scalar(select(func.count()).select_from(ChargeTariff)), 0)
            self.assertGreater(s.scalar(select(func.count()).select_from(StampDutyRule)), 0)
            self.assertGreater(s.scalar(select(func.count()).select_from(BankAlias)), 0)

            # N2: Structure tables & v2+ versions populated
            self.assertGreater(s.scalar(select(func.count()).select_from(LcDrawing)), 0)
            self.assertGreater(s.scalar(select(func.count()).select_from(LcDiscrepancy)), 0)
            self.assertGreater(s.scalar(select(func.count()).select_from(BgReductionSchedule)), 0)
            self.assertGreater(s.scalar(select(func.count()).select_from(InstrumentRelation)), 0)
            self.assertGreater(s.scalar(select(func.count()).select_from(BgShare)), 0)
            self.assertGreater(s.scalar(select(func.count()).select_from(CustodyLog)), 0)
            self.assertGreater(
                s.scalar(select(func.count()).select_from(InstrumentVersion).where(InstrumentVersion.version_no >= 2)),
                0,
            )

            # N3: Previously-missing alert rules A13, A14, A16..A24 all fire at least once
            fired_rules = {a.rule_id for a in s.execute(select(Alert)).scalars().all()}
            for rule in ("A13", "A14", "A16", "A17", "A18", "A19", "A20", "A21", "A22", "A23", "A24"):
                self.assertIn(rule, fired_rules, f"Alert rule {rule} did not fire!")

            # Check planted breaks include R3 FLOW_NOT_POSTED (#9) and R4 COMMISSION_UNDER (#10)
            brk_types = {b.break_type for b in s.execute(select(ReconBreak)).scalars().all()}
            self.assertIn("FLOW_NOT_POSTED", brk_types)
            self.assertIn("COMMISSION_OVER", brk_types)
            self.assertIn("COMMISSION_UNDER", brk_types)
            self.assertIn("BANK_NOT_SAP", brk_types)
            self.assertIn("TERMS_DIFFER", brk_types)

            # Check blocking validation (V5 missing claim expiry) sets data_issue=True
            blocked = s.execute(select(Instrument).where(Instrument.data_issue.is_(True))).scalars().all()
            self.assertGreaterEqual(len(blocked), 1)

            # Check money_released is idempotent (exactly 1 row per closed instrument)
            mr_cnt_before = s.scalar(select(func.count()).select_from(MoneyReleased))

        # Re-run with NO changes -> zero new instrument_version rows & same money_released count
        with session_scope(engine) as s:
            ver_before = s.scalar(select(func.count()).select_from(InstrumentVersion))

        run_pipeline(
            as_of=date(2027, 3, 24),
            source_mode="excel",
            inbox_dir=self.inbox,
            database_url=self.db_url,
        )
        with session_scope(engine) as s:
            ver_after = s.scalar(select(func.count()).select_from(InstrumentVersion))
            mr_cnt_after = s.scalar(select(func.count()).select_from(MoneyReleased))
            self.assertEqual(ver_before, ver_after)
            self.assertEqual(mr_cnt_before, mr_cnt_after)

        # Reconcile standalone & dry-run send-alerts
        rec = run_reconcile_only(as_of=date(2027, 3, 24), database_url=self.db_url)
        self.assertEqual(rec["status"], "SUCCESS")

        al = send_alerts(as_of=date(2027, 3, 24), database_url=self.db_url, dry_run=True)
        self.assertGreater(al["alerts"], 0)
        self.assertTrue(al["dry_run"])

    def test_versioning_and_source_missing_ex01(self) -> None:
        mini = self.tmp / "mini"
        mini.mkdir()
        (mini / "partners_20270324.csv").write_text(
            "BPNo,Name,Role,Country,SWIFT\n"
            "100041,HDFC Bank Ltd,BANK,IN,HDFCINBB\n"
            "200301,Acme Infra Ltd,COUNTERPARTY,IN,\n",
            encoding="utf-8",
        )
        (mini / "deals_20270324.csv").write_text(
            "CompanyCode,TransactionNo,ProductType,TransactionType,ExternalRef,PartnerBank,PartnerCounterparty,Amount,Currency,StartDate,EndDate,ClaimExpiryDate\n"
            "1000,D1,86A,100,HDFC-BG-1,100041,200301,1000000,INR,2027-01-01,2027-04-15,2027-07-15\n"
            "1000,D2,86A,100,HDFC-BG-2,100041,200301,2000000,INR,2027-01-01,2027-12-31,2028-03-31\n",
            encoding="utf-8",
        )
        run_pipeline(as_of=date(2027, 3, 24), source_mode="excel", inbox_dir=mini, database_url=self.db_url)

        engine = self._get_engine()
        with session_scope(engine) as s:
            d1 = s.execute(select(Instrument).where(Instrument.deal_no == "D1")).scalar_one()
            self.assertEqual(d1.version_no, 1)
            # D1 expires in 22 days (2027-04-15) -> should have A1 alert
            a1 = s.execute(select(Alert).where(Alert.instrument_id == d1.id, Alert.rule_id == "A1", Alert.status == "OPEN")).scalar_one_or_none()
            self.assertIsNotNone(a1)

        # Advance as_of by 10 days (2027-04-03): D1 expires in 12 days -> A1 resolves, A2 opens!
        run_pipeline(as_of=date(2027, 4, 3), source_mode="excel", inbox_dir=mini, database_url=self.db_url)
        with session_scope(engine) as s:
            d1 = s.execute(select(Instrument).where(Instrument.deal_no == "D1")).scalar_one()
            a1 = s.execute(select(Alert).where(Alert.instrument_id == d1.id, Alert.rule_id == "A1")).scalar_one()
            a2 = s.execute(select(Alert).where(Alert.instrument_id == d1.id, Alert.rule_id == "A2", Alert.status == "OPEN")).scalar_one_or_none()
            self.assertEqual(a1.status, "RESOLVED")
            self.assertIsNotNone(a2)

        # Change D1 end_date & drop D2 -> D1 becomes version 2, D2 marked source_missing=True (EX-01)
        (mini / "deals_20270404.csv").write_text(
            "CompanyCode,TransactionNo,ProductType,TransactionType,ExternalRef,PartnerBank,PartnerCounterparty,Amount,Currency,StartDate,EndDate,ClaimExpiryDate\n"
            "1000,D1,86A,100,HDFC-BG-1,100041,200301,1000000,INR,2027-01-01,2027-06-30,2027-09-30\n",
            encoding="utf-8",
        )
        run_pipeline(as_of=date(2027, 4, 4), source_mode="excel", inbox_dir=mini, database_url=self.db_url)
        with session_scope(engine) as s:
            d1 = s.execute(select(Instrument).where(Instrument.deal_no == "D1")).scalar_one()
            d2 = s.execute(select(Instrument).where(Instrument.deal_no == "D2")).scalar_one()
            self.assertEqual(d1.version_no, 2)
            self.assertEqual(d1.end_date, date(2027, 6, 30))
            self.assertTrue(d2.source_missing)


if __name__ == "__main__":
    unittest.main()
