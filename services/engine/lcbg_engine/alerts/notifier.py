"""Alert email templates (HTML/text) and optional Microsoft Teams webhook notifier.

Safety guardrail: never emails or messages any bank; internal treasury/finance recipients only.
"""

from __future__ import annotations

import json
import os
import urllib.request
from datetime import date
from html import escape
from typing import Any, Dict, List, Optional, Tuple


def render_digest_email(
    alerts: List[Dict[str, Any]],
    *,
    as_of: date,
    brand: str = "TradeVault",
) -> Tuple[str, str, str]:
    """Return (subject, plain_text_body, html_body) for the internal daily alert digest."""
    crit = sum(1 for a in alerts if a.get("severity") == "CRITICAL")
    subject = f"[{brand}] {len(alerts)} open alert(s) ({crit} critical) — {as_of.isoformat()}"

    lines = [
        f"{brand} Daily Alert Digest — As of {as_of.isoformat()}",
        f"Open alerts: {len(alerts)} (Critical: {crit})",
        "",
    ]
    rows_html: List[str] = []
    for a in alerts[:50]:
        sev = str(a.get("severity") or "MEDIUM")
        rid = str(a.get("rule_id") or "")
        title = str(a.get("title") or "")
        action = str(a.get("recommended_action") or "")
        lines.append(f"[{sev}] {rid} — {title} | {action}")
        badge_color = "#dc2626" if sev == "CRITICAL" else "#d97706" if sev == "HIGH" else "#2563eb"
        rows_html.append(
            f"<tr>"
            f"<td style='padding:6px 8px;border-bottom:1px solid #e5e7eb;font-family:monospace'>{escape(rid)}</td>"
            f"<td style='padding:6px 8px;border-bottom:1px solid #e5e7eb;color:{badge_color};font-weight:600'>{escape(sev)}</td>"
            f"<td style='padding:6px 8px;border-bottom:1px solid #e5e7eb'>{escape(title)}</td>"
            f"<td style='padding:6px 8px;border-bottom:1px solid #e5e7eb;color:#4b5563'>{escape(action)}</td>"
            f"</tr>"
        )

    html = (
        f"<div style='font-family:IBM Plex Sans,Segoe UI,sans-serif;color:#111827'>"
        f"<h2 style='margin:0 0 8px'>{escape(brand)} Daily Alert Digest</h2>"
        f"<p style='margin:0 0 12px;color:#4b5563'>As of {as_of.isoformat()} · {len(alerts)} open ({crit} critical)</p>"
        f"<table style='border-collapse:collapse;width:100%;font-size:13px'>"
        f"<thead><tr>"
        f"<th align='left' style='padding:6px 8px;border-bottom:2px solid #d1d5db'>Rule</th>"
        f"<th align='left' style='padding:6px 8px;border-bottom:2px solid #d1d5db'>Severity</th>"
        f"<th align='left' style='padding:6px 8px;border-bottom:2px solid #d1d5db'>Title</th>"
        f"<th align='left' style='padding:6px 8px;border-bottom:2px solid #d1d5db'>Action</th>"
        f"</tr></thead><tbody>{''.join(rows_html)}</tbody></table>"
        f"<p style='margin-top:16px;font-size:11px;color:#6b7280'>Internal notification only — never sent to banks.</p>"
        f"</div>"
    )
    return subject, "\n".join(lines), html


def send_teams_webhook(
    alerts: List[Dict[str, Any]],
    *,
    as_of: date,
    webhook_url: Optional[str] = None,
    dry_run: bool = True,
) -> Dict[str, Any]:
    """Post a summary card to Microsoft Teams when TEAMS_WEBHOOK_URL is configured."""
    url = webhook_url or os.getenv("TEAMS_WEBHOOK_URL", "")
    payload = {
        "@type": "MessageCard",
        "@context": "http://schema.org/extensions",
        "summary": f"TradeVault Alerts — {as_of.isoformat()}",
        "themeColor": "DC2626" if any(a.get("severity") == "CRITICAL" for a in alerts) else "2563EB",
        "title": f"TradeVault: {len(alerts)} open alert(s) as of {as_of.isoformat()}",
        "text": "\n".join(f"- **[{a.get('severity')}] {a.get('rule_id')}** — {a.get('title')}" for a in alerts[:15]),
    }
    if dry_run or not url:
        return {"sent": False, "dry_run": True, "configured": bool(url), "alert_count": len(alerts)}

    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=10) as resp:
        return {"sent": 200 <= resp.status < 300, "status": resp.status, "alert_count": len(alerts)}
