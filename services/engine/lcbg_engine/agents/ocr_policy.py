"""Configurable OCR confidence policy loader & field review router."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, List, Optional

import yaml

REPO_ROOT = Path(__file__).resolve().parents[4]
DEFAULT_THRESHOLDS_YAML = REPO_ROOT / "config" / "thresholds.yaml"

DEFAULT_OCR_POLICY: Dict[str, Any] = {
    "high_min": 0.92,
    "medium_min": 0.75,
    "auto_pass_enabled": False,
    "critical_fields": [
        "bank_ref_no",
        "beneficiary_name",
        "amount",
        "currency",
        "expiry_date",
        "claim_expiry_date",
    ],
}


def load_ocr_policy(yaml_path: Optional[str | Path] = None) -> Dict[str, Any]:
    path = Path(yaml_path or DEFAULT_THRESHOLDS_YAML)
    policy = dict(DEFAULT_OCR_POLICY)
    policy["critical_fields"] = list(DEFAULT_OCR_POLICY["critical_fields"])
    if path.exists():
        data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        ocr_cfg = data.get("ocr_confidence") if isinstance(data, dict) else None
        if isinstance(ocr_cfg, dict):
            if "high_min" in ocr_cfg:
                policy["high_min"] = float(ocr_cfg["high_min"])
            if "medium_min" in ocr_cfg:
                policy["medium_min"] = float(ocr_cfg["medium_min"])
            if "auto_pass_enabled" in ocr_cfg:
                policy["auto_pass_enabled"] = bool(ocr_cfg["auto_pass_enabled"])
            if isinstance(ocr_cfg.get("critical_fields"), list):
                policy["critical_fields"] = [str(f) for f in ocr_cfg["critical_fields"]]
    return policy


def classify_confidence(score: float, policy: Optional[Dict[str, Any]] = None) -> str:
    cfg = policy or load_ocr_policy()
    if score >= float(cfg["high_min"]):
        return "HIGH"
    if score >= float(cfg["medium_min"]):
        return "MEDIUM"
    return "LOW"


def evaluate_ocr_review(
    fields: Dict[str, Any],
    confidences: Dict[str, float],
    *,
    policy: Optional[Dict[str, Any]] = None,
    injection_risk: str = "LOW",
) -> Dict[str, Any]:
    """Decide whether an OCR extraction requires human review based on YAML thresholds."""
    cfg = policy or load_ocr_policy()
    high_min = float(cfg["high_min"])
    critical = list(cfg["critical_fields"])

    reasons: List[str] = []
    field_bands: Dict[str, str] = {}

    for name, score in confidences.items():
        field_bands[name] = classify_confidence(float(score), cfg)

    for cf in critical:
        val = fields.get(cf)
        if val is None or str(val).strip() == "":
            reasons.append(f"missing_critical:{cf}")
            continue
        score = confidences.get(cf)
        if score is None:
            reasons.append(f"unscored_critical:{cf}")
        elif float(score) < high_min:
            reasons.append(f"low_confidence:{cf}:{float(score):.2f}<{high_min:.2f}")

    if str(injection_risk).upper() == "HIGH":
        reasons.append("prompt_injection_flagged")

    needs_review = bool(reasons) or not bool(cfg.get("auto_pass_enabled", False))
    if not reasons and not cfg.get("auto_pass_enabled", False):
        reasons.append("auto_pass_disabled")

    return {
        "review_status": "NEEDS_HUMAN_REVIEW" if needs_review else "READY",
        "needs_human_review": needs_review,
        "reasons": reasons,
        "field_bands": field_bands,
        "policy": {
            "high_min": high_min,
            "medium_min": float(cfg["medium_min"]),
            "auto_pass_enabled": bool(cfg.get("auto_pass_enabled", False)),
        },
    }
