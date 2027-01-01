"""P4 (AGT-01, AGT-02, AGT-05, WF-07, UI-03, UI-04, UI-05, UI-06):
Deterministic per-UC state machine orchestrator, source-aware AI guard,
bank chase tracker (day 3/7/12), blocker draft templates, one-line case summary,
actor-grouped queue, and CFO weekly digest builder.
"""

from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal, ROUND_HALF_UP
from typing import Any, Dict, Iterable, List, Optional


# WF-07: Bank chase reminder cadence (days since sent)
CHASE_REMINDER_DAYS = (3, 7, 12)


def check_ai_guard_by_source(
    source_mode: str,
    *,
    approved_enterprise_provider: bool = False,
) -> Dict[str, Any]:
    """AGT-02: Source-aware AI privacy guard — MOCK allowed, S21/LIVE requires approved provider."""
    mode = str(source_mode or "MOCK").strip().upper()
    if mode in ("MOCK", "DUMMY", "SIMULATED", "SCENARIO_YAML"):
        return {"allowed": True, "source_mode": mode, "reason": "Synthetic/mock data allowed for AI processing."}
    if approved_enterprise_provider:
        return {"allowed": True, "source_mode": mode, "reason": "Live data allowed on approved enterprise AI provider."}
    return {
        "allowed": False,
        "source_mode": mode,
        "reason": f"AI blocked for {mode} data: configure an approved enterprise AI provider (e.g. SAP AI Core / enterprise Gemini).",
    }


def evaluate_bank_chase(
    sent_date: date,
    as_of: date,
    *,
    replied: bool = False,
    reply_summary: Optional[str] = None,
) -> Dict[str, Any]:
    """WF-07: Track a bank chase as a mini-case with reminders at days 3, 7, and 12."""
    days_elapsed = max(0, (as_of - sent_date).days)
    if replied:
        return {
            "status": "REPLIED",
            "days_elapsed": days_elapsed,
            "reminders_sent": sum(1 for d in CHASE_REMINDER_DAYS if days_elapsed >= d),
            "next_reminder_day": None,
            "escalate": False,
            "reply_summary": reply_summary or "Bank reply received.",
        }
    sent_days = [d for d in CHASE_REMINDER_DAYS if days_elapsed >= d]
    remaining = [d for d in CHASE_REMINDER_DAYS if days_elapsed < d]
    return {
        "status": "ESCALATED" if days_elapsed >= 12 else ("CHASING" if sent_days else "SENT"),
        "days_elapsed": days_elapsed,
        "reminders_sent": len(sent_days),
        "reminder_milestones": sent_days,
        "next_reminder_day": remaining[0] if remaining else None,
        "escalate": days_elapsed >= 12,
        "reply_summary": None,
    }


def advance_case_on_clock_or_event(
    deal: Dict[str, Any],
    as_of: date,
    *,
    event: Optional[str] = None,
) -> Dict[str, Any]:
    """AGT-01: Per-UC state machine woken by events or the daily clock.

    Never writes to SAP and never bypasses human approval gates — it picks the next
    step, names the owner & due date, opens gates, and triggers reminders/escalations.
    """
    uc = str(deal.get("uc") or "").upper()
    status = str(deal.get("status") or "ACTIVE").upper()
    end_d = date.fromisoformat(str(deal["end_date"])[:10]) if deal.get("end_date") else None
    days_left = (end_d - as_of).days if end_d else None
    ev = str(event or "").upper()

    # Event-driven transitions
    if ev == "MT700_MATCHED":
        return {"uc": uc, "next_step": "MONITOR_SHIPMENT", "owner": "SUPPLIER", "gate_opened": None, "status": "ACTIVE", "reason": "MT700 matched TRM deal."}
    if ev == "DISCREPANCY_RECEIVED":
        return {"uc": uc, "next_step": "WAIVER_OR_REFUSE", "owner": "APPROVER", "gate_opened": "GATE_3_DISCREPANCY_WAIVER", "status": status, "reason": "Discrepancy notice received — 5-bd exam clock active."}
    if ev == "OWNER_APPROVED_RELEASE":
        return {"uc": uc, "next_step": "SEND_BANK_CANCELLATION_REQUEST", "owner": "TREASURY_OPS", "gate_opened": None, "status": "RELEASED", "reason": "Contract owner confirmed obligation finished."}
    if ev == "BANK_CHASE_SENT":
        return {"uc": uc, "next_step": "TRACK_CHASE_REMINDERS", "owner": "BANK", "gate_opened": None, "status": status, "reason": "Chase sent; reminders scheduled at day 3/7/12."}

    # Clock-driven transitions
    if deal.get("chase_sent_date"):
        chase_d = date.fromisoformat(str(deal["chase_sent_date"])[:10])
        ch = evaluate_bank_chase(chase_d, as_of, replied=bool(deal.get("chase_replied")))
        if ch["escalate"]:
            return {"uc": uc, "next_step": "ESCALATE_TO_RM_AND_CFO", "owner": "APPROVER", "gate_opened": None, "status": status, "chase": ch, "reason": f"Bank chase open {ch['days_elapsed']}d with {ch['reminders_sent']} reminders."}
        if ch["reminders_sent"] > 0:
            return {"uc": uc, "next_step": f"SEND_REMINDER_{ch['reminders_sent']}", "owner": "BANK", "gate_opened": None, "status": status, "chase": ch, "reason": f"Reminder {ch['reminders_sent']} due ({ch['days_elapsed']}d elapsed)."}

    if status in ("ACTIVE", "EXTENDED") and days_left is not None and days_left <= 30 and days_left >= 0:
        tier = 7 if days_left <= 7 else (15 if days_left <= 15 else 30)
        return {
            "uc": uc,
            "next_step": f"EXTEND_OR_RELEASE_DECISION_{tier}D",
            "owner": "CONTRACT_OWNER",
            "gate_opened": "GATE_2_INCREASE_EXTENSION" if days_left <= 7 else None,
            "due_date": (as_of + timedelta(days=max(1, min(days_left, 5)))).isoformat(),
            "status": status,
            "reason": f"Expiry in {days_left} days — {tier}d extend-or-release alert triggered.",
        }

    if status in ("ISSUED_AWAITING_ADVICE", "IMPORTED_CHECKING"):
        return {
            "uc": uc,
            "next_step": "CHASE_MT700_OR_BG_ADVICE",
            "owner": "BANK",
            "gate_opened": None,
            "due_date": (as_of + timedelta(days=2)).isoformat(),
            "status": status,
            "reason": "Awaiting bank advice to activate instrument.",
        }

    return {"uc": uc, "next_step": "MONITOR", "owner": "TREASURY_OPS", "gate_opened": None, "status": status, "reason": "No immediate action required."}


def render_blocker_draft(
    blocker_type: str,
    deal: Dict[str, Any],
    *,
    new_expiry_date: Optional[str] = None,
    extend_cost_inr: Optional[float] = None,
) -> Dict[str, Any]:
    """AGT-05 & UI-05: Draft letter template per blocker type (never auto-sent)."""
    btype = str(blocker_type or "CHASE").strip().upper()
    ref = deal.get("bank_ref_no") or deal.get("deal_no") or "UNKNOWN_REF"
    bank = deal.get("bank_short") or deal.get("bank") or "Issuing Bank"
    cp = deal.get("counterparty_name") or deal.get("counterparty") or "Counterparty"
    amt = deal.get("amount_inr") or deal.get("amount") or 0

    if btype == "EXTEND_REQUEST":
        dt = new_expiry_date or "TBD (select date)"
        cost_line = f" Estimated renewal commission: INR {Decimal(str(extend_cost_inr)).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)}." if extend_cost_inr is not None else ""
        subject = f"Request for Extension — {ref} to {dt}"
        body = f"Dear {bank} Trade Finance Team,\n\nPlease extend {ref} (amount INR {amt}, counterparty {cp}) up to {dt}.{cost_line}\n\nSubject to formal approval before dispatch."
    elif btype == "BANK_CANCELLATION":
        subject = f"Request for Cancellation Advice — {ref}"
        body = f"Dear {bank} Trade Finance Team,\n\nUnderlying obligations for {ref} ({cp}) are complete. Please issue formal cancellation advice and release the NFB limit and margin FD."
    elif btype == "RELEASE_REQUEST":
        subject = f"Request for BG Release Letter — {cp} ({ref})"
        body = f"Dear {cp},\n\nPlease return the original Bank Guarantee {ref} along with a signed release/discharge letter as contract obligations have been fulfilled."
    elif btype == "DISCREPANCY_WAIVER":
        subject = f"Discrepancy Review & Waiver Request — {ref}"
        body = f"Dear Approver / {cp},\n\nBank reported discrepancies on presentation under {ref}. Please confirm waiver or refusal before the 5-banking-day examination deadline."
    elif btype == "COMMISSION_REFUND":
        subject = f"Claim for Post-Cancellation Commission Refund — {ref}"
        body = f"Dear {bank} Trade Finance Team,\n\nPlease verify and refund excess commission debited on {ref} after the cancellation/release date."
    else:
        subject = f"Follow-up / Chase — Pending Action on {ref}"
        body = f"Dear {bank} Trade Finance Team,\n\nThis is a reminder regarding the pending bank confirmation/advice for {ref} ({cp}). Please share status at the earliest."

    return {
        "blocker_type": btype,
        "draft_only": True,
        "requires_human_send": True,
        "subject": subject,
        "body": body,
    }


def build_one_line_summary(deal: Dict[str, Any]) -> str:
    """UI-04: Concise top-of-case sentence: what it is, whose move, and by when."""
    ref = deal.get("bank_ref_no") or deal.get("deal_no") or "Instrument"
    status = str(deal.get("status") or "ACTIVE").replace("_", " ").title()
    open_item = str(deal.get("open_item") or "").strip()
    owner = str(deal.get("owner") or "Treasury Ops").strip()
    due = deal.get("end_date") or deal.get("due_date") or ""
    if open_item:
        when = f" by {due}" if due else ""
        return f"{ref} ({status}) — {open_item}. Next move: {owner}{when}."
    when = f" (valid until {due})" if due else ""
    return f"{ref} is {status}{when}. Owner: {owner}."


def group_queue_by_actor(items: Iterable[Dict[str, Any]]) -> Dict[str, List[Dict[str, Any]]]:
    """UI-03: Group open queue items by who must act: BANK, COUNTERPARTY, OUR_TEAM, DATA."""
    groups: Dict[str, List[Dict[str, Any]]] = {
        "BANK": [],
        "COUNTERPARTY": [],
        "OUR_TEAM": [],
        "DATA": [],
    }
    for it in items or []:
        owner = str(it.get("owner") or it.get("whose_move") or "").upper()
        if "BANK" in owner:
            groups["BANK"].append(it)
        elif any(k in owner for k in ("SELLER", "SUPPLIER", "BENEFICIARY", "COUNTERPARTY")):
            groups["COUNTERPARTY"].append(it)
        elif any(k in owner for k in ("DATA", "SAP", "SYSTEM", "MISSING")):
            groups["DATA"].append(it)
        else:
            groups["OUR_TEAM"].append(it)
    return groups


def build_cfo_weekly_digest(
    *,
    as_of: str,
    limit_tied_inr: float,
    margin_blocked_inr: float,
    dead_bg_commission_inr: float,
    freed_this_month_inr: float,
    pending_decisions: List[Dict[str, Any]],
) -> Dict[str, Any]:
    """UI-06: Build concise weekly email digest for the CFO home view."""
    lines = [
        f"TradeDesk Weekly CFO Digest — As of {as_of}",
        f"- Limit tied up: INR {limit_tied_inr:,.2f}",
        f"- Margin FD blocked: INR {margin_blocked_inr:,.2f}",
        f"- Commission on dead BGs: INR {dead_bg_commission_inr:,.2f}",
        f"- Freed this month: INR {freed_this_month_inr:,.2f}",
        f"- Decisions waiting on Approver: {len(pending_decisions)}",
    ]
    return {
        "subject": f"TradeDesk CFO Digest ({as_of}) — {len(pending_decisions)} decision(s) waiting",
        "body": "\n".join(lines),
        "pending_count": len(pending_decisions),
    }
