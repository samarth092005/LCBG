"""Regression tests for P0-01 (S21 URL), P0-02 (P_KeyDate), P0-08 (duplicate deals), P0-09 (deleted deals)."""

from __future__ import annotations

import unittest
from datetime import date
from decimal import Decimal

from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from lcbg_engine.connectors.s21.helpers import build_parameterized_entity_url
from lcbg_engine.db.models import Base, EventLog, Instrument
from lcbg_engine.merge.merger import merge_deals


class TestP0Fixes(unittest.TestCase):
    def test_p0_01_no_doubled_odata_path(self) -> None:
        url_with_path = build_parameterized_entity_url(
            "https://s21.example.local:44300/sap/opu/odata/sap",
            "C_FINTRANSACTIONMANAGE_CDS",
            "C_FinTransactionManage",
            {"P_KeyDate": date(2027, 3, 24)},
            sap_client="200",
        )
        self.assertEqual(url_with_path.count("/sap/opu/odata/sap/"), 1)
        self.assertIn("sap-client=200", url_with_path)

        url_without_path = build_parameterized_entity_url(
            "https://s21.example.local:44300",
            "C_FINTRANSACTIONMANAGE_CDS",
            "C_FinTransactionManage",
            {"P_KeyDate": date(2027, 3, 24)},
            sap_client="200",
        )
        self.assertEqual(url_without_path.count("/sap/opu/odata/sap/"), 1)

    def test_p0_08_duplicate_deal_quarantined_and_not_overwritten(self) -> None:
        engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(engine)
        with Session(engine) as session:
            stats = merge_deals(
                session,
                [
                    {"company_code": "1000", "deal_no": "3000001000", "kind": "ISSUED_BG", "direction": "ISSUED", "amount": Decimal("5000000"), "currency": "INR"},
                    {"company_code": "1000", "deal_no": "3000001000", "kind": "ISSUED_BG", "direction": "ISSUED", "amount": Decimal("999"), "currency": "INR"},
                ],
                source="s21",
                as_of=date(2027, 3, 24),
                full_snapshot=True,
            )
            session.commit()
            self.assertEqual(stats["inserted"], 1)
            self.assertEqual(stats["duplicates_quarantined"], 1)
            inst = session.execute(select(Instrument).where(Instrument.deal_no == "3000001000")).scalar_one()
            self.assertEqual(Decimal(str(inst.amount)), Decimal("5000000.00"))
            ev = session.execute(select(EventLog).where(EventLog.event_type == "DUPLICATE_DEAL_QUARANTINED")).scalar_one()
            self.assertIsNotNone(ev)

    def test_p0_09_deleted_in_sap_marked_missing_in_sap(self) -> None:
        engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(engine)
        with Session(engine) as session:
            merge_deals(
                session,
                [
                    {"company_code": "1000", "deal_no": "3000001001", "kind": "ISSUED_BG", "direction": "ISSUED", "amount": Decimal("1000000"), "currency": "INR"},
                    {"company_code": "1000", "deal_no": "3000001002", "kind": "ISSUED_BG", "direction": "ISSUED", "amount": Decimal("2000000"), "currency": "INR"},
                ],
                source="s21",
                as_of=date(2027, 3, 24),
                full_snapshot=True,
            )
            session.commit()

            # Second full snapshot omits 3000001002 (deleted in SAP)
            stats2 = merge_deals(
                session,
                [
                    {"company_code": "1000", "deal_no": "3000001001", "kind": "ISSUED_BG", "direction": "ISSUED", "amount": Decimal("1000000"), "currency": "INR"},
                ],
                source="s21",
                as_of=date(2027, 3, 25),
                full_snapshot=True,
            )
            session.commit()
            self.assertEqual(stats2["source_missing"], 1)
            deleted = session.execute(select(Instrument).where(Instrument.deal_no == "3000001002")).scalar_one()
            self.assertTrue(deleted.source_missing)
            self.assertEqual(deleted.status, "MISSING_IN_SAP")


if __name__ == "__main__":
    unittest.main()
