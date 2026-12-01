// check_calc.js — Sanity check for calc.js cash-flow math. Run: node check_calc.js
// Loads data.js / earnings.js / calc.js in a sandbox and checks that each degree's cost is
// charged exactly once ("borrow everything": $0 during school, loan payments after).
const fs = require("fs"), vm = require("vm"), path = require("path");

const ctx = { window: {}, console };
ctx.window.window = ctx.window;
vm.createContext(ctx);
for (const f of ["data.js", "earnings.js", "calc.js"]) {
  const src = fs.readFileSync(path.join(__dirname, f), "utf8");
  vm.runInContext(src.replace(/^const |^let /gm, "var "), ctx);
}
const W = ctx.window;
const C = W.ROI_CALC;

function summarize(label, r) {
  const school = r.series.slice(0, r.yearsCount).reduce((a, s) => a + s.degreeExpense, 0);
  const repaid = r.series.slice(r.yearsCount).reduce((a, s) => a + s.degreeExpense, 0);
  // Series payments are real (deflated); re-inflating them must give back the nominal loan total.
  const infl = W.ROI_DATA.INFLATION;
  const nominal = r.series.slice(r.yearsCount).reduce((a, s, k) => a + s.degreeExpense * Math.pow(1 + infl, k + 0.5), 0);
  const ok = school === 0 && Math.abs(repaid - r.totalRepaidReal) < 1 && Math.abs(nominal - r.totalAllIn) < 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}`);
  console.log(`     net cost ${Math.round(r.netCost)} | paid in school ${Math.round(school)} | ` +
              `repaid ${Math.round(repaid)} real = ${Math.round(nominal)} nominal (loan total ${Math.round(r.totalAllIn)}) | net ROI ${Math.round(r.netRoi)}`);
  return ok;
}

const results = [
  summarize("computeROI: UVA CS, in-state, on-campus", C.computeROI({
    schoolId: "university-of-virginia-main-campus", programId: "computer-science",
    residency: "in", years: 4, living: "on-campus", aid: 0, loanTerm: 10, loanRate: 0.0639, finishChance: 1,
  })),
  summarize("computeROI: UVA liberal arts, bracket 1 (AOTC)", C.computeROI({
    schoolId: "university-of-virginia-main-campus", programId: "liberal-arts",
    residency: "in", years: 4, living: "on-campus", aid: 0, incomeBracket: 1, loanTerm: 10, loanRate: 0.0639, finishChance: 1,
  })),
  summarize("compute2plus2: CC → UVA CS", C.compute2plus2({
    ccId: W.ROI_DATA.SCHOOLS.find(s => s.type === "Public 2-yr").id,
    univId: "university-of-virginia-main-campus", programId: "computer-science",
    loanTerm: 10, loanRate: 0.0639, finishChance: 1,
  })),
];
function check(label, ok, detail) {
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${detail ? `\n     ${detail}` : ""}`);
  results.push(!!ok);
}
const close = (a, b) => Math.abs(a - b) < 0.01;
// The student's own federal loan within a result (the rest is Parent PLUS / private).
const S = (r) => r.loans.find(l => l.kind === "student");

// #3 + anchoring: Scorecard-backed salaries keep the program's growth rate, and sal2yr sits at
// career index 1.5 (2nd calendar year after completion).
const cs = C.computeROI({
  schoolId: "university-of-virginia-main-campus", programId: "computer-science",
  residency: "in", years: 4, living: "on-campus", aid: 0, loanTerm: 10, loanRate: 0.0639,
});
{
  const A = W.ROI_DATA.SALARY_ANCHORS;
  const g = Math.pow(cs.program.salary_mid / cs.program.salary_start, 1 / (A.programMid - A.programStart));
  const sal2yr = W.ROI_EARNINGS["university-of-virginia-main-campus"]["computer-science"].sal2yr;
  check("Scorecard sal2yr anchored at index 1.5, growing at the program's rate",
    close(cs.salStart * Math.pow(g, A.scorecard2yr), sal2yr) && close(cs.salMid / cs.salStart, Math.pow(g, 10)),
    `sal2yr ${sal2yr} → year-0 ${Math.round(cs.salStart)}, year-10 ${Math.round(cs.salMid)}`);
}
check("Scorecard curve keeps the program's mid/start growth",
  close(cs.salMid / cs.salStart, Math.pow(cs.program.salary_mid / cs.program.salary_start, 10 / 9)),
  `salStart ${Math.round(cs.salStart)} → salMid ${Math.round(cs.salMid)} (program ${cs.program.salary_start} → ${cs.program.salary_mid})`);

// #2: 2+2 uses the same salary, employment, AOTC and PSLF model as computeROI.
const ccId = W.ROI_DATA.SCHOOLS.find(s => s.type === "Public 2-yr").id;
for (const scenario of ["base", "optimistic", "pessimistic"]) {
  const common = { programId: "computer-science", scenario, incomeBracket: 1, pslf: true, loanTerm: 10, loanRate: 0.0639 };
  const std = C.computeROI({ ...common, schoolId: "university-of-virginia-main-campus", residency: "in", years: 4, living: "on-campus", aid: 0 });
  const p22 = C.compute2plus2({ ...common, ccId, univId: "university-of-virginia-main-campus" });
  check(`2+2 matches standard salary/employment model (${scenario})`,
    close(p22.salStart, std.salStart) && close(p22.salMid, std.salMid) && close(p22.empRate, std.empRate),
    `empRate ${p22.empRate.toFixed(3)} vs ${std.empRate.toFixed(3)}`);
  check(`2+2 applies AOTC and PSLF (${scenario})`,
    p22.totalAotc > 0 && p22.pslf === true && close(S(p22).monthlyPay, S(std).monthlyPay),
    `AOTC ${p22.totalAotc} · student's PSLF payment ${Math.round(S(p22).monthlyPay)}/mo`);
}

// #4: RAP rate brackets ($10,001–$20,000 → 1%, …, over $100,000 → 10%) and $10/mo minimum.
// salStart (the AGI proxy) is driven through a custom program with fixed salaries.
function withSalary(salary, extra = {}) {
  const prog = { id: "test-prog", salary_start: salary, salary_mid: salary, growth: 0, employ_field: 1 };
  return C.computeROI({
    schoolId: "university-of-virginia-main-campus", programId: "test-prog",
    getProgram: (id) => id === "test-prog" ? prog : C.getProgram(id),
    getSchool: (id) => ({ ...C.getSchool(id), id: "no-scorecard" }), // skip Scorecard + multiplier
    residency: "in", years: 4, living: "on-campus", aid: 0, loanTerm: 10, loanRate: 0.0639, ...extra,
  });
}
for (const [agi, pct] of [[8000, 0], [10000, 0], [15000, 1], [20000, 1], [20001, 2], [45000, 4], [100000, 9], [100001, 10], [250000, 10]]) {
  const expected = Math.max(10, agi * pct / 100 / 12);
  check(`RAP at AGI $${agi} → ${pct}%`, close(C.rapMonthly(agi), expected), `got $${C.rapMonthly(agi).toFixed(2)}/mo`);
}
{
  // RAP brackets are nominal: the AGI tested is first-year pay inflated to the repayment year.
  const infl = W.ROI_DATA.INFLATION, toRepay = 4 + W.ROI_DATA.LOAN_GRACE_YEARS;
  const rap = withSalary(45000).repayment.rap;
  check("RAP display uses nominal AGI at repayment (brackets aren't indexed)",
    close(rap.agiNominal, 45000 * Math.pow(1 + infl, toRepay + 0.5)) &&
    close(rap.monthly, C.rapMonthly(rap.agiNominal) / Math.pow(1 + infl, toRepay + 0.5)),
    `AGI $${Math.round(rap.agiNominal)} → ${rap.ratePct}% · $${rap.monthly.toFixed(0)}/mo today's $`);
}

// #5: Tiered Standard plan (loans from July 2026): term set by the balance entering repayment.
{
  const T = C.tieredStandardTerm;
  check("Tiered Standard tiers: <$25k 10y · <$50k 15y · <$100k 20y · else 25y",
    [T(24999), T(25000), T(49999), T(50000), T(99999), T(100000)].join() === "10,15,15,20,20,25",
    [T(24999), T(25000), T(49999), T(50000), T(99999), T(100000)].join(" / "));
  const auto = S(withSalary(60000, { loanTerm: "auto" }));
  const nominal = auto.balance * Math.pow(1 + W.ROI_DATA.INFLATION, 4 + W.ROI_DATA.LOAN_GRACE_YEARS);
  check("Default term follows the tier for the student's (nominal) balance",
    auto.termYears === T(nominal), `UVA no aid: student owes $${Math.round(nominal)} nominal → ${auto.termYears} yrs`);
  check("A shorter chosen term is kept; a longer one is capped at the tier",
    S(withSalary(60000, { loanTerm: 10 })).termYears === 10 && S(withSalary(60000, { loanTerm: 25 })).termYears === T(nominal));
  const zero = S(withSalary(60000, { loanRate: 0 }));
  check("0% loan rate is honoured (not replaced by the default)",
    close(zero.monthlyPay, zero.balance / (zero.termYears * 12)) && zero.balance < zero.borrowed,
    `$${zero.monthlyPay.toFixed(0)}/mo on $${Math.round(zero.balance)}`);
}

// RAP month-by-month rules: unpaid interest is waived; principal falls by at least min($50, payment).
{
  // $30k at 6.52%, AGI $25k → 2% = $41.67/mo, below the ~$163/mo interest: all interest beyond the
  // payment is waived and the $41.67 counts as principal (the match tops it up to the payment).
  const low = C.simulateRap(30000, 0.0652, () => 25000, 1);
  check("RAP: payment below interest → interest waived, principal falls by the payment",
    close(low.paid[0], 500) && close(low.remaining, 29500), `paid $${low.paid[0].toFixed(2)} · balance $${low.remaining.toFixed(2)}`);
  const hi = C.simulateRap(30000, 0.0652, () => 400000, 10);
  check("RAP: high earner pays the loan off early; nothing left to forgive",
    hi.remaining === 0 && hi.paid.filter(p => p > 0).length === 1, `paid $${Math.round(hi.paid[0])} in year 1`);
}

// PSLF runs on RAP: payments rise with income; the rest is forgiven after 10 years.
{
  const hi = S(withSalary(400000, { pslf: true }));
  check("PSLF high earner: student loan repaid before 10 years, nothing forgiven",
    hi.termYears < 10 && close(hi.pslfForgiven, 0), `${hi.termYears} yrs · forgiven $${Math.round(hi.pslfForgiven)}`);
  const loR = withSalary(45000, { pslf: true }), lo = S(loR);
  const infl = W.ROI_DATA.INFLATION, toRepay = 4 + W.ROI_DATA.LOAN_GRACE_YEARS;
  check("PSLF low earner: first-year RAP payment, rest forgiven",
    close(lo.monthlyPay, C.rapMonthly(45000 * Math.pow(1 + infl, toRepay + 0.5)) / Math.pow(1 + infl, toRepay + 0.5)) &&
    lo.termYears === 10 && lo.pslfForgiven > 0 && close(loR.pslfForgiven, lo.pslfForgiven),
    `pays $${lo.monthlyPay.toFixed(0)}/mo · forgiven $${Math.round(lo.pslfForgiven)} (today's $)`);
}

// #6: AOTC per IRS Pub 970 — 100% of first $2,000 + 25% of next $2,000 of qualified expenses,
// max 4 years, 40% (refundable part only) for the <$30k bracket, $0 for $110k+.
// Scholarship election: aid goes to room & board ($12,000 here) first, so
// qualified = tuition + books − max(0, aid − room & board).
function aotcCase({ tuition, books = 0, aid = 0, bracket, years = 4, living = "on-campus" }) {
  const base = C.getSchool("university-of-virginia-main-campus");
  const sch = { ...base, id: "aotc-test", tuition_in: tuition, books, room_board: 12000 };
  return C.computeROI({
    schoolId: "aotc-test", programId: "liberal-arts",
    getSchool: (id) => id === "aotc-test" ? sch : C.getSchool(id),
    residency: "in", years, living, livingExpenses: 0, aid, incomeBracket: bracket, loanTerm: 10, loanRate: 0.0639,
  });
}
for (const [label, args, perYear, total] of [
  ["full credit at high tuition",            { tuition: 20000, bracket: 1 },              2500, 10000],
  ["4-year limit on a 6-year degree",        { tuition: 20000, bracket: 1, years: 6 },    2500, 10000],
  ["<$30k gets refundable 40% only",         { tuition: 20000, bracket: 0 },              1000,  4000],
  ["$110k+ gets nothing (option a)",         { tuition: 20000, bracket: 4 },                 0,     0],
  ["low tuition: 100% of first $2,000",      { tuition: 1500, bracket: 2 },               1500,  6000],
  ["partial: $2,000 + 25% of next $1,000",   { tuition: 2500, books: 500, bracket: 2 },   2250,  9000],
  ["aid below room & board: full credit",    { tuition: 9000, books: 1000, aid: 7000, bracket: 1 },  2500, 10000],
  ["aid beyond R&B reduces qualified",       { tuition: 9000, books: 1000, aid: 20000, bracket: 1 }, 2000,  8000],
  ["aid beyond R&B covers tuition+books",    { tuition: 9000, books: 1000, aid: 25000, bracket: 1 },    0,     0],
  ["<$30k with big grant: refundable $1,000", { tuition: 9000, books: 1000, aid: 15000, bracket: 0 }, 1000,  4000],
  ["with parents: no R&B, aid hits tuition", { tuition: 9000, books: 1000, aid: 8500, bracket: 1, living: "with-parents" }, 1500, 6000],
  ["manual income → $0",                     { tuition: 20000, bracket: null },              0,     0],
]) {
  const r = aotcCase(args);
  check(`AOTC: ${label}`, close(r.aotcAnnual, perYear) && close(r.totalAotc, total),
    `got $${r.aotcAnnual}/yr · total $${r.totalAotc}`);
}
{
  const p = C.compute2plus2({ ccId, univId: "university-of-virginia-main-campus", programId: "computer-science",
    incomeBracket: 1, aidCC: 0, aidUniv: 0, loanTerm: 10, loanRate: 0.0639 });
  const cc = C.getSchool(ccId);
  const ccQual = cc.tuition_in + (cc.books || 0);
  const ccExpected = 2 * (Math.min(ccQual, 2000) + 0.25 * Math.min(Math.max(ccQual - 2000, 0), 2000));
  check("2+2 AOTC computed per school", close(p.ccAotc, ccExpected) && close(p.univAotc, 5000) && close(p.directAotc, 10000),
    `CC $${p.ccAotc} (qualified $${ccQual}/yr) · univ $${p.univAotc} · direct $${p.directAotc}`);
}

// #7: both paths use BLS employment rates by education level (no school/field factors).
{
  const E = W.ROI_DATA.EMPLOY_RATE;
  const uva = C.computeROI({ schoolId: "university-of-virginia-main-campus", programId: "computer-science",
    residency: "in", years: 4, living: "on-campus", aid: 0, loanTerm: 10, loanRate: 0.0639 });
  const other = W.ROI_DATA.SCHOOLS.find(s => s.type === "Public 4-yr" && s.id !== uva.school.id && s.employ_6mo < 0.75);
  const oth = C.computeROI({ schoolId: other.id, programId: "computer-science",
    residency: "in", years: 4, living: "on-campus", aid: 0, loanTerm: 10, loanRate: 0.0639 });
  check("Bachelor's employment = BLS rate, same at every school",
    close(uva.empRate, E.bachelor) && close(oth.empRate, E.bachelor),
    `${uva.school.short} ${uva.empRate} · ${other.short} (employ_6mo ${other.employ_6mo}) ${oth.empRate}`);
  const twoYr = W.ROI_DATA.PROGRAMS.find(p => p.typical_years === 2);
  const cc = W.ROI_DATA.SCHOOLS.find(s => s.type === "Public 2-yr" && (!s.offered || s.offered.includes(twoYr.id)));
  const a = C.computeROI({ schoolId: cc.id, programId: twoYr.id, residency: "in", years: 2, living: "with-parents", aid: 0, loanTerm: 10, loanRate: 0.0639 });
  check("2-year program uses associate's rate", close(a.empRate, E.associate), `${twoYr.id}: ${a.empRate}`);
  const hs0 = uva.series[0].hsIncome, hs20 = uva.series[20].hsIncome;
  check("HS path: pay after tax, discounted by the HS employment rate",
    close(hs0, C.afterTax(C.salaryAtYear(C.hsCurve().start, C.hsCurve().mid, W.ROI_DATA.HS_GRAD_GROWTH, 0)) * E.hs) &&
    close(hs20, C.afterTax(C.salaryAtYear(C.hsCurve().start, C.hsCurve().mid, W.ROI_DATA.HS_GRAD_GROWTH, 20)) * E.hs),
    `year 0 $${Math.round(hs0)} · year 20 $${Math.round(hs20)}`);
}

// (Mechanics checks above and below pin finishChance: 1 — a single finishing outcome.)
// Verdict: NPV as a multiple of the present-value full cost (loans + forgone HS wages).
{
  const base = { schoolId: "university-of-virginia-main-campus", residency: "in", years: 4, living: "on-campus", aid: 0, loanTerm: 10, loanRate: 0.0639, finishChance: 1 };
  for (const [prog, expected] of [["computer-science", "strong"], ["liberal-arts", null], ["music", null]]) {
    const r = C.computeROI({ ...base, programId: prog });
    const want = r.npv <= 0 ? "negative" : r.npvMultiple >= 3 ? "strong" : r.npvMultiple >= 1 ? "moderate" : "marginal";
    check(`Verdict follows NPV multiple (${prog})`, r.verdict === want && (expected == null || r.verdict === expected),
      `NPV $${Math.round(r.npv / 1000)}k / cost $${Math.round(r.pvCost / 1000)}k = ${r.npvMultiple.toFixed(2)}× → ${r.verdict}`);
  }
  const r = C.computeROI({ ...base, programId: "computer-science" });
  const d = (y) => Math.pow(1.03, y);
  const pv = r.series.reduce((a, s) => a + s.degreeExpense / d(s.year) + (s.year < 4 ? (s.hsIncome - s.hsExpense) / d(s.year) : 0), 0);
  check("pvCost = PV(loan payments) + PV(forgone HS wages net of living costs)", close(pv, r.pvCost),
    `$${Math.round(r.pvCost)}`);
}

// Career salary path: program growth capped at 2% for work years 10–30, then 1%.
{
  const R = W.ROI_DATA;
  const econ = C.getProgram("economics");           // growth 3.2% → capped
  const educ = C.getProgram("education");           // growth 1.7% → under the cap, kept
  const at = (p, y, o) => C.degreeSalaryAtYear(50000, 90000, p, o, y);
  check("Mid-career growth capped at 2% (economics, 3.2%)",
    close(at(econ, 20) / at(econ, 19), 1 + R.MIDCAREER_GROWTH_CAP), `${((at(econ, 20) / at(econ, 19) - 1) * 100).toFixed(2)}%/yr`);
  check("Programs under the cap keep their own rate (education, 1.7%)",
    close(at(educ, 20) / at(educ, 19), 1 + educ.growth), `${((at(educ, 20) / at(educ, 19) - 1) * 100).toFixed(2)}%/yr`);
  check("Late career (after year 30) grows at the economy-wide 1%",
    close(at(econ, 40) / at(econ, 39), 1 + R.LATE_CAREER_GROWTH), `${((at(econ, 40) / at(econ, 39) - 1) * 100).toFixed(2)}%/yr`);
  check("Start → mid climb (years 0–10) unchanged", close(at(econ, 0), 50000) && close(at(econ, 10), 90000));
  check("Tweaks override replaces the mid-career rate",
    close(at(econ, 20, 0.03) / at(econ, 19, 0.03), 1.03), `${((at(econ, 20, 0.03) / at(econ, 19, 0.03) - 1) * 100).toFixed(2)}%/yr`);
  const u = C.computeROI({ schoolId: "university-of-virginia-main-campus", programId: "economics",
    residency: "in", years: 4, living: "on-campus", aid: 0, loanTerm: 10, loanRate: 0.0639 });
  // Pre-tax pay (the series is after tax, which grows more slowly as tax rates rise with pay).
  const pay = (wy) => C.degreeSalaryAtYear(u.salStart, u.salMid, econ, null, wy);
  const ratio = pay(35) / pay(5);
  check("Late-20s → late-50s growth within researched ×2.0–2.5 (UVA Economics)", ratio >= 2.0 && ratio <= 2.5, `×${ratio.toFixed(2)}`);
}

// Review round 2: curve anchoring, in-school interest, scenario symmetry.
{
  const R = W.ROI_DATA, A = R.SALARY_ANCHORS;
  // HS curve passes through $33k at index 3 (age ~21).
  const hc = C.hsCurve();
  check("HS curve passes through its measured start ($33k at age ~21)",
    close(C.salaryAtYear(hc.start, hc.mid, R.HS_GRAD_GROWTH, A.hsStart), R.HS_GRAD_SALARY_START),
    `age 18: $${Math.round(hc.start)} · age 21: $${Math.round(C.salaryAtYear(hc.start, hc.mid, R.HS_GRAD_GROWTH, 3))}`);

  // Loan: independent month-by-month nominal simulation vs. the model's real repayment total.
  // Disburse each year's cost (grown by inflation) at the start of the year, accrue interest
  // monthly through school + 6-month grace, amortize over 10 years, deflate each payment to today.
  const r = 0.0639, pi = R.INFLATION, cost = 5000, years = 4, fee = R.FEDERAL_AID.directFee;
  let bal = 0;
  for (let m = 0; m < (years + R.LOAN_GRACE_YEARS) * 12; m++) {
    if (m % 12 === 0 && m / 12 < years) bal += cost / (1 - fee) * Math.pow(1 + pi, m / 12);
    bal *= 1 + r / 12;
  }
  const pay = C.monthlyPayment(bal, r, 10);
  let realSim = 0;
  for (let m = 0; m < 120; m++) realSim += pay / Math.pow(1 + pi, years + R.LOAN_GRACE_YEARS + (m + 0.5) / 12);
  const school = { ...C.getSchool("university-of-virginia-main-campus"), id: "loan-test", tuition_in: cost, room_board: 0, books: 0 };
  const lr = C.computeROI({ schoolId: "loan-test", programId: "liberal-arts", getSchool: (id) => id === "loan-test" ? school : C.getSchool(id),
    residency: "in", years, living: "on-campus", aid: 0, loanTerm: 10, loanRate: r, finishChance: 1 });
  check("Loan real cost matches a month-by-month nominal simulation (within 1.5%)",
    Math.abs(lr.totalRepaidReal / realSim - 1) < 0.015,
    `model $${Math.round(lr.totalRepaidReal)} vs simulation $${Math.round(realSim)} (borrowed $${lr.principal})`);
  check("In-school interest raises the balance above the amount borrowed",
    lr.balanceAtRepayment > lr.principal / (1 - fee) * 1.05 && lr.loans.length === 1, `$${lr.principal} borrowed → $${Math.round(lr.balanceAtRepayment)} at repayment (today's $)`);

  // Scenario multiplier scales every earnings path.
  const base = { schoolId: "george-mason-university", programId: "economics", residency: "in", years: 4, living: "on-campus", aid: 0, loanTerm: 10, loanRate: 0.0639 };
  const b = C.computeROI(base), o = C.computeROI({ ...base, scenario: "optimistic" });
  const hsInc = (x) => x.series.reduce((a, s) => a + s.hsIncome, 0);
  // The scenario scales pre-tax pay; taxes then apply to the scaled pay.
  check("Optimistic scenario scales HS pay too (×1.12 before tax)",
    [0, 10, 30].every(y => close(o.series[y].hsIncome, C.afterTax(C.hsPay(y) * 1.12) * R.EMPLOY_RATE.hs)),
    `HS lifetime after tax $${Math.round(hsInc(b) / 1000)}k → $${Math.round(hsInc(o) / 1000)}k`);
  check("Optimistic scenario scales leave-early earnings too",
    o.ifLeave.netRoi !== b.ifLeave.netRoi, `if leave: $${Math.round(b.ifLeave.netRoi / 1000)}k → $${Math.round(o.ifLeave.netRoi / 1000)}k`);
}

// "How you'd pay for it": federal loan limits applied year by year.
{
  const F = W.ROI_DATA.FEDERAL_AID;
  const fp = C.fundingPlan([40000, 40000, 40000, 40000]);
  check("Student loans follow annual caps ($5.5k/$6.5k/$7.5k/$7.5k)",
    fp.years.map(y => y.student).join() === "5500,6500,7500,7500" && fp.totalStudent === 27000,
    fp.years.map(y => y.student).join(" / "));
  check("Parent PLUS capped at $20k/yr and $65k lifetime; remainder is the gap",
    fp.years.map(y => y.plus).join() === "20000,20000,20000,5000" && fp.totalPlus === F.plusLifetime &&
    close(fp.totalGap, 160000 - 27000 * (1 - F.directFee) - 65000 * (1 - F.plusFee)),
    `PLUS ${fp.years.map(y => y.plus).join("/")} · gap $${fp.totalGap}`);
  const six = C.fundingPlan(Array(6).fill(10000));
  check("Student loans stop at the $31k lifetime cap", six.totalStudent === F.directAggregate,
    six.years.map(y => y.student).join(" / "));
  const cheap = C.fundingPlan([3000, 3000]);
  check("Cheap program: covered by student loans alone", cheap.totalPlus === 0 && cheap.totalGap === 0);
  const u = C.computeROI({ schoolId: "university-of-virginia-main-campus", programId: "liberal-arts",
    residency: "in", years: 4, living: "on-campus", aid: 0, loanTerm: 10, loanRate: 0.0652 });
  check("Results include the funding plan (UVA, no aid)", u.funding && close(u.funding.totalNeed, u.yearly.net * 4),
    `need $${Math.round(u.funding.totalNeed)} · student $${u.funding.totalStudent} · PLUS $${u.funding.totalPlus} · gap $${Math.round(u.funding.totalGap)}`);
}

// Financing: cost beyond the student's federal loans goes to Parent PLUS, then a private loan.
{
  const F = W.ROI_DATA.FEDERAL_AID, P = W.ROI_DATA.PRIVATE_LOAN, T = C.tieredStandardTerm;
  const opts = { schoolId: "university-of-virginia-main-campus", programId: "liberal-arts", residency: "out", years: 4,
    living: "on-campus", aid: 0, loanRate: 0.0652, finishChance: 1 };
  const u = C.computeROI(opts), up = C.computeROI({ ...opts, pslf: true });
  const by = (r, k) => r.loans.find(l => l.kind === k);
  check("Expensive school: student loans, Parent PLUS and a private loan, each at its own rate",
    by(u, "student").borrowed === u.funding.totalStudent && close(by(u, "plus").borrowed, u.funding.totalPlus) &&
    close(by(u, "private").borrowed, u.funding.totalGap) && by(u, "plus").rate === F.plusRate && by(u, "private").rate === P.rate,
    u.loans.map(l => `${l.kind} $${Math.round(l.borrowed)} @ ${(l.rate * 100).toFixed(2)}%`).join(" · "));
  const infl = Math.pow(1 + W.ROI_DATA.INFLATION, 4 + W.ROI_DATA.LOAN_GRACE_YEARS);
  check("Parent PLUS: Tiered Standard by the parent's balance, even with PSLF",
    by(up, "plus").termYears === T(by(up, "plus").balance * infl) && by(up, "plus").pslfForgiven === 0 &&
    by(up, "private").termYears === P.term,
    `PLUS ${by(up, "plus").termYears} yrs on $${Math.round(by(up, "plus").balance * infl)} nominal · private ${by(up, "private").termYears} yrs`);
  check("Cash flows include every loan's payments",
    close(u.totalRepaidReal, u.loans.reduce((a, l) => a + l.realPayments.reduce((x, y) => x + y, 0), 0)));
  check("Fees: amounts borrowed exceed the cost they cover",
    u.funding.totalStudent + u.funding.totalPlus + u.funding.totalGap > u.funding.totalNeed,
    `borrow $${Math.round(u.funding.totalStudent + u.funding.totalPlus + u.funding.totalGap)} for $${Math.round(u.funding.totalNeed)}`);

  // "Beyond federal loans: Savings" — the gap is paid in cash in the year it's due.
  const s = C.computeROI({ ...opts, gapFunding: "savings" });
  const gapByYear = s.funding.years.map(y => y.gap);
  check("Savings: no private loan; the gap is paid in cash during school, without interest",
    !by(s, "private") && close(s.cashPaid, s.funding.totalGap) &&
    gapByYear.every((g, y) => close(s.series[y].degreeExpense, g)) &&
    close(s.totalAllIn, s.loans.reduce((a, l) => a + l.totalAllIn, 0) + s.cashPaid),
    `cash $${Math.round(s.cashPaid)} in years 1–4 · total $${Math.round(s.totalAllIn)} vs $${Math.round(u.totalAllIn)} with a private loan`);
  check("Savings: same federal loans; lower total paid; NPV higher at a discount rate below the private rate",
    close(by(s, "student").monthlyPay, by(u, "student").monthlyPay) && close(by(s, "plus").monthlyPay, by(u, "plus").monthlyPay) &&
    s.totalAllIn < u.totalAllIn && s.npv > u.npv,
    `NPV $${Math.round(s.npv / 1000)}k vs $${Math.round(u.npv / 1000)}k`);
  const sl = C.computeROI({ ...opts, finishChance: 0.5, gapFunding: "savings" });
  check("Savings with completion risk: everyone pays year 1's gap in cash",
    close(sl.series[0].degreeExpense, gapByYear[0]),
    `yr-1 cash (blended) $${Math.round(sl.series[0].degreeExpense)}`);

  // A chosen loan term can shorten the private loan but not stretch it past PRIVATE_LOAN.term.
  const pTerm = W.ROI_DATA.PRIVATE_LOAN.term;
  const p25 = C.computeROI({ ...opts, loanTerm: 25 }), p5 = C.computeROI({ ...opts, loanTerm: 5 });
  check("Private loan: a longer chosen term doesn't stretch it; a shorter one shortens it",
    by(p25, "private").termYears === pTerm && by(p5, "private").termYears === 5,
    `chosen 25 → private ${by(p25, "private").termYears} yrs · chosen 5 → ${by(p5, "private").termYears} yrs`);
}

// Completion risk: results are the probability-weighted average of finishing and leaving.
{
  const R = W.ROI_DATA;
  const gmuOpts = { schoolId: "george-mason-university", programId: "economics", residency: "in", years: 4,
    living: "on-campus", aid: 0, loanTerm: 10, loanRate: 0.0639 };
  const gmu = C.computeROI(gmuOpts);
  check("Default chance = school completion rate (GMU 68%)",
    close(gmu.finishChance, C.getSchool("george-mason-university").grad_rate) && gmu.finishChanceSource === "school",
    `${gmu.finishChance} (${gmu.finishChanceSource})`);
  check("Expected result = weighted average of finishing and leaving",
    close(gmu.netRoi, gmu.finishChance * gmu.ifFinish.netRoi + (1 - gmu.finishChance) * gmu.ifLeave.netRoi) &&
    close(gmu.npv, gmu.finishChance * gmu.ifFinish.npv + (1 - gmu.finishChance) * gmu.ifLeave.npv),
    `${Math.round(gmu.finishChance * 100)}% × ${Math.round(gmu.ifFinish.netRoi / 1000)}k + ${Math.round((1 - gmu.finishChance) * 100)}% × ${Math.round(gmu.ifLeave.netRoi / 1000)}k = ${Math.round(gmu.netRoi / 1000)}k`);
  check("Leavers attend 1–2 years on average (4-year program)",
    gmu.ifLeave.avgYears >= 1 && gmu.ifLeave.avgYears <= 2, `avg ${gmu.ifLeave.avgYears.toFixed(2)} yrs`);
  const sure = C.computeROI({ ...gmuOpts, finishChance: 1 });
  const never = C.computeROI({ ...gmuOpts, finishChance: 0 });
  const over = C.computeROI({ ...gmuOpts, finishChance: 0.9 });
  check("Override: 100% = finish-only result, 0% = leave-only result",
    close(sure.netRoi, gmu.ifFinish.netRoi) && close(never.netRoi, gmu.ifLeave.netRoi) && over.finishChanceSource === "override",
    `100%: ${Math.round(sure.netRoi / 1000)}k · 0%: ${Math.round(never.netRoi / 1000)}k · 90%: ${Math.round(over.netRoi / 1000)}k`);
  // Leavers keep BLS's ~10% some-college pay premium, so they can land slightly above never
  // enrolling — but far below finishing.
  check("Leaving without a degree is far worse than finishing",
    gmu.ifLeave.npv < 0.1 * gmu.ifFinish.npv, `PV if leave ${Math.round(gmu.ifLeave.npv / 1000)}k vs finish ${Math.round(gmu.ifFinish.npv / 1000)}k`);
  check("Some-college pay = HS pay × BLS ratio (1,020/930), after tax, at the some-college employment rate",
    Math.abs(C.someCollegePay(10) / C.hsPay(10) - 1020 / 930) < 1e-9 &&
    close(C.someCollegeIncome(10), C.afterTax(C.someCollegePay(10)) * R.EMPLOY_RATE.someCollege));

  const p22 = C.compute2plus2({ ccId: "northern-virginia-community-college", univId: "university-of-virginia-main-campus",
    programId: "economics", loanTerm: 10, loanRate: 0.0639 });
  check("2+2 default chance = 31.6% transfer × 48.7% finish (NSC)",
    close(p22.finishChance, 0.316 * 0.487) && p22.finishChanceSource === "transfer", `${(p22.finishChance * 100).toFixed(1)}%`);
  check("2+2 expected result = weighted average",
    close(p22.netRoi, p22.finishChance * p22.ifFinish.netRoi + (1 - p22.finishChance) * p22.ifLeave.netRoi),
    `leavers avg ${p22.ifLeave.avgYears.toFixed(2)} yrs`);
  const p22sure = C.compute2plus2({ ccId: "northern-virginia-community-college", univId: "university-of-virginia-main-campus",
    programId: "economics", loanTerm: 10, loanRate: 0.0639, finishChance: 1 });
  check("2+2 override 100% = finish-only result", close(p22sure.netRoi, p22.ifFinish.netRoi));
}

// #8: PSLF (RAP) payments follow income: they rise as the salary climbs.
{
  const p = C.computeROI({ schoolId: "university-of-virginia-main-campus", programId: "social-work",
    residency: "in", years: 4, living: "on-campus", aid: 0, pslf: true, loanRate: 0.0639, finishChance: 1 });
  const pay = S(p).realPayments;
  check("PSLF payments rise with income (real terms)", pay.every((v, i) => i === 0 || v >= pay[i - 1] - 0.01) && pay[pay.length - 1] > pay[0] * 1.2,
    `$${Math.round(pay[0])}/yr in year 1 → $${Math.round(pay[pay.length - 1])}/yr in year ${pay.length}`);
}

// #9: the HS-only worker pays the same living costs as the student during the school years.
for (const [living, desc] of [["on-campus", "on campus"], ["with-parents", "with parents ($3,000/yr)"]]) {
  const r = C.computeROI({ schoolId: "university-of-virginia-main-campus", programId: "liberal-arts",
    residency: "in", years: 4, living, livingExpenses: 3000, aid: 0, loanTerm: 10, loanRate: 0.0639, finishChance: 1 });
  const hsLiving = r.series.slice(0, 4).map(s => s.hsExpense);
  const after = r.series.slice(4).every(s => s.hsExpense === 0);
  check(`HS path pays same living costs in school years (${desc})`,
    hsLiving.every(v => close(v, r.yearly.roomBoard)) && after,
    `HS living cost $${Math.round(hsLiving[0])}/yr = student's $${Math.round(r.yearly.roomBoard)}/yr; $0 after`);
}
{
  const p = C.compute2plus2({ ccId, univId: "university-of-virginia-main-campus", programId: "computer-science",
    livingCC: "with-parents", livingExpensesCC: 2000, livingUniv: "on-campus", loanTerm: 10, loanRate: 0.0639, finishChance: 1 });
  const hs = p.series.slice(0, 4).map(s => s.hsExpense);
  check("2+2: HS living costs follow each phase", close(hs[0], 2000) && close(hs[1], 2000) &&
    close(hs[2], p.univYearly.roomBoard) && close(hs[3], p.univYearly.roomBoard),
    `HS living by year: ${hs.map(v => "$" + Math.round(v)).join(", ")}`);
}

// $110k+ aid (aid110.js, IPEDS): averaged over all $110k+ first-time students, not just those
// with federal aid, so it's below Scorecard's federal-aid-only figure where few $110k+ get aid.
{
  const ctx2 = { window: {} }; ctx2.window.window = ctx2.window; vm.createContext(ctx2);
  for (const f of ["income.js", "aid110.js"])
    vm.runInContext(fs.readFileSync(path.join(__dirname, f), "utf8").replace(/^const |^let /gm, "var "), ctx2);
  const A = ctx2.window.ROI_AID110, INC = ctx2.window.ROI_INCOME, vals = Object.values(A);
  const uva = "university-of-virginia-main-campus", sc = INC[uva][5] - INC[uva][4];
  check("$110k+ aid: one finite, non-negative value per school", vals.length > 2500 && vals.every(v => Number.isFinite(v) && v >= 0),
    `${vals.length} schools`);
  check("$110k+ aid at UVA: IPEDS all-student average below Scorecard's federal-aid-only figure",
    A[uva] > 0 && A[uva] < sc, `$${A[uva]} vs Scorecard $${sc}`);
  // Howard's 2022-23 report left institutional grants out of its federal-aid group, which would
  // credit them all to students without federal aid ($42.8k); flagged, it uses scaled Scorecard.
  const how = "howard-university", hsc = INC[how][5] - INC[how][4];
  check("$110k+ aid: inconsistent IPEDS reports fall back to scaled Scorecard (Howard)",
    A[how] > 0 && A[how] <= hsc, `$${A[how]} vs Scorecard $${hsc}`);
}

// Taxes: earnings on every path are compared after tax (D.TAX; OECD Education at a Glance A5).
{
  const R = W.ROI_DATA;
  // $50,000 single: taxable $33,900 → 10% × 12,400 + 12% × 21,500 = $3,820 federal; FICA 7.65% =
  // $3,825; state/local 2.4% + (50,000 − 34,700) / (62,200 − 34,700) × 1.1% ≈ 2.312% → $1,156.
  const st = 0.013 + (50000 - 34700) / (62200 - 34700) * 0.011;
  check("Taxes at $50k: federal $3,820, FICA 7.65%, state/local interpolated (ITEP)",
    close(C.incomeTax(50000), 3820) && close(C.afterTax(50000), 50000 - 3820 - 3825 - 50000 * st),
    `after tax $${Math.round(C.afterTax(50000))}`);
  check("Taxes: none at $0; below the standard deduction only FICA and state/local",
    C.afterTax(0) === 0 && C.incomeTax(16000) === 0, `$16k → $${Math.round(C.afterTax(16000))}`);
  // Above $1.89M every rate is flat: an extra $100k keeps 1 − 37% federal − 1.45% Medicare −
  // 0.9% Additional Medicare − 4% state/local, and no Social Security (past the wage base).
  const extra = C.afterTax(2100000) - C.afterTax(2000000);
  check("Taxes: top bracket; Social Security stops at the wage base; Additional Medicare applies",
    close(extra, 100000 * (1 - 0.37 - 0.0145 - 0.009 - 0.04)), `keeps $${Math.round(extra)} of $100k`);
  // Average tax rate rises with pay.
  const avg = [20000, 40000, 80000, 160000, 320000].map(g => 1 - C.afterTax(g) / g);
  check("Taxes: average rate rises with pay", avg.every((v, i) => i === 0 || v > avg[i - 1]),
    avg.map(v => (v * 100).toFixed(1) + "%").join(" → "));
  // Degree path: after-tax pay, employment-weighted; debt burden still on pre-tax pay.
  const r = C.computeROI({ schoolId: "university-of-virginia-main-campus", programId: "economics", residency: "in",
    years: 4, living: "on-campus", aid: 0, loanTerm: 10, loanRate: 0.0652, finishChance: 1 });
  const econ = C.getProgram("economics"), pay = (wy) => C.degreeSalaryAtYear(r.salStart, r.salMid, econ, null, wy);
  check("Degree path: pay after tax × employment rate; debt-to-income on pre-tax pay",
    [0, 10, 40].every(wy => close(r.series[4 + wy].degreeIncome, C.afterTax(pay(wy)) * r.empRate)) &&
    close(r.monthlyIncomeYr1, pay(0) * r.empRate / 12),
    `yr-1 $${Math.round(pay(0))} pre-tax → $${Math.round(r.series[4].degreeIncome)} after tax (expected)`);
  check("RAP still uses pre-tax AGI", close(r.repayment.rap.agiNominal / Math.pow(1 + R.INFLATION, 4.5 + 0.5), pay(0)));
}

// Time to degree (ttd.js, IPEDS): finishers split into on time, 1 and 2 years late. The checks
// above run without ttd.js (everyone on time); these load it in a second sandbox.
{
  const ctx3 = { window: {}, console }; ctx3.window.window = ctx3.window; vm.createContext(ctx3);
  for (const f of ["data.js", "earnings.js", "ttd.js", "calc.js"])
    vm.runInContext(fs.readFileSync(path.join(__dirname, f), "utf8").replace(/^const |^let /gm, "var "), ctx3);
  const T = ctx3.window.ROI_TTD, C3 = ctx3.window.ROI_CALC;
  const all = [...Object.values(T.schools), ...Object.values(T.median).flatMap(m => [m.b, m.a]), T.pooled.b, T.pooled.a];
  check("ttd.js: every split is 2 or 3 shares in [0, 1] summing to 1",
    all.length > 2500 && all.every(s => (s.length === 2 || s.length === 3) && s.every(p => p >= 0 && p <= 1) &&
      Math.abs(s.reduce((a, p) => a + p, 0) - 1) < 1e-9), `${Object.keys(T.schools).length} schools with their own split`);
  // GMU, IPEDS DRVGR2023: bachelor's within 4/5/6 years 48/64/69% → 0.696/0.232/0.072.
  const gmu = C3.getSchool("george-mason-university"), econ = C3.getProgram("economics");
  const tg = C3.timeToDegree(gmu, econ, 4);
  check("Time to degree: a school's own IPEDS split (GMU 4/5/6 years)",
    tg.source === "school" && tg.shares.join() === "0.696,0.232,0.072", tg.shares.join(" / "));
  check("Time to degree: a chosen longer time is the plan (no split)", C3.timeToDegree(gmu, econ, 5).shares.join() === "1");
  const assoc = C3.getProgram(W.ROI_DATA.PROGRAMS.find(p => p.typical_years === 2).id);
  const ta = C3.timeToDegree(gmu, assoc, 2);
  check("Time to degree: a 2-year program at a 4-year school uses a 2-year median",
    ta.source === "type" && ta.shares.length === 2, ta.shares.join(" / "));
  const tx = C3.timeToDegree({ id: "nowhere", type: "Public 4-yr" }, econ, 4);
  check("Time to degree: a school without IPEDS data uses its type's median", tx.source === "type" && tx.shares.join() === T.median["Public 4-yr"].b.join());

  // The blended result = shares × the results of finishing in 4, 5 and 6 years (NPV is linear in
  // the flows). 5 and 6 years are "chosen", so they're single paths; 4 years alone comes from
  // the first sandbox (no ttd.js). The loan shown stays the on-time plan.
  const opts = { schoolId: "george-mason-university", programId: "economics", residency: "in", living: "on-campus",
    aid: 0, incomeBracket: 2, loanTerm: "auto", loanRate: 0.0652, finishChance: 1 };
  const r4 = C3.computeROI({ ...opts, years: 4 }), r5 = C3.computeROI({ ...opts, years: 5 }), r6 = C3.computeROI({ ...opts, years: 6 });
  const on = C.computeROI({ ...opts, years: 4 });
  const s = r4.timeToDegree.shares, want = s[0] * on.npv + s[1] * r5.npv + s[2] * r6.npv;
  check("Time to degree: result = on-time / 5-year / 6-year results weighted by the split",
    Math.abs(r4.npv - want) < 1 && Math.abs(r4.ifFinish.npv - r4.npv) < 1 &&
    Math.abs(r4.pvCost - (s[0] * on.pvCost + s[1] * r5.pvCost + s[2] * r6.pvCost)) < 1,
    `NPV on time $${Math.round(on.npv)}, 5 yr $${Math.round(r5.npv)}, 6 yr $${Math.round(r6.npv)} → $${Math.round(r4.npv)}`);
  check("Time to degree: loan figures stay the on-time plan",
    close(r4.principal, on.principal) && close(r4.monthlyPay, on.monthlyPay) && r4.timeToDegree.expectedYears > 4,
    `expected ${r4.timeToDegree.expectedYears.toFixed(2)} years`);
  // Late years get no AOTC (4-year limit) and the 5th/6th year's loans are capped at the year-3+
  // Direct Loan limit: the 5-year path's extra cost = one year's net cost.
  check("Time to degree: a 5th year costs a full year's net price (no AOTC)",
    close(r5.netCost - on.netCost, r5.yearly.net), `+$${Math.round(r5.netCost - on.netCost)}`);

  // 2+2: the transfer university's split, the same as starting there; extra years at its price.
  const cc = W.ROI_DATA.SCHOOLS.find(x => x.type === "Public 2-yr").id;
  const p2 = { ccId: cc, univId: "george-mason-university", programId: "economics", incomeBracket: 2, finishChance: 1, loanRate: 0.0652 };
  const a = C3.compute2plus2(p2), b = C.compute2plus2(p2);
  check("2+2: time to degree uses the transfer university's split and lowers the result",
    a.timeToDegree.shares.join() === tg.shares.join() && a.npv < b.npv && close(a.principal, b.principal),
    `NPV $${Math.round(b.npv)} → $${Math.round(a.npv)}`);
}

process.exit(results.every(Boolean) ? 0 : 1);
