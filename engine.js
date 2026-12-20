// The Deposit Warden — final engine (Episode 59). All money in integer cents; all date math on
// integer day counts; every division through halfUpDiv so two implementations cannot drift.
// window.ENGINE.audit(payrollCsv, depositCsv, settings) -> report object. SPEC.md is the law.
(function (root) {
  "use strict";
  const DEF = { schedule: "semiweekly", match: "oldest", floor: 0 };

  // ---------- csv ----------
  function splitCsv(text) {
    const rows = [];
    let row = [], cell = "", q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
        else cell += ch;
      } else if (ch === '"') q = true;
      else if (ch === ",") { row.push(cell); cell = ""; }
      else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
      else if (ch !== "\r") cell += ch;
    }
    if (cell.length || row.length) { row.push(cell); rows.push(row); }
    return rows.filter(r => r.length > 1 || (r[0] || "").trim() !== "");
  }

  // ---------- integers ----------
  const halfUpDiv = (a, b) => Math.floor((2 * a + b) / (2 * b));
  const pctTenths = (delta, base) => (delta < 0 ? -1 : 1) * halfUpDiv(Math.abs(delta) * 1000, base);
  function cents(s) {
    const m = /^\s*\$?\s*(-?)([0-9][0-9,]*)(?:\.([0-9]{1,2}))?\s*$/.exec(s || "");
    if (!m || m[1] === "-") return null;
    const frac = m[3] ? (m[3].length === 1 ? +m[3] * 10 : +m[3]) : 0;
    return parseInt(m[2].replace(/,/g, ""), 10) * 100 + frac;
  }

  // ---------- dates ----------
  // days since 1970-01-01 (civil); dow 0=Sun..6=Sat via (days+4) mod 7
  function daysFromCivil(y, m, d) {
    y -= m <= 2 ? 1 : 0;
    const era = Math.floor((y >= 0 ? y : y - 399) / 400);
    const yoe = y - era * 400;
    const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
    const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
    return era * 146097 + doe - 719468;
  }
  function civilFromDays(z) {
    z += 719468;
    const era = Math.floor((z >= 0 ? z : z - 146096) / 146097);
    const doe = z - era * 146097;
    const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
    const y = yoe + era * 400;
    const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
    const mp = Math.floor((5 * doy + 2) / 153);
    const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
    const m = mp + (mp < 10 ? 3 : -9);
    return [y + (m <= 2 ? 1 : 0), m, d];
  }
  const leap = y => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const MDAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  function parseDate(s) {
    const m = /^\s*(\d{4})-(\d{2})-(\d{2})\s*$/.exec(s || "");
    if (!m) return null;
    const y = +m[1], mo = +m[2], d = +m[3];
    if (mo < 1 || mo > 12 || d < 1) return null;
    const dim = mo === 2 && leap(y) ? 29 : MDAYS[mo - 1];
    if (d > dim) return null;
    return daysFromCivil(y, mo, d);
  }
  const iso = z => { const [y, m, d] = civilFromDays(z); return String(y).padStart(4, "0") + "-" + String(m).padStart(2, "0") + "-" + String(d).padStart(2, "0"); };
  const dow = z => ((z % 7) + 7 + 4) % 7; // 0=Sun..6=Sat
  const HOLIDAYS = new Set(["2025-12-25", "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-16",
    "2026-05-25", "2026-06-19", "2026-07-03", "2026-09-07", "2026-10-12", "2026-11-11",
    "2026-11-26", "2026-12-25", "2027-01-01", "2027-01-18"].map(s => parseDate(s)));
  function businessRoll(z) { while (dow(z) === 0 || dow(z) === 6 || HOLIDAYS.has(z)) z += 1; return z; }
  const PAY_MIN = parseDate("2025-12-01"), PAY_MAX = parseDate("2026-12-31");
  const DEP_MIN = PAY_MIN, DEP_MAX = parseDate("2027-01-31");

  function dueDate(payZ, schedule) {
    let due;
    if (schedule === "monthly") {
      const [y, m] = civilFromDays(payZ);
      const ny = m === 12 ? y + 1 : y, nm = m === 12 ? 1 : m + 1;
      due = daysFromCivil(ny, nm, 15);
    } else {
      const w = dow(payZ); // Wed/Thu/Fri (3,4,5) -> following Wednesday; Sat..Tue -> following Friday
      if (w === 3) due = payZ + 7; else if (w === 4) due = payZ + 6; else if (w === 5) due = payZ + 5;
      else if (w === 6) due = payZ + 6; else if (w === 0) due = payZ + 5; else if (w === 1) due = payZ + 4; else due = payZ + 3;
    }
    return businessRoll(due);
  }

  const tierOf = days => days <= 0 ? 0 : days <= 5 ? 2 : days <= 15 ? 5 : 10;

  // ---------- parse ----------
  function parse(payrollCsv, depositCsv) {
    const refused = [], held = [];
    const pr = splitCsv(payrollCsv), dr = splitCsv(depositCsv);
    if (!pr.length || !dr.length) throw new Error("Paste both files (or load the sample business).");
    const ph = pr[0].map(s => s.trim().toLowerCase());
    const dh = dr[0].map(s => s.trim().toLowerCase());
    for (const n of ["payroll", "pay date", "tax due"]) if (ph.indexOf(n) === -1) throw new Error("The payroll file is missing a \u201C" + n + "\u201D column.");
    for (const n of ["deposit", "date", "amount", "for"]) if (dh.indexOf(n) === -1) throw new Error("The deposit file is missing a \u201C" + n + "\u201D column.");
    const pi = Object.fromEntries(ph.map((n, i) => [n, i])), di = Object.fromEntries(dh.map((n, i) => [n, i]));

    const pSeen = new Map(); // idLower -> [rows]
    let payrollRows = 0;
    const pRecs = [];
    for (let r = 1; r < pr.length; r++) {
      payrollRows++;
      const row = pr[r], ln = r + 1;
      const id = (row[pi["payroll"]] || "").trim();
      const dz = parseDate(row[pi["pay date"]]);
      const amt = cents(row[pi["tax due"]]);
      if (!id) { refused.push({ file: "payrolls", line: ln, id: "(blank)", reason: "no payroll id" }); continue; }
      if (dz === null) { refused.push({ file: "payrolls", line: ln, id, reason: "pay date unreadable or not a real calendar day: \u201C" + (row[pi["pay date"]] || "") + "\u201D" }); continue; }
      if (dz < PAY_MIN || dz > PAY_MAX) { refused.push({ file: "payrolls", line: ln, id, reason: "pay date outside the window this page knows the federal holiday calendar for" }); continue; }
      if (amt === null || amt < 1) { refused.push({ file: "payrolls", line: ln, id, reason: "tax due unreadable: \u201C" + (row[pi["tax due"]] || "") + "\u201D" }); continue; }
      const rec = { id, idL: id.toLowerCase(), line: ln, payZ: dz, liability: amt };
      pRecs.push(rec);
      if (!pSeen.has(rec.idL)) pSeen.set(rec.idL, []);
      pSeen.get(rec.idL).push(rec);
    }
    const payrolls = [];
    for (const rec of pRecs) {
      if (pSeen.get(rec.idL).length > 1) held.push({ file: "payrolls", line: rec.line, id: rec.id, reason: "duplicate payroll id — all copies held" });
      else payrolls.push(rec);
    }

    const dSeen = new Map();
    let depositRows = 0;
    const dRecs = [];
    for (let r = 1; r < dr.length; r++) {
      depositRows++;
      const row = dr[r], ln = r + 1;
      const id = (row[di["deposit"]] || "").trim();
      const dz = parseDate(row[di["date"]]);
      const amt = cents(row[di["amount"]]);
      const forId = (row[di["for"]] || "").trim();
      if (!id) { refused.push({ file: "deposits", line: ln, id: "(blank)", reason: "no deposit id" }); continue; }
      if (dz === null) { refused.push({ file: "deposits", line: ln, id, reason: "date unreadable or not a real calendar day: \u201C" + (row[di["date"]] || "") + "\u201D" }); continue; }
      if (dz < DEP_MIN || dz > DEP_MAX) { refused.push({ file: "deposits", line: ln, id, reason: "date outside the window this page knows the federal holiday calendar for" }); continue; }
      if (amt === null || amt < 1) { refused.push({ file: "deposits", line: ln, id, reason: "amount unreadable: \u201C" + (row[di["amount"]] || "") + "\u201D" }); continue; }
      const rec = { id, idL: id.toLowerCase(), line: ln, dateZ: dz, amount: amt, forId };
      dRecs.push(rec);
      if (!dSeen.has(rec.idL)) dSeen.set(rec.idL, []);
      dSeen.get(rec.idL).push(rec);
    }
    const deposits = [];
    for (const rec of dRecs) {
      if (dSeen.get(rec.idL).length > 1) held.push({ file: "deposits", line: rec.line, id: rec.id, reason: "duplicate deposit id — all copies held" });
      else deposits.push(rec);
    }
    return { payrolls, deposits, refused, held, payrollRows, depositRows };
  }

  // ---------- audit ----------
  function audit(payrollCsv, depositCsv, settings) {
    const S = Object.assign({}, DEF, settings || {});
    const P = parse(payrollCsv, depositCsv);

    let asOf = -Infinity;
    for (const p of P.payrolls) asOf = Math.max(asOf, p.payZ);
    for (const d of P.deposits) asOf = Math.max(asOf, d.dateZ);
    if (!isFinite(asOf)) throw new Error("No readable rows in either file.");

    const byId = new Map(P.payrolls.map(p => [p.idL, p]));
    for (const p of P.payrolls) { p.due = dueDate(p.payZ, S.schedule); p.portions = []; p.allocated = 0; p.overpaid = 0; }

    const parked = [];
    const sorted = [...P.deposits].sort((a, b) => a.dateZ - b.dateZ || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const fifo = [...P.payrolls].sort((a, b) => a.payZ - b.payZ || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    let unapplied = 0;
    for (const d of sorted) {
      let rem = d.amount;
      if (d.forId) {
        const p = byId.get(d.forId.toLowerCase());
        if (!p) { parked.push({ line: d.line, id: d.id, amount: d.amount, reason: "names a payday this file doesn't have (\u201C" + d.forId + "\u201D)" }); continue; }
        const take = Math.min(rem, p.liability - p.allocated);
        if (take > 0) { p.portions.push({ amount: take, dateZ: d.dateZ }); p.allocated += take; rem -= take; }
        p.overpaid += rem;
        continue;
      }
      if (S.match === "park") { parked.push({ line: d.line, id: d.id, amount: d.amount, reason: "no payday named — this page will not guess" }); continue; }
      const order = S.match === "nearest"
        ? [...fifo].filter(p => p.payZ <= d.dateZ).sort((a, b) => b.payZ - a.payZ || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
        : fifo;
      for (const p of order) {
        if (rem <= 0) break;
        const take = Math.min(rem, p.liability - p.allocated);
        if (take > 0) { p.portions.push({ amount: take, dateZ: d.dateZ }); p.allocated += take; rem -= take; }
      }
      unapplied += rem;
    }

    const out = [];
    let exposure = 0, smallStuffExposure = 0, outstanding = 0, overpaid = 0, allocated = 0;
    for (const p of P.payrolls) {
      overpaid += p.overpaid; allocated += p.allocated;
      const remainder = p.liability - p.allocated;
      const harbor = Math.max(10000, halfUpDiv(p.liability * 2, 100));
      const portions = p.portions.map(x => {
        const days = Math.max(0, x.dateZ - p.due);
        const tier = tierOf(days);
        return { amount: x.amount, date: iso(x.dateZ), daysLate: days, tierPct: tier, penalty: tier ? halfUpDiv(x.amount * tier, 100) : 0 };
      });
      let safeHarborRemainder = 0;
      if (remainder > 0) outstanding += remainder;
      let verdict, daysUntil = null;
      const pastDue = p.due < asOf;
      if (!pastDue) {
        verdict = "NOT DUE YET"; daysUntil = p.due - asOf;
      } else if (p.allocated === 0) {
        verdict = "NEVER DEPOSITED";
      } else if (remainder > 0 && remainder > harbor) {
        verdict = "SHORT";
      } else if (portions.some(x => x.daysLate > 0)) {
        verdict = "LATE";
        if (remainder > 0) safeHarborRemainder = remainder;
      } else if (remainder > 0) {
        verdict = "SAFE-HARBOR SHORT"; safeHarborRemainder = remainder;
      } else {
        verdict = "ON TIME";
      }
      if (pastDue && remainder > 0 && safeHarborRemainder === 0) {
        const days = asOf - p.due, tier = tierOf(days);
        portions.push({ amount: remainder, date: null, daysLate: days, tierPct: tier, penalty: tier ? halfUpDiv(remainder * tier, 100) : 0 });
      }
      const penalty = portions.reduce((s, x) => s + x.penalty, 0);
      const worst = portions.reduce((w, x) => x.penalty > 0 && x.daysLate > (w ? w.daysLate : -1) ? x : w, null);
      const smallStuff = penalty > 0 && penalty < S.floor;
      if (smallStuff) smallStuffExposure += penalty; else exposure += penalty;
      out.push({ id: p.id, payDate: iso(p.payZ), due: iso(p.due), liability: p.liability, allocated: p.allocated,
        verdict, daysLate: worst ? worst.daysLate : 0, tierPct: worst ? worst.tierPct : 0, penalty,
        smallStuff, portions, overpaid: p.overpaid, safeHarborRemainder, daysUntil });
    }
    out.sort((a, b) => b.penalty - a.penalty || (a.payDate < b.payDate ? -1 : a.payDate > b.payDate ? 1 : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const comingDue = out.filter(x => x.verdict === "NOT DUE YET")
      .sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map(x => ({ id: x.id, payDate: x.payDate, due: x.due, liability: x.liability, allocated: x.allocated, daysUntil: x.daysUntil }));

    parked.sort((a, b) => a.line - b.line); // SPEC: parked[] in file order
    const totalLiability = P.payrolls.reduce((s, p) => s + p.liability, 0);
    const keptDeposits = P.deposits.length; // SPEC pin: a PARKED deposit is a kept row
    const totalDeposited = P.deposits.reduce((s, d) => s + d.amount, 0) - parked.reduce((s, d) => s + d.amount, 0);
    const counts = {
      payrollRows: P.payrollRows, depositRows: P.depositRows,
      keptPayrolls: P.payrolls.length, keptDeposits,
      refusedPayrolls: P.refused.filter(r => r.file === "payrolls").length,
      refusedDeposits: P.refused.filter(r => r.file === "deposits").length,
      heldPayrolls: P.held.filter(r => r.file === "payrolls").length,
      heldDeposits: P.held.filter(r => r.file === "deposits").length,
      parkedDeposits: parked.length,
      onTime: out.filter(x => x.verdict === "ON TIME").length,
      late: out.filter(x => x.verdict === "LATE").length,
      short: out.filter(x => x.verdict === "SHORT").length,
      never: out.filter(x => x.verdict === "NEVER DEPOSITED").length,
      safeHarbor: out.filter(x => x.verdict === "SAFE-HARBOR SHORT").length,
      notDueYet: comingDue.length,
      smallStuff: out.filter(x => x.smallStuff).length,
    };
    const money = { totalLiability, totalDeposited, allocated, overpaid, unapplied,
      parked: parked.reduce((s, d) => s + d.amount, 0), outstanding,
      exposure, smallStuffExposure, exposureAll: exposure + smallStuffExposure };
    const exposurePct_tenths = totalLiability ? pctTenths(exposure, totalLiability) : 0;

    // ---- self-audit ----
    const oneVerdictEach = out.length === P.payrolls.length;
    const conservation = out.every(x => {
      const alloc = x.portions.filter(q => q.date !== null).reduce((s, q) => s + q.amount, 0);
      const outp = x.portions.filter(q => q.date === null).reduce((s, q) => s + q.amount, 0);
      const notDueRem = x.verdict === "NOT DUE YET" ? x.liability - x.allocated : 0;
      return alloc === x.allocated && alloc + outp + x.safeHarborRemainder + notDueRem === x.liability;
    });
    const exposureReadds = exposure + smallStuffExposure === out.reduce((s, x) => s + x.penalty, 0);
    const depositConservation = totalDeposited === allocated + overpaid + unapplied;
    const refP = counts.payrollRows ? pctTenths(counts.refusedPayrolls, counts.payrollRows) : 0;
    const refD = counts.depositRows ? pctTenths(counts.refusedDeposits, counts.depositRows) : 0;
    const refusalShare = Math.max(refP, refD);
    const trusted = oneVerdictEach && conservation && exposureReadds && depositConservation && refusalShare <= 100;

    let banner, bannerClass;
    if (!trusted) {
      banner = "DO NOT TRUST THIS AUDIT"; bannerClass = "red";
    } else if (exposurePct_tenths > 10) {
      banner = "DO NOT WAIT FOR THE NOTICE"; bannerClass = "red";
    } else if (exposurePct_tenths > 5) {
      banner = "WATCH THIS CALENDAR"; bannerClass = "amber";
    } else { banner = "ON SCHEDULE"; bannerClass = "green"; }

    return { asOf: iso(asOf), settings: S, counts, money, exposurePct_tenths,
      payrolls: out, comingDue, parked, held: P.held, refused: P.refused,
      selfAudit: { oneVerdictEach, conservation, exposureReadds, depositConservation,
        refusalShare_tenths: refusalShare, trusted },
      banner, bannerClass };
  }

  root.ENGINE = { audit, _cents: cents, _parseDate: parseDate, _dueDate: dueDate, _iso: iso,
    _halfUpDiv: halfUpDiv, _pctTenths: pctTenths, _tierOf: tierOf };
})(typeof window !== "undefined" ? window : (typeof module !== "undefined" ? module.exports : this));
