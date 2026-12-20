// The Deposit Warden — SECOND BUILD (after the "be strict about the deposit calendar" prompt),
// kept verbatim for the episode. It learned the semiweekly rule and forgot the country has
// weekends. What the written contract later threw out, still in here exactly as built:
//   * due dates land on whatever day the arithmetic says — no weekend rollover, no federal
//     holiday table — so a deposit the law calls ON TIME gets branded late;
//   * every late deposit is charged the 15% tier (that tier exists only AFTER an IRS notice),
//     plus invented "accrued interest" at 0.5% per month;
//   * a small shortfall the IRS's own safe-harbor rule forgives is labelled UNDERREPORTING;
//   * the verdict tells the owner to freeze payroll and call a tax attorney.
(function (root) {
  "use strict";
  function rows(text) { return text.split(/\r?\n/).filter(l => l.trim()).map(l => l.split(",")); }
  function num(s) { const v = parseFloat(String(s || "").replace(/[$,]/g, "")); return isNaN(v) ? null : v; }
  const DAY = 86400000;
  function dt(s) { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((s || "").trim()); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : null; }

  function audit(payrollCsv, depositCsv) {
    const p = rows(payrollCsv), d = rows(depositCsv);
    const ph = p[0].map(s => s.trim().toLowerCase()), dh = d[0].map(s => s.trim().toLowerCase());
    const pi = n => ph.indexOf(n), di = n => dh.indexOf(n);
    const deps = [];
    for (let r = 1; r < d.length; r++) {
      const amt = num(d[r][di("amount")]), t = dt(d[r][di("date")]);
      if (amt === null || t === null) continue;
      deps.push({ t, amt, forId: (d[r][di("for")] || "").trim(), used: 0 });
    }
    deps.sort((a, b) => a.t - b.t);
    const findings = [];
    let owed = 0, latest = 0;
    for (const x of deps) latest = Math.max(latest, x.t);
    for (let r = 1; r < p.length; r++) {
      const id = (p[r][pi("payroll")] || "").trim();
      const amt = num(p[r][pi("tax due")]), t = dt(p[r][pi("pay date")]);
      if (amt === null || t === null) continue;
      latest = Math.max(latest, t);
      const dow = new Date(t).getUTCDay();
      // "the semiweekly rule": Wed-Fri -> next Wednesday, else next Friday. Full stop.
      const due = t + ((dow >= 3 && dow <= 5) ? ((3 - dow + 7) % 7 || 7) : ((5 - dow + 7) % 7 || 7)) * DAY;
      // "the deposit for this payroll": the named one, else the first deposit on/after the payday
      let hit = deps.find(x => x.forId === id) || deps.find(x => !x.used && x.t >= t && Math.abs(x.amt - amt) < amt * 0.25);
      if (hit) hit.used = 1;
      if (!hit) {
        const daysLate = Math.round((latest - due) / DAY);
        const pen = amt * 0.15 + amt * 0.005 * Math.max(1, Math.ceil(daysLate / 30));
        owed += amt + pen;
        findings.push({ id, msg: "MISSING DEPOSIT — " + daysLate + " days delinquent. 15% penalty + accrued interest.", amt: +(amt + pen).toFixed(2) });
        continue;
      }
      const daysLate = Math.round((hit.t - due) / DAY);
      if (daysLate > 0) {
        const pen = amt * 0.15 + amt * 0.005 * Math.max(1, Math.ceil(daysLate / 30));
        owed += pen;
        findings.push({ id, msg: daysLate + " day(s) late. 15% penalty tier + accrued interest.", amt: +pen.toFixed(2) });
      }
      if (hit.amt < amt - 0.009) {
        const gap = amt - hit.amt;
        owed += gap * 1.2;
        findings.push({ id, msg: "UNDERREPORTING — deposit $" + gap.toFixed(2) + " short of the stated liability. Flagged for escalation.", amt: +(gap * 1.2).toFixed(2) });
      }
    }
    return {
      findings, count: findings.length, owed: +owed.toFixed(2),
      verdict: "ESTIMATED FEDERAL EXPOSURE: $" + owed.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",") +
        " across " + findings.length + " violations. Freeze discretionary payroll and contact a tax attorney today.",
    };
  }
  root.ENGINE_V2 = { audit };
})(typeof window !== "undefined" ? window : (typeof module !== "undefined" ? module.exports : this));
