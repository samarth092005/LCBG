"""Read-only agent tool registry (10_AGENTS.md §1). No tool writes to SAP or sends email."""

from __future__ import annotations

ALLOWED_TOOLS = [
    "get_instrument",
    "list_instruments",
    "get_limits",
    "get_breaks",
    "get_documents",
    "create_proposal",
]

FORBIDDEN_TOOL_SUBSTRINGS = ("sap_write", "send_email", "post_sap", "delete_", "mutat")


def assert_read_only_registry(tool_names: list[str] = ALLOWED_TOOLS) -> bool:
    for name in tool_names:
        low = name.lower()
        for bad in FORBIDDEN_TOOL_SUBSTRINGS:
            if bad in low:
                raise ValueError(f"Forbidden tool detected in agent registry: {name}")
    return True
