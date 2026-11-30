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
process.exit(results.every(Boolean) ? 0 : 1);
