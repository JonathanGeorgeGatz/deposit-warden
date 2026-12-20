THE DEPOSIT WARDEN — free giveaway from "Build It With AI" (Episode 59)

Payroll tax has two report cards. Whether you paid is the one everybody checks. WHEN you paid is
the one the IRS fines — 2%, 5%, then 10% of a deposit, per payday, on a federal calendar with its
own holidays. This tool judges every payday in your payroll register against that calendar using
the deposit log you already have, and lists the next due dates before they cost anything.

WHAT'S IN THIS FOLDER
- tool.html ............. the tool. One file. Open it in any browser. No internet, no account,
                          nothing you paste leaves your machine.
- SPEC.md ............... the written contract the build follows (the episode's real star)
- checker.py ............ the independent second implementation (Python) used to verify the
                          tool — run: python3 checker.py sample/payrolls.csv sample/deposits.csv
- v1.html / engine_v1.js  the first build, kept verbatim, bugs and all (reconciles totals,
                          never reads a date)
- v2.html / engine_v2.js  the second build, kept verbatim (no holiday table, 15% on everything,
                          invented interest)
- prompts.txt ........... the exact prompts from the episode, word for word (also prompts.html)
- sample/ ............... the sample year (Fallowfield Machine Works), including the
                          wrecked_deposits.csv re-export the tool refuses to trust

HOW TO USE IT ON YOUR OWN BOOKS
1. Open tool.html. Press "Try the sample business" to see a full year judged.
2. Export your payroll register's federal tax summary as CSV: Payroll, Pay Date, Tax Due.
   (Tax Due = the payday's total federal deposit: withheld income tax plus both halves of
   social security and Medicare — most payroll reports print this number.)
3. Export your bank or EFTPS history as CSV: Deposit, Date, Amount, For (For = the payday a
   payment was for, if your export has it; blank is fine — a dial decides how to match those).
4. Set the schedule dial to what the IRS says you are — monthly or semiweekly. If nobody in the
   building knows, that question is worth more than this tool.

If your exports name their columns differently, hand a file and prompts.txt to an AI assistant
and tell it what your software calls things.

HONEST LIMITS
- No $100,000 next-day rule, no state schedules, no Form 944 annual filers.
- After an IRS notice the tier becomes 15%; this page stops at 10% because it never sees notices.
- It estimates exposure. Whether a penalty is assessed or abated (first-time abatement exists,
  and it's a phone call) is between you, your accountant and the IRS.
- Not tax, legal or accounting advice. The sample business is fictional; any resemblance is
  coincidence.

Found a bug? Ask the AI to fix it — and make it prove the fix on the numbers, the way the
episode does, not with reassurance.
