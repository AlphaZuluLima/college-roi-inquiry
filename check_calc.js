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
  const ok = school === 0 && Math.abs(repaid - r.totalAllIn) < 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}`);
  console.log(`     net cost ${Math.round(r.netCost)} | paid in school ${Math.round(school)} | ` +
              `repaid ${Math.round(repaid)} (expected ${Math.round(r.totalAllIn)}) | net ROI ${Math.round(r.netRoi)}`);
  return ok;
}

const results = [
  summarize("computeROI: UVA CS, in-state, on-campus", C.computeROI({
    schoolId: "university-of-virginia-main-campus", programId: "computer-science",
    residency: "in", years: 4, living: "on-campus", aid: 0, loanTerm: 10, loanRate: 0.0639,
  })),
  summarize("computeROI: UVA liberal arts, bracket 1 (AOTC)", C.computeROI({
    schoolId: "university-of-virginia-main-campus", programId: "liberal-arts",
    residency: "in", years: 4, living: "on-campus", aid: 0, incomeBracket: 1, loanTerm: 10, loanRate: 0.0639,
  })),
  summarize("compute2plus2: CC → UVA CS", C.compute2plus2({
    ccId: W.ROI_DATA.SCHOOLS.find(s => s.type === "Public 2-yr").id,
    univId: "university-of-virginia-main-campus", programId: "computer-science",
    loanTerm: 10, loanRate: 0.0639,
  })),
];
function check(label, ok, detail) {
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${detail ? `\n     ${detail}` : ""}`);
  results.push(!!ok);
}
const close = (a, b) => Math.abs(a - b) < 0.01;

// #3: Scorecard-backed salaries keep the program's mid/start trajectory.
const cs = C.computeROI({
  schoolId: "university-of-virginia-main-campus", programId: "computer-science",
  residency: "in", years: 4, living: "on-campus", aid: 0, loanTerm: 10, loanRate: 0.0639,
});
check("Scorecard salMid/salStart matches program ratio",
  close(cs.salMid / cs.salStart, cs.program.salary_mid / cs.program.salary_start),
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
    p22.totalAotc > 0 && p22.pslf === true && close(p22.monthlyPay, std.monthlyPay),
    `AOTC ${p22.totalAotc} · PSLF payment ${Math.round(p22.monthlyPay)}/mo`);
}

process.exit(results.every(Boolean) ? 0 : 1);
