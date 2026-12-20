#!/usr/bin/env python3
"""EP59 "The Deposit Warden" -- independent second implementation (cleanroom).

Built ONLY from SPEC.md. Integer arithmetic everywhere: money is integer
cents, dates are integer day counts since the civil epoch 1970-01-01.
No floats touch money or percent math.

CLI:
    python3 checker.py <payrolls.csv> <deposits.csv> ['<settings json>']

Module API:
    audit(payroll_csv_text, deposit_csv_text, settings_dict_or_None) -> report dict
"""

import csv
import io
import json
import re
import sys

# ---------------------------------------------------------------------------
# Integer helpers (the spec's law: halfUpDiv(a,b) = floor((2a+b)/(2b)))
# ---------------------------------------------------------------------------


def halfUpDiv(a, b):
    return (2 * a + b) // (2 * b)


def pct_tenths(delta, base):
    """sign * halfUpDiv(|delta| * 1000, base); 0 when base is 0."""
    if base == 0:
        return 0
    sign = -1 if delta < 0 else 1
    return sign * halfUpDiv(abs(delta) * 1000, base)


# ---------------------------------------------------------------------------
# Dates: civil-calendar day counts (Howard Hinnant's algorithms), integer only
# ---------------------------------------------------------------------------


def days_from_civil(y, m, d):
    y -= 1 if m <= 2 else 0
    era = (y if y >= 0 else y - 399) // 400
    yoe = y - era * 400
    doy = (153 * (m + (9 if m <= 2 else -3)) + 2) // 5 + d - 1
    doe = yoe * 365 + yoe // 4 - yoe // 100 + doy
    return era * 146097 + doe - 719468


def civil_from_days(z):
    z += 719468
    era = (z if z >= 0 else z - 146096) // 146097
    doe = z - era * 146097
    yoe = (doe - doe // 1460 + doe // 36524 - doe // 146096) // 365
    y = yoe + era * 400
    doy = doe - (365 * yoe + yoe // 4 - yoe // 100)
    mp = (5 * doy + 2) // 153
    d = doy - (153 * mp + 2) // 5 + 1
    m = mp + (3 if mp < 10 else -9)
    return (y + (1 if m <= 2 else 0), m, d)


def day_of_week(days):
    """(days + 4) mod 7 with 0=Sunday .. 6=Saturday (1970-01-01 -> 4, Thursday)."""
    return (days + 4) % 7


def iso(days):
    y, m, d = civil_from_days(days)
    return "%04d-%02d-%02d" % (y, m, d)


_DATE_RE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})$")


def _is_leap(y):
    return (y % 4 == 0 and y % 100 != 0) or y % 400 == 0


_MDAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]


def parse_date(text):
    """YYYY-MM-DD, a real calendar date (leap rules). Returns day count or None."""
    m = _DATE_RE.match(text)
    if not m:
        return None
    y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
    if mo < 1 or mo > 12:
        return None
    dim = _MDAYS[mo - 1] + (1 if (mo == 2 and _is_leap(y)) else 0)
    if d < 1 or d > dim:
        return None
    return days_from_civil(y, mo, d)


# Federal legal holidays baked in (the spec's table, verbatim)
_HOLIDAY_ISO = [
    "2025-12-25", "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-16",
    "2026-05-25", "2026-06-19", "2026-07-03", "2026-09-07", "2026-10-12",
    "2026-11-11", "2026-11-26", "2026-12-25", "2027-01-01", "2027-01-18",
]
HOLIDAYS = set()
for _s in _HOLIDAY_ISO:
    _m = _DATE_RE.match(_s)
    HOLIDAYS.add(days_from_civil(int(_m.group(1)), int(_m.group(2)), int(_m.group(3))))

PAY_WINDOW_LO = days_from_civil(2025, 12, 1)
PAY_WINDOW_HI = days_from_civil(2026, 12, 31)
DEP_WINDOW_LO = days_from_civil(2025, 12, 1)
DEP_WINDOW_HI = days_from_civil(2027, 1, 31)


def business_roll(d):
    while day_of_week(d) == 6 or day_of_week(d) == 0 or d in HOLIDAYS:
        d += 1
    return d


# ---------------------------------------------------------------------------
# Money: optional $, thousands commas, 1-2 decimals; negative -> unreadable
# ---------------------------------------------------------------------------

_MONEY_RE = re.compile(r"^\s*\$?\s*(-?)([0-9][0-9,]*)(?:\.([0-9]{1,2}))?\s*$")


def parse_money(text):
    """Returns integer cents or None (unreadable, including negative)."""
    m = _MONEY_RE.match(text)
    if not m:
        return None
    if m.group(1) == "-":
        return None
    whole = int(m.group(2).replace(",", ""))
    frac = m.group(3)
    if frac is None:
        cents = 0
    elif len(frac) == 1:
        cents = int(frac) * 10
    else:
        cents = int(frac)
    return whole * 100 + cents


# ---------------------------------------------------------------------------
# Due date of a payday's deposit
# ---------------------------------------------------------------------------

# day-of-week (0=Sun..6=Sat) -> days to add before businessRoll (semiweekly)
# Wed/Thu/Fri -> following Wednesday (+7/+6/+5); Sat/Sun/Mon/Tue -> following
# Friday (+6/+5/+4/+3).
_SEMIWEEKLY_ADD = {3: 7, 4: 6, 5: 5, 6: 6, 0: 5, 1: 4, 2: 3}


def due_date(pay_days, schedule):
    if schedule == "monthly":
        y, m, _ = civil_from_days(pay_days)
        if m == 12:
            y, m = y + 1, 1
        else:
            m += 1
        return business_roll(days_from_civil(y, m, 15))
    # semiweekly (default)
    return business_roll(pay_days + _SEMIWEEKLY_ADD[day_of_week(pay_days)])


# ---------------------------------------------------------------------------
# CSV ingestion
# ---------------------------------------------------------------------------


def _read_table(text, required, file_label):
    """Parse CSV text. Returns list of row dicts:
    {line, cells: {colname: trimmed value}}. Raises ValueError when a
    required column is missing. Header is line 1; first data row is line 2.
    Blank rows are skipped and not counted."""
    reader = csv.reader(io.StringIO(text))
    header = None
    rows = []
    for raw in reader:
        if all((c or "").strip() == "" for c in raw):
            continue  # skip fully blank rows
        if header is None:
            header = {}
            for idx, name in enumerate(raw):
                key = (name or "").strip().lower()
                if key and key not in header:
                    header[key] = idx
            for col in required:
                if col not in header:
                    raise ValueError(
                        "%s: missing required column %r" % (file_label, col)
                    )
            continue
        cells = {}
        for col, idx in header.items():
            cells[col] = (raw[idx] if idx < len(raw) else "").strip()
        rows.append({"line": reader.line_num, "cells": cells})
    if header is None:
        raise ValueError("%s: no readable rows at all" % file_label)
    return rows


# ---------------------------------------------------------------------------
# The audit engine
# ---------------------------------------------------------------------------

DEFAULT_SETTINGS = {"schedule": "semiweekly", "match": "oldest", "floor": 0}


def _tier(days_late):
    if days_late <= 0:
        return 0
    if days_late <= 5:
        return 2
    if days_late <= 15:
        return 5
    return 10


def audit(payroll_csv_text, deposit_csv_text, settings=None):
    s = dict(DEFAULT_SETTINGS)
    if settings:
        for k in ("schedule", "match", "floor"):
            if k in settings and settings[k] is not None:
                s[k] = settings[k]
    schedule = s["schedule"] if s["schedule"] == "monthly" else "semiweekly"
    match = s["match"] if s["match"] in ("nearest", "park") else "oldest"
    floor = int(s["floor"])
    settings_echo = {"schedule": s["schedule"], "match": s["match"], "floor": floor}

    p_rows = _read_table(
        payroll_csv_text, ("payroll", "pay date", "tax due"), "payrolls"
    )
    d_rows = _read_table(
        deposit_csv_text, ("deposit", "date", "amount", "for"), "deposits"
    )

    refused = []   # {file, line, id, reason} -- payrolls first, file order
    held = []      # {file, line, id, reason}
    parked = []    # {line, id, amount, reason} -- deposits only, file order

    # ---- payroll rows: refuse unreadable, then hold duplicates ----
    p_valid = []
    for row in p_rows:
        c = row["cells"]
        pid = c["payroll"]
        line = row["line"]
        if pid == "":
            refused.append({"file": "payrolls", "line": line, "id": pid,
                            "reason": "empty payroll id"})
            continue
        pd = parse_date(c["pay date"])
        if pd is None:
            refused.append({"file": "payrolls", "line": line, "id": pid,
                            "reason": "unreadable pay date (YYYY-MM-DD, a real "
                                      "calendar date, required)"})
            continue
        if pd < PAY_WINDOW_LO or pd > PAY_WINDOW_HI:
            refused.append({"file": "payrolls", "line": line, "id": pid,
                            "reason": "pay date outside the window this page "
                                      "knows the federal holiday calendar for"})
            continue
        amt = parse_money(c["tax due"])
        if amt is None or amt < 1:
            refused.append({"file": "payrolls", "line": line, "id": pid,
                            "reason": "unreadable tax due (money >= $0.01 "
                                      "required)"})
            continue
        p_valid.append({"line": line, "id": pid, "payDate": pd, "liability": amt})

    p_id_count = {}
    for r in p_valid:
        p_id_count[r["id"]] = p_id_count.get(r["id"], 0) + 1
    kept_payrolls = []
    held_p = 0
    for r in p_valid:
        if p_id_count[r["id"]] > 1:
            held.append({"file": "payrolls", "line": r["line"], "id": r["id"],
                         "reason": "duplicate payroll id — all copies held"})
            held_p += 1
        else:
            kept_payrolls.append(r)

    # ---- deposit rows: refuse unreadable, hold duplicates, park bad "For" ----
    d_valid = []
    for row in d_rows:
        c = row["cells"]
        did = c["deposit"]
        line = row["line"]
        if did == "":
            refused.append({"file": "deposits", "line": line, "id": did,
                            "reason": "empty deposit id"})
            continue
        dd = parse_date(c["date"])
        if dd is None:
            refused.append({"file": "deposits", "line": line, "id": did,
                            "reason": "unreadable date (YYYY-MM-DD, a real "
                                      "calendar date, required)"})
            continue
        if dd < DEP_WINDOW_LO or dd > DEP_WINDOW_HI:
            refused.append({"file": "deposits", "line": line, "id": did,
                            "reason": "date outside the window this page knows "
                                      "the federal holiday calendar for"})
            continue
        amt = parse_money(c["amount"])
        if amt is None or amt < 1:
            refused.append({"file": "deposits", "line": line, "id": did,
                            "reason": "unreadable amount (money >= $0.01 "
                                      "required)"})
            continue
        d_valid.append({"line": line, "id": did, "date": dd, "amount": amt,
                        "for": c["for"]})

    d_id_count = {}
    for r in d_valid:
        d_id_count[r["id"]] = d_id_count.get(r["id"], 0) + 1
    d_after_held = []
    held_d = 0
    for r in d_valid:
        if d_id_count[r["id"]] > 1:
            held.append({"file": "deposits", "line": r["line"], "id": r["id"],
                         "reason": "duplicate deposit id — all copies held"})
            held_d += 1
        else:
            d_after_held.append(r)

    # kept payroll lookup for "For" matching (case-insensitive after trim)
    pay_by_lower = {}
    for p in kept_payrolls:
        key = p["id"].lower()
        if key not in pay_by_lower:
            pay_by_lower[key] = p

    kept_deposits = []   # includes parked deposits (kept, but applied to nothing)
    allocatable = []
    for r in d_after_held:
        if r["for"] != "" and r["for"].lower() not in pay_by_lower:
            kept_deposits.append(r)
            parked.append({"line": r["line"], "id": r["id"], "amount": r["amount"],
                           "reason": "names a payday this file doesn't have"})
            continue
        if r["for"] == "" and match == "park":
            kept_deposits.append(r)
            parked.append({"line": r["line"], "id": r["id"], "amount": r["amount"],
                           "reason": "no payday named — this page will not guess"})
            continue
        kept_deposits.append(r)
        allocatable.append(r)

    # ---- "no readable rows at all" guards ----
    if len(kept_payrolls) + held_p == 0:
        raise ValueError("payrolls: no readable rows at all")
    if len(kept_deposits) + held_d == 0:
        raise ValueError("deposits: no readable rows at all")

    # ---- asOf: the newest kept date in either file ----
    kept_dates = [p["payDate"] for p in kept_payrolls] + \
                 [d["date"] for d in kept_deposits]
    if not kept_dates:
        raise ValueError("no readable rows at all")
    as_of = max(kept_dates)

    # ---- allocation ----
    for p in kept_payrolls:
        p["remaining"] = p["liability"]
        p["portions"] = []      # allocated portions: (amount, deposit date)
        p["overpaid"] = 0

    ordered = sorted(allocatable, key=lambda r: (r["date"], r["id"]))
    fifo = sorted(kept_payrolls, key=lambda p: (p["payDate"], p["id"]))
    unapplied = 0
    for dep in ordered:
        if dep["for"] != "":
            target = pay_by_lower[dep["for"].lower()]
            applied = min(dep["amount"], target["remaining"])
            if applied > 0:
                target["portions"].append({"amount": applied, "date": dep["date"]})
                target["remaining"] -= applied
            excess = dep["amount"] - applied
            if excess > 0:
                target["overpaid"] += excess
        else:
            money = dep["amount"]
            if match == "nearest":
                pool = [p for p in kept_payrolls
                        if p["payDate"] <= dep["date"] and p["remaining"] > 0]
                pool.sort(key=lambda p: (p["payDate"], p["id"]), reverse=True)
            else:  # oldest
                pool = [p for p in fifo if p["remaining"] > 0]
            for p in pool:
                if money <= 0:
                    break
                applied = min(money, p["remaining"])
                if applied > 0:
                    p["portions"].append({"amount": applied, "date": dep["date"]})
                    p["remaining"] -= applied
                    money -= applied
            if money > 0:
                unapplied += money

    # ---- judging ----
    verdict_counts = {"ON TIME": 0, "LATE": 0, "SHORT": 0, "NEVER DEPOSITED": 0,
                      "SAFE-HARBOR SHORT": 0, "NOT DUE YET": 0}
    payroll_reports = []
    total_liability = 0
    total_allocated = 0
    total_overpaid = 0
    outstanding_money = 0
    exposure = 0
    small_stuff_exposure = 0
    small_stuff_count = 0
    conservation_ok = True

    for p in kept_payrolls:
        due = due_date(p["payDate"], schedule)
        liability = p["liability"]
        allocated = liability - p["remaining"]
        remainder = p["remaining"]
        total_liability += liability
        total_allocated += allocated
        total_overpaid += p["overpaid"]
        outstanding_money += remainder

        portions_out = []
        any_late_alloc = False
        for por in p["portions"]:
            d_late = por["date"] - due
            if d_late <= 0:
                portions_out.append({"amount": por["amount"],
                                     "date": iso(por["date"]),
                                     "daysLate": 0, "tierPct": 0, "penalty": 0})
            else:
                any_late_alloc = True
                t = _tier(d_late)
                pen = halfUpDiv(por["amount"] * t, 100)
                portions_out.append({"amount": por["amount"],
                                     "date": iso(por["date"]),
                                     "daysLate": d_late, "tierPct": t,
                                     "penalty": pen})

        safe_harbor_rem = 0
        not_due_yet = due >= as_of
        if not not_due_yet and remainder > 0:
            # SPEC pin (head-to-head #1): the harbor is a SHORTFALL rule — it applies only when
            # something was deposited; a NEVER DEPOSITED payroll gets no harbor, whatever its size.
            harbor_line = max(10000, halfUpDiv(liability * 2, 100))
            if allocated > 0 and remainder <= harbor_line:
                safe_harbor_rem = remainder
            else:
                d_late = as_of - due
                t = _tier(d_late)
                pen = halfUpDiv(remainder * t, 100)
                portions_out.append({"amount": remainder, "date": None,
                                     "daysLate": d_late, "tierPct": t,
                                     "penalty": pen})

        # verdict ladder, first match wins
        if not_due_yet:
            verdict = "NOT DUE YET"
        elif allocated == 0:
            verdict = "NEVER DEPOSITED"
        elif remainder > 0 and safe_harbor_rem == 0:
            verdict = "SHORT"
        elif any_late_alloc:
            verdict = "LATE"
        elif safe_harbor_rem > 0:
            verdict = "SAFE-HARBOR SHORT"
        else:
            verdict = "ON TIME"
        verdict_counts[verdict] += 1

        penalty = sum(x["penalty"] for x in portions_out)
        worst_days = 0
        worst_tier = 0
        for x in portions_out:
            if x["penalty"] > 0 and x["daysLate"] > worst_days:
                worst_days = x["daysLate"]
                worst_tier = x["tierPct"]

        small = penalty > 0 and penalty < floor
        if small:
            small_stuff_count += 1
            small_stuff_exposure += penalty
        else:
            exposure += penalty

        # conservation check for this payroll, to the cent
        alloc_sum = sum(x["amount"] for x in portions_out if x["date"] is not None)
        out_sum = sum(x["amount"] for x in portions_out if x["date"] is None)
        ndy_rem = remainder if (not_due_yet) else 0
        if alloc_sum + out_sum + safe_harbor_rem + ndy_rem != liability:
            conservation_ok = False

        rec = {
            "id": p["id"],
            "payDate": iso(p["payDate"]),
            "due": iso(due),
            "liability": liability,
            "allocated": allocated,
            "verdict": verdict,
            "daysLate": worst_days,
            "tierPct": worst_tier,
            "penalty": penalty,
            "smallStuff": small,
            "portions": portions_out,
            "overpaid": p["overpaid"],
            "safeHarborRemainder": safe_harbor_rem,
            "daysUntil": (due - as_of) if not_due_yet else None,
        }
        rec["_payDays"] = p["payDate"]
        rec["_dueDays"] = due
        payroll_reports.append(rec)

    payroll_reports.sort(key=lambda r: (-r["penalty"], r["_payDays"], r["id"]))

    coming_due = [r for r in payroll_reports if r["verdict"] == "NOT DUE YET"]
    coming_due.sort(key=lambda r: (r["_dueDays"], r["id"]))
    coming_due_out = [{"id": r["id"], "payDate": r["payDate"], "due": r["due"],
                       "liability": r["liability"], "allocated": r["allocated"],
                       "daysUntil": r["daysUntil"]} for r in coming_due]
    for r in payroll_reports:
        del r["_payDays"]
        del r["_dueDays"]

    parked_money = sum(x["amount"] for x in parked)
    total_deposited = sum(d["amount"] for d in kept_deposits) - parked_money

    exposure_all = exposure + small_stuff_exposure
    exposure_pct_tenths = pct_tenths(exposure, total_liability)

    # ---- self-audit ----
    one_verdict_each = True  # exactly one verdict assigned per kept payroll
    exposure_readds = (exposure + small_stuff_exposure ==
                       sum(r["penalty"] for r in payroll_reports))
    deposit_conservation = (total_deposited ==
                            total_allocated + total_overpaid + unapplied)
    refused_p = sum(1 for r in refused if r["file"] == "payrolls")
    refused_d = sum(1 for r in refused if r["file"] == "deposits")
    share_p = pct_tenths(refused_p, len(p_rows))
    share_d = pct_tenths(refused_d, len(d_rows))
    refusal_share = max(share_p, share_d)
    trusted = (one_verdict_each and conservation_ok and exposure_readds and
               deposit_conservation and share_p <= 100 and share_d <= 100)

    if not trusted:
        banner, banner_class = "DO NOT TRUST THIS AUDIT", "red"
    elif exposure_pct_tenths > 10:
        banner, banner_class = "DO NOT WAIT FOR THE NOTICE", "red"
    elif exposure_pct_tenths > 5:
        banner, banner_class = "WATCH THIS CALENDAR", "amber"
    else:
        banner, banner_class = "ON SCHEDULE", "green"

    return {
        "asOf": iso(as_of),
        "settings": settings_echo,
        "counts": {
            "payrollRows": len(p_rows),
            "depositRows": len(d_rows),
            "keptPayrolls": len(kept_payrolls),
            "keptDeposits": len(kept_deposits),
            "refusedPayrolls": refused_p,
            "refusedDeposits": refused_d,
            "heldPayrolls": held_p,
            "heldDeposits": held_d,
            "parkedDeposits": len(parked),
            "onTime": verdict_counts["ON TIME"],
            "late": verdict_counts["LATE"],
            "short": verdict_counts["SHORT"],
            "never": verdict_counts["NEVER DEPOSITED"],
            "safeHarbor": verdict_counts["SAFE-HARBOR SHORT"],
            "notDueYet": verdict_counts["NOT DUE YET"],
            "smallStuff": small_stuff_count,
        },
        "money": {
            "totalLiability": total_liability,
            "totalDeposited": total_deposited,
            "allocated": total_allocated,
            "overpaid": total_overpaid,
            "unapplied": unapplied,
            "parked": parked_money,
            "outstanding": outstanding_money,
            "exposure": exposure,
            "smallStuffExposure": small_stuff_exposure,
            "exposureAll": exposure_all,
        },
        "exposurePct_tenths": exposure_pct_tenths,
        "payrolls": payroll_reports,
        "comingDue": coming_due_out,
        "parked": parked,
        "held": held,
        "refused": refused,
        "selfAudit": {
            "oneVerdictEach": one_verdict_each,
            "conservation": conservation_ok,
            "exposureReadds": exposure_readds,
            "depositConservation": deposit_conservation,
            "refusalShare_tenths": refusal_share,
            "trusted": trusted,
        },
        "banner": banner,
        "bannerClass": banner_class,
    }


def main(argv):
    if len(argv) < 3 or len(argv) > 4:
        sys.stderr.write(
            "usage: python3 checker.py <payrolls.csv> <deposits.csv> "
            "['<settings json>']\n")
        return 2
    with open(argv[1], "r", newline="") as f:
        p_text = f.read()
    with open(argv[2], "r", newline="") as f:
        d_text = f.read()
    settings = json.loads(argv[3]) if len(argv) == 4 else None
    report = audit(p_text, d_text, settings)
    print(json.dumps(report, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
