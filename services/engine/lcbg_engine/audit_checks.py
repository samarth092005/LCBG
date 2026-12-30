"""Brief §8 Audit Completeness Checks (I-12).

Pure read-only audit controls:
1. Period Cut-Off Report (last 5 days issued/expired)
2. Segregation of Duties (creator_id != approver_id)
3. Original BG Custody Log completeness
4. Beneficiary bank-detail change log (fraud control)
"""

from __future__ import annotations

from datetime import date, timedelta
from typing import Any, Dict, List, Optional


def _parse_date(val: Any) -> Optional[date]:
    if isinstance(val, date):
        return val
    if isinstance(val, str) and len(val) >= 10:
        try:
            return date.fromisoformat(val[:10])
        except ValueError:
            return None
    return None


def build_cutoff_report(
    deals: List[Dict[str, Any]],
    period_end: date,
    window_days: int = 5,
) -> List[Dict[str, Any]]:
    """Return instruments issued or expired in the last `window_days` of the period."""
    start = period_end - timedelta(days=max(0, window_days - 1))
    rows: List[Dict[str, Any]] = []
    for d in deals:
        issue_d = _parse_date(d.get("issue_date") or d.get("start_date"))
        end_d = _parse_date(d.get("end_date") or d.get("expiry_date"))
        reasons: List[str] = []
        if issue_d and start <= issue_d <= period_end:
            reasons.append("ISSUED_IN_CUTOFF")
        if end_d and start <= end_d <= period_end:
            reasons.append("EXPIRED_IN_CUTOFF")
        if reasons:
            rows.append({
                "deal_no": d.get("deal_no"),
                "bank_ref_no": d.get("bank_ref_no"),
                "kind": d.get("kind"),
                "status": d.get("status"),
                "issue_date": issue_d.isoformat() if issue_d else None,
                "end_date": end_d.isoformat() if end_d else None,
                "amount_inr": str(d.get("amount_inr") or d.get("amount") or 0),
                "cutoff_reasons": reasons,
            })
    return rows


def check_segregation_of_duties(events: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Flag any workflow/approval event where the creator also acted as approver."""
    violations: List[Dict[str, Any]] = []
    for ev in events:
        creator = ev.get("creator_id") or ev.get("requested_by")
        approver = ev.get("approver_id") or ev.get("approved_by")
        if creator and approver and str(creator).strip().lower() == str(approver).strip().lower():
            violations.append({
                "event_id": ev.get("event_id") or ev.get("id"),
                "deal_no": ev.get("deal_no"),
                "action": ev.get("action") or ev.get("event_type"),
                "creator_id": creator,
                "approver_id": approver,
                "severity": "CRITICAL",
                "rule_id": "R13",
                "message": "Segregation of duties violated: creator and approver are identical.",
            })
    return violations


def check_original_bg_custody(deals: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Flag active BGs missing physical original custody holder or location."""
    gaps: List[Dict[str, Any]] = []
    for d in deals:
        kind = str(d.get("kind") or "").upper()
        status = str(d.get("status") or "").upper()
        if "BG" not in kind or status == "CLOSED":
            continue
        if str(d.get("form") or "").upper() == "SWIFT_MT760":
            continue
        holder = d.get("custody_holder")
        location = d.get("custody_location")
        if not holder or not location:
            gaps.append({
                "deal_no": d.get("deal_no"),
                "bank_ref_no": d.get("bank_ref_no"),
                "kind": kind,
                "custody_holder": holder,
                "custody_location": location,
                "severity": "MEDIUM",
                "message": "Open paper BG missing physical original custody holder or location.",
            })
    return gaps


def check_beneficiary_bank_changes(events: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Extract all beneficiary bank-detail change events for fraud audit."""
    flagged: List[Dict[str, Any]] = []
    for ev in events:
        etype = str(ev.get("event_type") or ev.get("action") or "").upper()
        field = str(ev.get("field") or "").upper()
        if "BANK_DETAIL" in etype or "BENEFICIARY_BANK" in etype or field in ("BENEFICIARY_BANK", "IBAN", "IFSC", "SWIFT_BIC"):
            flagged.append({
                "event_id": ev.get("event_id") or ev.get("id"),
                "deal_no": ev.get("deal_no"),
                "event_type": etype or field,
                "old_value": ev.get("old_value"),
                "new_value": ev.get("new_value"),
                "changed_by": ev.get("actor_id") or ev.get("creator_id"),
                "approved_by": ev.get("approver_id") or ev.get("approved_by"),
                "severity": "HIGH" if not (ev.get("approver_id") or ev.get("approved_by")) else "INFO",
                "message": "Beneficiary bank detail change recorded (fraud-control review).",
            })
    return flagged


def build_audit_pack(
    deals: List[Dict[str, Any]],
    events: List[Dict[str, Any]],
    period_end: date,
    window_days: int = 5,
) -> Dict[str, Any]:
    """Assemble the Brief §8 audit completeness pack in a single read-only payload."""
    cutoff = build_cutoff_report(deals, period_end, window_days=window_days)
    sod = check_segregation_of_duties(events)
    custody = check_original_bg_custody(deals)
    bank_changes = check_beneficiary_bank_changes(events)
    return {
        "period_end": period_end.isoformat(),
        "window_days": window_days,
        "summary": {
            "cutoff_count": len(cutoff),
            "sod_violations": len(sod),
            "custody_gaps": len(custody),
            "bank_detail_changes": len(bank_changes),
        },
        "cutoff_report": cutoff,
        "sod_violations": sod,
        "custody_gaps": custody,
        "beneficiary_bank_changes": bank_changes,
    }
