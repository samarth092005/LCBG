"""Phase 1 — YAML Config Layer & Safe AST Expression Evaluator (ZERO eval!)."""

from __future__ import annotations

import ast
import operator
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional

import yaml

CONFIG_DIR = Path(__file__).resolve().parents[3] / "config"

_OPS = {
    ast.Eq: operator.eq,
    ast.NotEq: operator.ne,
    ast.Lt: operator.lt,
    ast.LtE: operator.le,
    ast.Gt: operator.gt,
    ast.GtE: operator.ge,
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
}

_FUNCS = {"min": min, "max": max, "abs": abs}


def safe_eval_expr(expr: str, ctx: Dict[str, Any]) -> bool:
    """Evaluate a whitelisted rule expression via ast.parse — NEVER calls Python eval()."""
    tree = ast.parse(expr, mode="eval")

    def _walk(node: ast.AST) -> Any:
        if isinstance(node, ast.Expression):
            return _walk(node.body)
        if isinstance(node, ast.Constant):
            return node.value
        if isinstance(node, ast.Name):
            if node.id not in ctx:
                raise KeyError(node.id)
            return ctx[node.id]
        if isinstance(node, ast.BinOp) and type(node.op) in _OPS:
            return _OPS[type(node.op)](_walk(node.left), _walk(node.right))
        if isinstance(node, ast.Compare) and len(node.ops) == 1 and type(node.ops[0]) in _OPS:
            return _OPS[type(node.ops[0])](_walk(node.left), _walk(node.comparators[0]))
        if isinstance(node, ast.BoolOp):
            if isinstance(node.op, ast.And):
                return all(_walk(v) for v in node.values)
            if isinstance(node.op, ast.Or):
                return any(_walk(v) for v in node.values)
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in _FUNCS:
            return _FUNCS[node.func.id](*[_walk(a) for a in node.args])
        raise ValueError(f"Disallowed expression construct: {ast.dump(node)}")

    return bool(_walk(tree))


@dataclass
class RuleEvalResult:
    rule_id: str
    status: str  # PASS | FAIL | NEEDS_REVIEW | NA
    severity: str
    message: str
    source: str
    fix: List[str]


def load_thresholds(config_dir: Path = CONFIG_DIR) -> Dict[str, Any]:
    path = config_dir / "thresholds.yaml"
    return yaml.safe_load(path.read_text(encoding="utf-8")) if path.exists() else {}


def load_rules(config_dir: Path = CONFIG_DIR) -> List[Dict[str, Any]]:
    path = config_dir / "rules.yaml"
    data = yaml.safe_load(path.read_text(encoding="utf-8")) if path.exists() else {}
    return data.get("rules") or []


def evaluate_config_rules(
    kind: str,
    inputs: Dict[str, Any],
    *,
    thresholds: Optional[Dict[str, Any]] = None,
    rules: Optional[List[Dict[str, Any]]] = None,
) -> List[RuleEvalResult]:
    """Run every YAML rule against inputs. Unknown/missing input -> NEEDS_REVIEW (never PASS)."""
    th = thresholds if thresholds is not None else load_thresholds()
    rule_list = rules if rules is not None else load_rules()
    ctx = {**th, **inputs}
    results: List[RuleEvalResult] = []

    for r in rule_list:
        applies = r.get("applies_to") or []
        if applies and kind not in applies:
            results.append(RuleEvalResult(r["id"], "NA", r.get("severity", "INFO"), f"Not applicable to {kind}", r.get("source", ""), []))
            continue

        missing = [k for k in (r.get("inputs") or []) if k not in ctx or ctx[k] is None]
        if missing:
            results.append(RuleEvalResult(
                r["id"],
                r.get("on_missing_input", "NEEDS_REVIEW"),
                r.get("severity", "WARNING"),
                f"Missing input(s): {', '.join(missing)}",
                r.get("source", ""),
                r.get("fix") or [],
            ))
            continue

        passed = safe_eval_expr(r["check"], ctx)
        results.append(RuleEvalResult(
            r["id"],
            "PASS" if passed else "FAIL",
            r.get("severity", "DISCREPANT"),
            "Passed" if passed else r.get("message", "Rule failed"),
            r.get("source", ""),
            [] if passed else (r.get("fix") or []),
        ))
    return results
