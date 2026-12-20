# EP59 — The Deposit Warden — SPEC (frozen before any implementation; tie-breaks live HERE)

A single-file offline web tool for a small employer. Paste (1) the payroll register's federal tax
summary and (2) the bank/EFTPS deposit log. Get every payday's federal deposit judged against the
deposit schedule's own calendar — on time, late (with the penalty tier it earned), short, or never
made — plus the deposits coming due next.

## What this page covers, and what it refuses to pretend to cover
- United States federal employment-tax deposits (the Form 941 kind), on the **monthly** or
  **semiweekly** deposit schedule.
- The failure-to-deposit penalty tiers it applies are the statutory ones: **2%** of the portion
  deposited 1–5 calendar days late, **5%** for 6–15 calendar days, **10%** for more than 15
  calendar days late or still undeposited. The **15% tier exists only after an IRS notice** and
  needs notice dates this page never sees — the page says so and stops at 10%.
- OUT OF SCOPE, stated in the UI: the $100,000 next-day rule; anything after an IRS notice;
  state deposits; Form 944 annual filers. The page is an early-warning calendar, not a tax filing.

## Inputs

### payrolls.csv — columns (header, case-insensitive, trimmed): Payroll, Pay Date, Tax Due
- `Payroll`: non-empty id (e.g. P-01). A payroll id that appears MORE THAN ONCE → **ALL copies
  are HELD** (refused with reason "duplicate payroll id — all copies held", order-independent).
- `Pay Date`: `YYYY-MM-DD`, a real calendar date (leap rules apply; 2026-02-30 is refused), and
  within the window **2025-12-01 .. 2026-12-31** (the page's holiday table covers due dates this
  window can produce; a date outside it → refused "pay date outside the window this page knows the
  federal holiday calendar for").
- `Tax Due`: money ≥ $0.01 — the payday's total federal deposit liability (withheld income tax +
  both halves of social security and Medicare) as the payroll report states it. Unreadable or
  < 0.01 → refused.

### deposits.csv — columns: Deposit, Date, Amount, For
- `Deposit`: non-empty id. Duplicate id → ALL copies HELD (order-independent).
- `Date`: `YYYY-MM-DD`, real, within **2025-12-01 .. 2027-01-31**; else refused.
- `Amount`: money ≥ $0.01; else refused.
- `For`: optional payroll id. Matched case-insensitively after trimming. A non-blank `For` that
  matches no kept payroll id → the deposit is **PARKED** loud ("names a payday this file doesn't
  have"), applied to nothing, listed with its money.

Money parsing (both implementations, exactly): optional `$`, thousands commas allowed, 1–2
decimals; regex `^\s*\$?\s*(-?)([0-9][0-9,]*)(?:\.([0-9]{1,2}))?\s*$`; negative → unreadable
(refused). All money in INTEGER CENTS.

## Dates (both implementations, exactly)
- daysSinceEpoch via the standard civil-calendar algorithm; day of week =
  `(daysSinceEpoch + 4) mod 7` with 0=Sunday … 6=Saturday (1970-01-01 → 4 = Thursday).
- **Federal legal holidays baked in (the table, verbatim):** 2025-12-25 · 2026-01-01 ·
  2026-01-19 · 2026-02-16 · 2026-04-16 (District of Columbia Emancipation Day — it moves federal
  tax deadlines) · 2026-05-25 · 2026-06-19 · 2026-07-03 (July 4 observed) · 2026-09-07 ·
  2026-10-12 · 2026-11-11 · 2026-11-26 · 2026-12-25 · 2027-01-01 · 2027-01-18.
- businessRoll(d): while d is Saturday, Sunday, or in the holiday table → d = d + 1 day.
- `asOf` = the newest kept date in either file (pay dates and deposit dates).

## The due date of a payday's deposit (setting `schedule`)
- `semiweekly` (default): pay date on Wednesday/Thursday/Friday → the following Wednesday
  (strictly after the pay date: Wed → +7, Thu → +6, Fri → +5). Pay date on Saturday/Sunday/
  Monday/Tuesday → the following Friday (Sat → +6, Sun → +5, Mon → +4, Tue → +3). Then
  businessRoll.
- `monthly`: the 15th of the month after the pay date's month, then businessRoll.

## Matching deposits to paydays
Deposits are processed in (Date ascending, Deposit id ascending — plain string compare) order,
after HELD/refused/PARKED rows are removed. Result is identical under any input row order.
- A deposit with `For` = a kept payroll id allocates to THAT payroll only:
  `applied = min(deposit amount, payroll's remaining liability)`; any excess on that deposit →
  the payroll's **OVERPAID** credit (in-your-favor shelf; never reallocated).
- A deposit with blank `For` follows the **match setting** (an assumption the owner chooses — the
  page labels it as an assumption, not law):
  - `oldest` (default): allocate to the oldest payday (earliest pay date, ties by payroll id
    ascending) with remaining liability; split across paydays until the money runs out.
  - `nearest`: allocate to the LATEST payday whose pay date ≤ the deposit's date with remaining
    liability, then the next-latest, and so on; money left when no such payday remains →
    **UNAPPLIED** shelf.
  - `park`: blank-`For` deposits are PARKED loud ("no payday named — this page will not guess"),
    applied to nothing.
  - `oldest` leftover after every liability is full → UNAPPLIED shelf.
- Each allocation remembers the deposit's Date (the portion's deposited-on date).

## Judging each kept payroll (one verdict per payroll; the ladder, worst first)
Portions of the payroll's liability: each allocation is a portion with its deposit date; the
unallocated remainder (if any) is a portion "still outstanding" measured at `asOf`.
- daysLate(portion) = portionDate − dueDate in calendar days (outstanding → asOf − dueDate);
  ≤ 0 → on time.
- tier: 1–5 → 2% · 6–15 → 5% · >15 → 10%. penalty(portion) = halfUpDiv(portion × tierPct, 100)
  where halfUpDiv(a,b) = floor((2a+b)/(2b)) and tierPct ∈ {2,5,10}.
- **Safe harbor (IRS shortfall rule):** the harbor is a SHORTFALL rule — it applies only when
  something was deposited (allocated > 0); a NEVER DEPOSITED payroll gets no harbor, whatever its
  size. When it applies: an outstanding remainder ≤ max($100, 2% of the payroll's
  liability, the 2% via halfUpDiv(liability×2,100)) is NOT penalized; it goes on the **MAKE-UP
  shelf** ("inside the shortfall safe harbor — make it up with the next deposit"). A remainder
  above that line is penalized like any outstanding portion.
- Verdict ladder (first match wins):
  1. **NOT DUE YET** — dueDate ≥ asOf. No penalty; joins the COMING-DUE list with
     daysUntil = dueDate − asOf (0 = due today).
  2. **NEVER DEPOSITED** — nothing allocated and dueDate < asOf.
  3. **SHORT** — partially allocated, remainder outstanding past due and ABOVE the safe harbor.
  4. **LATE** — fully allocated (or remainder within safe harbor), and at least one allocated
     portion landed after the due date.
  5. **SAFE-HARBOR SHORT** — remainder within the safe harbor and every allocated portion on
     time.
  6. **ON TIME** — fully allocated, every portion on or before the due date.
- `penalty(payroll)` = Σ portion penalties (late portions + non-safe-harbor outstanding). An
  ON TIME / NOT DUE YET / SAFE-HARBOR SHORT payroll's penalty is 0 by construction.
- **Spotlight floor (setting `floor`, cents: 0 · 5000 · 25000):** a payroll whose penalty is
  > 0 but < floor moves to the **SMALL-STUFF shelf** (its verdict keeps its name, listed under
  small stuff with its money) and its penalty is EXCLUDED from the headline. floor 0 → nothing
  shelved.

## Report (fields both implementations must agree on, exactly)
- `asOf` (ISO string), `settings` echoed.
- counts: payrollRows, depositRows, keptPayrolls, keptDeposits, refusedPayrolls, refusedDeposits,
  heldPayrolls, heldDeposits, parkedDeposits, onTime, late, short, never, safeHarbor, notDueYet,
  smallStuff. **A PARKED deposit is a KEPT row** (it parsed; it is just applied to nothing):
  keptDeposits includes parked rows, and depositRows = keptDeposits + refusedDeposits +
  heldDeposits, symmetric with the payroll file. Parked deposits' dates still count toward asOf.
- money: totalLiability (kept payrolls), totalDeposited (kept, non-parked deposits),
  allocated, overpaid, unapplied, parked (Σ parked amounts), outstanding (Σ unallocated
  liability incl. safe-harbor remainders), exposure (the headline: Σ penalties of payrolls NOT
  on the small-stuff shelf), smallStuffExposure, exposureAll = exposure + smallStuffExposure.
- exposurePct_tenths = pct_tenths(exposure, totalLiability) where
  pct_tenths(delta, base) = sign · halfUpDiv(|delta|·1000, base). The banner reads the HEADLINE
  exposure share (the small-stuff shelf is excluded by construction).
- banner: **"DO NOT WAIT FOR THE NOTICE"** (red) when exposurePct_tenths > 10 (1.0%);
  amber "WATCH THIS CALENDAR" when > 5 (0.5%); else green "ON SCHEDULE".
- payrolls[]: {id, payDate, due (ISO), liability, allocated, verdict, daysLate (worst portion's
  days late, 0 if none; outstanding measured at asOf), tierPct (the worst portion's tier, 0 if
  none), penalty, smallStuff (bool), portions[] {amount, date|null (null = outstanding),
  daysLate, tierPct, penalty}, overpaid, safeHarborRemainder} — ordered: penalty descending,
  ties by pay date ascending, then id ascending. NOT-DUE-YET rows carry daysUntil.
- comingDue[]: NOT-DUE-YET payrolls ordered by due ascending then id — {id, payDate, due,
  liability, allocated, daysUntil}.
- parked[]: {line, id, amount, reason} file order; held[]: {file, line, id, reason};
  refused[]: {file, line, id, reason} file order.
- selfAudit: {oneVerdictEach, conservation (every kept payroll, to the cent: liability =
  Σ allocated portions + Σ outstanding portions + safe-harbor remainder + the not-due-yet
  remainder), exposureReadds (headline + smallStuff =
  Σ payroll penalties), depositConservation (Σ kept non-parked deposit amounts = allocated +
  overpaid + unapplied), refusalShare (per file, tenths, REFUSED rows only — HELD duplicate
  copies and PARKED deposits are listed separately and never count toward it; must be ≤ 100 =
  10.0%), trusted (all
  true)}. Not trusted → banner becomes **"DO NOT TRUST THIS AUDIT"** and findings are WITHHELD
  (the UI shows refusals and the reason, not findings).

## Settings recap (all three must visibly move the output — C9)
1. `schedule`: semiweekly | monthly (default semiweekly)
2. `match`: oldest | nearest | park (default oldest)
3. `floor`: 0 | 5000 | 25000 cents (default 0)

## Deterministic orderings / tie-breaks
- Deposits processed by (Date asc, id asc). Payroll FIFO by (pay date asc, id asc). "nearest"
  by (pay date desc, id desc) among pay dates ≤ deposit date.
- Output orderings as specified above. All string id compares are exact-bytes after trim.
- The engine is exposed as `window.ENGINE.audit(payrollCsv, depositCsv, settings) -> report`.
