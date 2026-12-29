"""Pure financial & date calculations matching 16_CALCULATIONS_AND_METRICS.md.

Conventions:
- Money in INR rounded to 2 decimals (paise) at the end of each calculation (ROUND_HALF_UP).
- Day count: Actual/365 default for INR and Indian bank commissions; Actual/360 optional for FX interest.
- Inclusive day counting (+1) where stated (commission periods default True).
- Rates stored as fractions per year (1.2% = 0.012).
"""

from __future__ import annotations

import calendar
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal, ROUND_HALF_UP
from typing import Iterable, Optional, Set, Tuple

CRORE = Decimal("10000000")
LAKH = Decimal("100000")


def _d(value: float | int | str | Decimal) -> Decimal:
    return value if isinstance(value, Decimal) else Decimal(str(value))


def r2(value: Decimal) -> Decimal:
    return value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def r1(value: Decimal) -> Decimal:
    return value.quantize(Decimal("0.1"), rounding=ROUND_HALF_UP)


# ---------------------------------------------------------------------------
# 1. Amounts & exposure
# ---------------------------------------------------------------------------

def inr_value(amount: float | Decimal, fx_rate: float | Decimal = 1) -> Decimal:
    """§1.1 amount_inr = amount * fx_rate(currency, as_of)."""
    return r2(_d(amount) * _d(fx_rate))


def fx_settlement_impact(
    fc_amount: float | Decimal,
    booked_fx_rate: float | Decimal,
    actual_fx_rate: float | Decimal,
    *,
    is_import: bool = True,
) -> dict:
    """Calculate realised FX gain/loss (INR) between booked rate and actual settlement TT/forward rate.

    Positive `fx_diff_inr` = FX gain (favourable); negative = FX loss (adverse).
    """
    booked_inr = inr_value(fc_amount, booked_fx_rate)
    actual_inr = inr_value(fc_amount, actual_fx_rate)
    # Import LC: paying fewer INR than booked is a gain; Export LC: receiving more INR is a gain.
    diff = r2((booked_inr - actual_inr) if is_import else (actual_inr - booked_inr))
    return {
        "booked_inr": booked_inr,
        "actual_inr": actual_inr,
        "fx_diff_inr": diff,
        "outcome": "GAIN" if diff > 0 else ("LOSS" if diff < 0 else "NEUTRAL"),
    }


def lc_drawable_metrics(
    amount: float | Decimal,
    tolerance_pct: float | Decimal,
    drawings: Iterable[float | Decimal],
    accepted_not_paid: float | Decimal = 0,
    open_for_presentation: bool = True,
) -> dict[str, Decimal]:
    """§1.2 & §1.3 LC max drawable, utilised, unutilised, outstanding."""
    max_drawable = _d(amount) * (Decimal("1") + _d(tolerance_pct))
    utilised = sum((_d(x) for x in drawings), Decimal("0"))
    unutilised = max(Decimal("0"), max_drawable - utilised)
    outstanding = (unutilised if open_for_presentation else Decimal("0")) + _d(accepted_not_paid)
    return {
        "max_drawable": r2(max_drawable),
        "utilised": r2(utilised),
        "unutilised": r2(unutilised),
        "outstanding": r2(outstanding),
    }


def bg_exposure(current_amount: float | Decimal, invoked_paid: float | Decimal = 0) -> Decimal:
    """§1.4 bg_exposure = bg_current_amount - invoked_paid_amount."""
    return r2(max(Decimal("0"), _d(current_amount) - _d(invoked_paid)))


# ---------------------------------------------------------------------------
# 2. Limits & concentration
# ---------------------------------------------------------------------------

def utilisation_metrics(sanctioned: float | Decimal, used: float | Decimal) -> dict[str, Decimal]:
    """§2.2 headroom & utilisation % (1 decimal)."""
    s = _d(sanctioned)
    u = _d(used)
    headroom = s - u
    pct = (u / s * Decimal("100")) if s > 0 else Decimal("0")
    return {"headroom": r2(headroom), "utilisation_pct": r1(pct)}


def available_with_interchange(
    sub_headroom: float | Decimal,
    other_headroom: float | Decimal,
    total_headroom: float | Decimal,
    interchangeable: bool,
    interchange_cap: Optional[float | Decimal] = None,
) -> Decimal:
    """§2.3 available_for_BG = BG_headroom + min(LC_headroom, interchange_cap), capped at total_headroom."""
    sh = _d(sub_headroom)
    if not interchangeable:
        return r2(min(sh, _d(total_headroom)))
    other = max(Decimal("0"), _d(other_headroom))
    cap = _d(interchange_cap) if interchange_cap is not None else other
    available = sh + min(other, cap)
    return r2(min(available, _d(total_headroom)))


# ---------------------------------------------------------------------------
# 3. Commission, GST, wasted commission, annual cost, stamp duty
# ---------------------------------------------------------------------------

def commission_for_period(
    base_amount_inr: float | Decimal,
    rate: float | Decimal,
    period_from: date,
    period_to: date,
    day_count: int = 365,
    inclusive: bool = True,
    min_commission_inr: float | Decimal = 0,
) -> Decimal:
    """§3.1 commission = base_amount_inr * rate * days / day_count (min commission floor)."""
    days = (period_to - period_from).days + (1 if inclusive else 0)
    if days <= 0:
        return Decimal("0.00")
    raw = _d(base_amount_inr) * _d(rate) * Decimal(days) / Decimal(day_count)
    comm = r2(raw)
    min_c = r2(_d(min_commission_inr))
    return max(comm, min_c)


def gst_split(
    commission_inr: float | Decimal,
    gst_rate: float | Decimal = Decimal("0.18"),
    inter_state: bool = False,
) -> dict[str, Decimal]:
    """§3.2 GST split: CGST = round(gst/2, 2), SGST = gst - CGST (remainder paisa to SGST)."""
    comm = r2(_d(commission_inr))
    gst = r2(comm * _d(gst_rate))
    if inter_state:
        cgst = Decimal("0.00")
        sgst = Decimal("0.00")
        igst = gst
    else:
        cgst = r2(gst / Decimal("2"))
        sgst = r2(gst - cgst)
        igst = Decimal("0.00")
    return {
        "commission": comm,
        "gst": gst,
        "cgst": cgst,
        "sgst": sgst,
        "igst": igst,
        "total": r2(comm + gst),
    }


def commission_wasted(
    amount_inr: float | Decimal,
    rate: float | Decimal,
    waste_start: date,
    as_of: date,
    gst_rate: float | Decimal = Decimal("0.18"),
    day_count: int = 365,
) -> Decimal:
    """§3.7 commission_wasted = amount_inr * rate * (today - waste_start) / 365 * (1 + gst_rate)."""
    days = (as_of - waste_start).days
    if days <= 0:
        return Decimal("0.00")
    val = _d(amount_inr) * _d(rate) * Decimal(days) / Decimal(day_count) * (Decimal("1") + _d(gst_rate))
    return r2(val)


def yearly_commission_avoided(
    amount_inr: float | Decimal,
    rate: float | Decimal,
    gst_rate: float | Decimal = Decimal("0.18"),
) -> Decimal:
    """§7 yearly_commission_avoided = amount_inr * rate * (1 + gst_rate)."""
    return r2(_d(amount_inr) * _d(rate) * (Decimal("1") + _d(gst_rate)))


def annual_cost(
    amount_inr: float | Decimal,
    rate: float | Decimal,
    required_margin_inr: float | Decimal,
    gst_rate: float | Decimal = Decimal("0.18"),
    cost_of_funds: float | Decimal = Decimal("0.09"),
    fd_rate: float | Decimal = Decimal("0.065"),
) -> Decimal:
    """§3.8 annual_cost = amount * rate * (1 + gst) + required_margin * (cost_of_funds - fd_rate)."""
    comm_cost = _d(amount_inr) * _d(rate) * (Decimal("1") + _d(gst_rate))
    opp_cost = _d(required_margin_inr) * max(Decimal("0"), _d(cost_of_funds) - _d(fd_rate))
    return r2(comm_cost + opp_cost)


def stamp_duty(
    amount_inr: float | Decimal,
    pct: Optional[float | Decimal] = None,
    min_inr: Optional[float | Decimal] = None,
    max_inr: Optional[float | Decimal] = None,
    flat_inr: Optional[float | Decimal] = None,
) -> Decimal:
    """§3.5 stamp = clamp(amount * pct, min, max); or flat if specified. No GST."""
    if flat_inr is not None:
        return r2(_d(flat_inr))
    val = _d(amount_inr) * _d(pct or 0)
    if min_inr is not None:
        val = max(val, _d(min_inr))
    if max_inr is not None:
        val = min(val, _d(max_inr))
    return r2(val)


def commission_break_check(
    expected_inr: float | Decimal,
    charged_inr: float | Decimal,
    tolerance_pct: float | Decimal = Decimal("0.01"),
    min_inr: float | Decimal = Decimal("100"),
) -> Tuple[bool, Decimal]:
    """§3.6 break if |diff| > max(expected * tolerance_pct, min_inr)."""
    exp = _d(expected_inr)
    chg = _d(charged_inr)
    diff = r2(chg - exp)
    threshold = max(exp * _d(tolerance_pct), _d(min_inr))
    return abs(diff) > threshold, diff


# ---------------------------------------------------------------------------
# 4. Margin
# ---------------------------------------------------------------------------

def required_margin(current_amount_inr: float | Decimal, margin_pct: float | Decimal) -> Decimal:
    """§4 required_margin = current_amount_inr * margin_pct."""
    return r2(_d(current_amount_inr) * _d(margin_pct))


def margin_break_check(
    margin_held_inr: float | Decimal,
    required_margin_inr: float | Decimal,
    tolerance_pct: float | Decimal = Decimal("0.01"),
) -> Tuple[bool, Decimal]:
    """§4 R5 break if |gap| > 1% of required_margin (or > 1 INR if required is 0)."""
    held = _d(margin_held_inr)
    req = _d(required_margin_inr)
    gap = r2(held - req)
    threshold = req * _d(tolerance_pct) if req > 0 else Decimal("1")
    return abs(gap) > threshold, gap


# ---------------------------------------------------------------------------
# 5. Dates & UCP 600 rules
# ---------------------------------------------------------------------------

def add_months(d: date, months: int) -> date:
    """Calendar month addition handling 29 Feb / month-end safely (EX-27)."""
    month = d.month - 1 + months
    year = d.year + month // 12
    month = month % 12 + 1
    last_day = calendar.monthrange(year, month)[1]
    return date(year, month, min(d.day, last_day))


def is_indian_bank_holiday(d: date, extra_holidays: Optional[Set[date]] = None) -> bool:
    """Sunday, 2nd/4th Saturday, or listed national holiday."""
    if d.weekday() == 6:  # Sunday
        return True
    if d.weekday() == 5:  # Saturday: 2nd or 4th
        nth = (d.day - 1) // 7 + 1
        if nth in (2, 4):
            return True
    if extra_holidays and d in extra_holidays:
        return True
    return False


def next_banking_day(d: date, holidays: Optional[Set[date]] = None) -> date:
    """UCP 600 Art. 29: move forward to the next banking day if holiday."""
    cur = d
    while is_indian_bank_holiday(cur, holidays):
        cur += timedelta(days=1)
    return cur


def add_banking_days(start: date, n: int, holidays: Optional[Set[date]] = None) -> date:
    """Add n banking days (e.g. UCP 600 Art. 14b: 5 banking days examination)."""
    cur = start
    added = 0
    while added < n:
        cur += timedelta(days=1)
        if not is_indian_bank_holiday(cur, holidays):
            added += 1
    return cur


def presentation_deadline(latest_shipment: date, presentation_days: int, end_date: date) -> date:
    """UCP 600 Art. 14c: min(latest_shipment + presentation_days, end_date)."""
    return min(latest_shipment + timedelta(days=presentation_days), end_date)


def bg_validity_from_tenor(start: date, validity_months: int, claim_period_months: int = 0) -> Tuple[date, date]:
    """'Valid N months plus M months claim period' -> (start + N months - 1 day, end + M months)."""
    end = add_months(start, validity_months) - timedelta(days=1)
    claim_expiry = add_months(end, claim_period_months) if claim_period_months > 0 else end
    return end, claim_expiry


def fx_gain_loss(fx_amount: float | Decimal, booking_rate: float | Decimal, payment_rate: float | Decimal) -> Decimal:
    """§5 fx_gain_loss = (payment_rate - booking_rate) * fx_amount (+ = loss for importer)."""
    return r2((_d(payment_rate) - _d(booking_rate)) * _d(fx_amount))


def upas_interest(
    amount: float | Decimal,
    rate: float | Decimal,
    usance_days: int,
    day_count: int = 360,
) -> Decimal:
    """§5 interest_upas = amount * rate * usance_days / (360|365)."""
    if usance_days <= 0:
        return Decimal("0.00")
    return r2(_d(amount) * _d(rate) * Decimal(usance_days) / Decimal(day_count))


# ---------------------------------------------------------------------------
# 6. Indian formatting helpers
# ---------------------------------------------------------------------------

def format_inr_short(amount_inr: float | Decimal) -> str:
    """Format INR in crore/lakh per DESIGN.md §8."""
    v = _d(amount_inr)
    if abs(v) >= CRORE:
        return f"Rs {r2(v / CRORE):.2f} cr"
    return f"Rs {r2(v / LAKH):.2f} L"


def working_days_between(start: date, end: date, holidays: Optional[Set[date]] = None) -> int:
    if end <= start:
        return 0
    cur = start + timedelta(days=1)
    count = 0
    while cur <= end:
        if not is_indian_bank_holiday(cur, holidays):
            count += 1
        cur += timedelta(days=1)
    return count
