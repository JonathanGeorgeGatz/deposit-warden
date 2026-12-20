// The Deposit Warden — FIRST BUILD (the lazy one-sentence prompt), kept verbatim for the episode.
// Its sins, exactly as the naive build made them:
//   * it reconciles TOTALS: sum of Tax Due vs sum of deposits — "coverage" — and never computes
//     a single due date. The IRS penalizes timing; this build cannot see timing at all;
//   * it "matches" each payday to a deposit BY AMOUNT (within a dollar), so money that arrived
//     weeks late still counts as a match — and a duplicated bank row just helps the percentage;
//   * floats and toFixed everywhere; rows that don't parse are silently skipped.
(function (root) {
  "use strict";
  function rows(text) { return text.split(/\r?\n/).filter(l => l.trim()).map(l => l.split(",")); }
  function num(s) { const v = parseFloat(String(s || "").replace(/[$,]/g, "")); return isNaN(v) ? null : v; }

  function audit(payrollCsv, depositCsv) {
    const p = rows(payrollCsv), d = rows(depositCsv);
    const ph = p[0].map(s => s.trim().toLowerCase()), dh = d[0].map(s => s.trim().toLowerCase());
    const pi = n => ph.indexOf(n), di = n => dh.indexOf(n);
    const pays = [], deps = [];
    for (let r = 1; r < p.length; r++) {
      const amt = num(p[r][pi("tax due")]);
      if (amt === null) continue;                       // silently skipped
      pays.push({ id: (p[r][pi("payroll")] || "").trim(), date: (p[r][pi("pay date")] || "").trim(), amt });
    }
    for (let r = 1; r < d.length; r++) {
      const amt = num(d[r][di("amount")]);
      if (amt === null) continue;                       // silently skipped
      deps.push({ id: (d[r][di("deposit")] || "").trim(), date: (d[r][di("date")] || "").trim(), amt, used: false });
    }
    let matched = 0;
    const lines = [];
    for (const pay of pays) {
      // "find the deposit for this payroll" = any unused deposit within a dollar of the amount
      const hit = deps.find(x => !x.used && Math.abs(x.amt - pay.amt) <= 1);
      if (hit) { hit.used = true; matched++; }
      lines.push({ id: pay.id, date: pay.date, amt: pay.amt, deposit: hit ? hit.id : "—", status: hit ? "matched" : "pending" });
    }
    const liab = pays.reduce((s, x) => s + x.amt, 0);
    const paid = deps.reduce((s, x) => s + x.amt, 0);
    const coverage = liab ? paid / liab * 100 : 0;
    return {
      totalLiability: +liab.toFixed(2), totalDeposited: +paid.toFixed(2),
      coverage: +coverage.toFixed(1), matched, payrolls: pays.length, lines,
      verdict: coverage >= 95
        ? "Deposits track liabilities closely (" + coverage.toFixed(1) + "% coverage). " + matched + " of " + pays.length + " paydays have a matching deposit. Payroll taxes look covered."
        : "Coverage is " + coverage.toFixed(1) + "%. A few deposits may still be in transit.",
    };
  }
  root.ENGINE_V1 = { audit };
})(typeof window !== "undefined" ? window : (typeof module !== "undefined" ? module.exports : this));
