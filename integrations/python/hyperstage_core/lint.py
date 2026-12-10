"""Turns bridge lint diagnostics into host-friendly records (grouped per node, sorted by severity)."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, List, Optional


@dataclass
class LintItem:
    code: str
    severity: str
    node_id: str
    related_node_id: Optional[str]
    message: str

    def line(self) -> str:
        rel = f" (with {self.related_node_id})" if self.related_node_id else ""
        return f"[{self.severity.upper()} {self.code}] {self.node_id}{rel}: {self.message}"


def lint_items(message: Dict[str, Any]) -> List[LintItem]:
    items = [
        LintItem(str(d.get("code", "")), str(d.get("severity", "warning")), str(d.get("nodeId", "")), d.get("relatedNodeId"), str(d.get("message", "")))
        for d in message.get("diagnostics") or []
    ]
    items.sort(key=lambda i: (0 if i.severity == "error" else 1, i.code, i.node_id))
    return items


def lint_summary(message: Dict[str, Any]) -> str:
    items = lint_items(message)
    errors = sum(1 for i in items if i.severity == "error")
    warnings = len(items) - errors
    status = "valid" if message.get("valid") else "invalid"
    return f"HyperStage lint: {status}, {errors} error(s), {warnings} warning(s) in {message.get('elapsedMs', 0)} ms (revision {message.get('revision')})"


def nodes_with_issues(message: Dict[str, Any]) -> List[str]:
    out: List[str] = []
    for item in lint_items(message):
        for nid in (item.node_id, item.related_node_id):
            if nid and nid not in out:
                out.append(nid)
    return out
