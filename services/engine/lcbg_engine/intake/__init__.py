"""Optional email and watched-folder document intake (disabled by default)."""

from lcbg_engine.intake.email_intake import (
    ALLOWED_EXTENSIONS,
    MAX_FILE_BYTES,
    IntakeConfigError,
    IntakeItem,
    IntakeSettings,
    load_intake_settings,
    run_email_intake,
)

__all__ = [
    "ALLOWED_EXTENSIONS",
    "MAX_FILE_BYTES",
    "IntakeConfigError",
    "IntakeItem",
    "IntakeSettings",
    "load_intake_settings",
    "run_email_intake",
]
