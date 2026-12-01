// calc.js — Financial math for the ROI calculator.
// All money values in constant-dollar (real) terms; salary growth params are real rates.
// Rates as decimal (0.07 = 7%).

(function () {
  const D = window.ROI_DATA;

  const HORIZON_YEARS = 50;
  const PSLF_TERM    = 10;    // years of qualifying payments before forgiveness
  const RAP_MIN_MONTHLY = 10; // RAP minimum payment, $/month
  const RAP_PRINCIPAL_MATCH = 50; // RAP: principal falls by at least min($50, payment) each month
  const RAP_TERM     = 30;    // RAP forgives any balance after 360 payments
  // Tiered Standard plan, the only fixed plan for loans first disbursed on/after July 1, 2026
  // (P.L. 119-21): the term is set by the balance entering repayment — under $25,000 → 10 yrs,
  // $25,000–$49,999 → 15, $50,000–$99,999 → 20, $100,000+ → 25 (NCLC, July 2026). Its payments
  // do not count toward PSLF. Thresholds are nominal dollars (no inflation indexing in the law).
  const TIERED_STANDARD = [[25000, 10], [50000, 15], [100000, 20], [Infinity, 25]];

  function clamp(n, lo, hi) { return Math.min(hi, Math.max(lo, n)); }

  function monthlyPayment(principal, annualRate, termYears) {
    if (principal <= 0) return 0;
    const n = Number(termYears) * 12;
    if (!Number.isFinite(n) || n <= 0) return 0;
    const r = Number(annualRate) / 12;
    if (!Number.isFinite(r) || r < 0) return 0;
    if (r === 0) return principal / n;
    return (principal * r) / (1 - Math.pow(1 + r, -n));
  }

  function totalLoanInterest(principal, annualRate, termYears) {
    const n = Number(termYears) * 12;
    if (principal <= 0 || !Number.isFinite(n) || n <= 0) return 0;
    const m = monthlyPayment(principal, annualRate, termYears);
    return Math.max(0, m * n - principal);
  }

  function getSchool(id) { return D.SCHOOLS.find(s => s.id === id); }
  function getProgram(id) { return D.PROGRAMS.find(p => p.id === id); }
  function getMultiplier(schoolId, programId) {
    const m = D.SCHOOL_MULT[schoolId];
    if (!m) return 1.0;
    return m[programId] ?? m.default ?? 1.0;
  }

  function annualCost(school, opts) {
    const tuition = opts.residency === "in" ? school.tuition_in : school.tuition_out;
    let rb = school.room_board;
    if (opts.living === "with-parents") rb = Number(opts.livingExpenses) || 0;
    else if (opts.living === "off-campus") rb = Math.round(rb * 0.85);
    const books = Number(school.books) || 0;
    const aid = Number(opts.aid) || 0;
    return {
      tuition,
      roomBoard: rb,
      books,
      gross: tuition + rb + books,
      aid,
      net: Math.max(0, tuition + rb + books - aid),
    };
  }

  function projectedSalary(school, program, opts) {
    const mult = getMultiplier(school.id, program.id) * (opts.scenarioMult ?? 1.0);
    const start = program.salary_start * mult;
    const mid = program.salary_mid * mult;
    return { start, mid, mult };
  }

  // Salary in work year `year`: geometric climb from start (year 0) to mid (year 10), then
  // `growth` per year, switching to `lateGrowth` after `lateStart` work years (career plateau).
  // Omitting lateGrowth keeps a single rate after year 10 (used by the HS path).
  function salaryAtYear(start, mid, growth, year, lateGrowth = growth, lateStart = Infinity) {
    const s = Math.max(1, start);
    const m = Math.max(1, mid);
    if (year <= 0) return s;
    if (year <= 10) {
      const t = year / 10;
      return Math.exp(Math.log(s) * (1 - t) + Math.log(m) * t);
    }
    const midYears  = Math.min(year, lateStart) - 10;
    const lateYears = Math.max(0, year - lateStart);
    return m * Math.pow(1 + growth, midYears) * Math.pow(1 + lateGrowth, lateYears);
  }

  // Degree holder's salary path: program growth capped at MIDCAREER_GROWTH_CAP for work years
  // 10–LATE_CAREER_START, then economy-wide LATE_CAREER_GROWTH (see data.js for the basis).
  // A user override (Tweaks → salary growth) replaces the capped mid-career rate.
  function degreeSalaryAtYear(salStart, salMid, program, overrideGrowth, year) {
    const growth = overrideGrowth ?? Math.min(Number(program.growth) || 0, D.MIDCAREER_GROWTH_CAP);
    return salaryAtYear(salStart, salMid, growth, year, D.LATE_CAREER_GROWTH, D.LATE_CAREER_START);
  }

  // ── Shared model pieces (used by both computeROI and compute2plus2) ────────────────────────

  // Optimistic/pessimistic outlook for the person's earnings. Applied to every earnings path
  // (degree, HS-only, some college): someone who out-earns peers with a degree would likely
  // out-earn them without one too — ability raises earnings on both paths (Card 1999, Handbook
  // of Labor Economics ch. 30, finds the ability component of measured returns small, ~10%).
  function scenarioMultiplier(scenario) {
    return scenario === "optimistic" ? 1.12
         : scenario === "pessimistic" ? 0.85
         : 1.0;
  }

  // American Opportunity Tax Credit (IRS Pub 970, 2025 — rules unchanged by OBBBA except the
  // SSN/EIN filing requirements noted below).
  //   • Credit = 100% of the first $2,000 + 25% of the next $2,000 of qualified expenses
  //     → max $2,500 per student per year.
  //   • Qualified expenses = tuition, required fees, books/supplies/equipment — NOT room and
  //     board — reduced by tax-free grants/scholarships (incl. Pell).
  //   • Claimable for at most 4 tax years per student (first 4 years of postsecondary study).
  //   • 40% is refundable (max $1,000); the rest only offsets income tax owed.
  //   • MAGI phase-out: $80k–$90k single/HoH, $160k–$180k married filing jointly.
  // Share of the computed credit a family actually receives, by income bracket:
  //   Bracket 0 (<$30k): 40% — little or no income tax, so only the refundable part (≤ $1,000).
  //   Brackets 1–3 ($30k–$110k): 100% — assumes parents file jointly (MFJ phase-out starts $160k).
  //   Bracket 4 ($110k+): 0% — conservative: single filers are fully phased out, and the bracket
  //     is open-ended, so MFJ families above $180k get nothing. (MFJ families at $110k–$160k
  //     would in fact get the full credit.)
  //   Manual (null): 0% (user controls aid directly).
  // Not modeled: from tax year 2026 the claimant (and a dependent student) needs a work-valid SSN,
  // and Form 8863 requires the school's EIN.
  const AOTC_SHARE_BY_BRACKET = [0.4, 1, 1, 1, 0];
  const AOTC_MAX_YEARS        = 4;
  // Annual AOTC for one year at a school.
  // Assumes the family makes the Pub 970 scholarship election: grant aid is applied to room and
  // board first (that portion is reported as the student's taxable income — usually taxed at 0%
  // for low-income students, under the standard deduction), and only aid beyond room and board
  // reduces qualified expenses. So qualified = tuition + books − max(0, aid − room & board).
  // Living with parents has no room-and-board cost to absorb aid (unless personal expenses are
  // entered), so aid then reduces tuition directly.
  function aotcForYear(incomeBracket, yearly) {
    const share = (incomeBracket != null && incomeBracket >= 0) ? (AOTC_SHARE_BY_BRACKET[incomeBracket] ?? 0) : 0;
    if (share === 0) return 0;
    const aidToTuition = Math.max(0, (Number(yearly.aid) || 0) - (Number(yearly.roomBoard) || 0));
    const qualified = Math.max(0, (Number(yearly.tuition) || 0) + (Number(yearly.books) || 0) - aidToTuition);
    const credit = Math.min(qualified, 2000) + 0.25 * clamp(qualified - 2000, 0, 2000);
    return credit * share;
  }

  // Start and mid-career (≈ work year 10) salary for a school × program.
  // Without Scorecard data: the program's BLS profile scaled by the school multiplier.
  // With Scorecard data: start from the school-specific sal2yr (it already embeds the school
  // premium, so the multiplier is not applied again) and grow it by the program's own
  // mid/start ratio, so the career trajectory has the same shape as the no-Scorecard path —
  // better data shifts the salary level without flattening the curve.
  //
  // Each source is measured at a different point in a career (D.SALARY_ANCHORS), so the curve is
  // placed through the points where the data was actually measured and then read off at work
  // year 0 (salStart) and work year 10 (salMid):
  //   • program data: salary_start at index 0.5, salary_mid at 9.5
  //   • Scorecard: sal2yr at index 1.5, growing at the program's own early-career rate
  function salaryProfile(school, program, scenarioMult) {
    const A = D.SALARY_ANCHORS;
    const sal = projectedSalary(school, program, { scenarioMult });
    const start = Number(program.salary_start), mid = Number(program.salary_mid);
    // Program's early-career growth per year, between its two measured points.
    const g = start > 0 && mid > 0
      ? Math.pow(mid / start, 1 / (A.programMid - A.programStart))
      : 1 + (Number(program.growth) || 0);
    const sal2yr = (window.ROI_EARNINGS || {})[school.id]?.[program.id]?.sal2yr;
    const [v, t] = sal2yr ? [sal2yr * scenarioMult, A.scorecard2yr] : [sal.start, A.programStart];
    const salStart = v / Math.pow(g, t);
    return { salStart, salMid: v * Math.pow(g, 10 - t), mult: sal.mult, fromScorecard: !!sal2yr };
  }

  // HS-only salary curve, placed through its two measured points (D.SALARY_ANCHORS) and read off
  // at age 18 (index 0) and index 10, the inputs salaryAtYear expects.
  function hsCurve() {
    const A = D.SALARY_ANCHORS;
    const g = Math.pow(D.HS_GRAD_SALARY_MID / D.HS_GRAD_SALARY_START, 1 / (A.hsMid - A.hsStart));
    return { start: D.HS_GRAD_SALARY_START / Math.pow(g, A.hsStart), mid: D.HS_GRAD_SALARY_START * Math.pow(g, 10 - A.hsStart) };
  }

  // Loan balance when repayment starts, in today's dollars. Each school year's cost is disbursed
  // at the start of that year and accrues interest (unsubsidized Direct Loans) through school and
  // the grace period. Real terms: nominal balance ÷ inflation since today, i.e. each cost grows at
  // (1 + loanRate) / (1 + INFLATION). Payments are then deflated from the start of repayment
  // (pathFlows), which together give the loan's cost in today's dollars.
  function balanceAtRepayment(costsByYear, loanRate) {
    const L = costsByYear.length;
    const g = (1 + loanRate) / (1 + D.INFLATION);
    return costsByYear.reduce((a, c, y) => a + Math.max(0, c) * Math.pow(g, L - y + D.LOAN_GRACE_YEARS), 0);
  }

  // Expected share of each year employed, from BLS unemployment rates by education level — the
  // same measure the HS path uses (D.EMPLOY_RATE.hs), so both sides are discounted alike.
  // 2-year programs (associate's and trade/certificate programs) use the associate's rate,
  // the closest BLS category. Not used: school.employ_6mo (derived from earnings by
  // update_employ.py, so it would double-count the salary data) and program.employ_field
  // (in-field share — people working outside their field still earn, and the salary medians
  // already include them). scenarioMult is NOT applied here: it moves salary level only.
  function employmentRate(program) {
    const E = D.EMPLOY_RATE;
    return program.typical_years === 2 ? E.associate : E.bachelor;
  }

  // Pay after taxes for one person's yearly earnings (today's dollars): federal income tax
  // (single filer, standard deduction), Social Security and Medicare, and the average state and
  // local income tax rate for that income (D.TAX has the sources). Loan payments and savings come
  // out of after-tax pay, so every earnings path is compared after tax. RAP still uses pre-tax AGI.
  function incomeTax(gross) {
    let tax = 0, lo = 0;
    const taxable = Math.max(0, gross - D.TAX.standardDeduction);
    for (const [hi, rate] of D.TAX.federal) {
      if (taxable <= lo) break;
      tax += (Math.min(taxable, hi) - lo) * rate;
      lo = hi;
    }
    return tax;
  }
  function stateLocalRate(gross) {
    const pts = D.TAX.stateLocal;
    if (gross <= pts[0][0]) return pts[0][1];
    for (let i = 1; i < pts.length; i++) {
      const [x1, r1] = pts[i], [x0, r0] = pts[i - 1];
      if (gross <= x1) return r0 + (r1 - r0) * (gross - x0) / (x1 - x0);
    }
    return pts[pts.length - 1][1];
  }
  function afterTax(gross) {
    const T = D.TAX;
    if (!(gross > 0)) return 0;
    const payroll = Math.min(gross, T.ssWageBase) * T.ssRate + gross * T.medicareRate
      + Math.max(0, gross - T.addlMedicareOver) * T.addlMedicareRate;
    return gross - incomeTax(gross) - payroll - gross * stateLocalRate(gross);
  }

  // Loan inputs: blank/invalid → default, but 0% is a real rate (a family loan, or paying cash).
  function resolveLoanRate(v) {
    const n = Number(v);
    return (v === "" || v == null || !Number.isFinite(n) || n < 0) ? D.FED_LOAN_RATE : n;
  }
  // Tiered Standard term for a nominal balance entering repayment.
  function tieredStandardTerm(nominalBalance) {
    return TIERED_STANDARD.find(([limit]) => nominalBalance < limit)[1];
  }
  // Standard-plan term: "auto" (or blank) = the Tiered Standard term for the balance. A chosen
  // term may be shorter (paying faster is always allowed) but not longer than the tier allows.
  function standardTerm(choice, nominalBalance) {
    const tier = tieredStandardTerm(nominalBalance);
    const n = Number(choice);
    return choice === "auto" || choice == null || choice === "" || !(n > 0) ? tier : Math.min(n, tier);
  }

  // RAP monthly payment for a nominal AGI: a flat % of the whole AGI by bracket —
  // $10,001–$20,000 → 1%, $20,001–$30,000 → 2%, …, $90,001–$100,000 → 9%, over $100,000 → 10% —
  // with a $10/month minimum (CRS IF13075). Brackets are fixed nominal dollars.
  // NOTE: RAP also cuts the payment by $50/month per dependent, omitted here because household
  // size is unknown, so payments are overstated for borrowers with dependents.
  function rapRatePct(agi) { return clamp(Math.ceil(agi / 10000) - 1, 0, 10); }
  function rapMonthly(agi) { return Math.max(RAP_MIN_MONTHLY, agi * rapRatePct(agi) / 100 / 12); }

  // Month-by-month RAP repayment in nominal dollars. Each month: interest accrues; the payment
  // covers interest first; interest the payment doesn't cover is waived (not added to the
  // balance); and the principal falls by at least min($50, payment) (the RAP principal match).
  // Returns the amount paid in each year and the balance left after `years`.
  function simulateRap(balance, loanRate, agiNominalAt, years) {
    let b = balance;
    const paid = [];
    for (let k = 0; k < years; k++) {
      const due = rapMonthly(agiNominalAt(k));
      let yr = 0;
      for (let m = 0; m < 12 && b > 0.005; m++) {
        const interest = b * loanRate / 12;
        const p = Math.min(due, b + interest);
        const principalPaid = Math.max(0, p - interest);
        b = Math.max(0, b - Math.max(principalPaid, Math.min(RAP_PRINCIPAL_MATCH, p)));
        yr += p;
      }
      paid.push(yr);
    }
    return { paid, remaining: b };
  }

  // A fixed-payment loan (Tiered Standard, or a private loan): the payment is fixed in nominal
  // dollars, so it shrinks in real terms — deflated from the start of repayment to the middle of
  // each payment year (the balance is already in today's dollars at that point).
  function fixedPlan(balance, loanRate, term) {
    const monthly = monthlyPayment(balance, loanRate, term);
    const interest = totalLoanInterest(balance, loanRate, term);
    const years = balance > 0 ? term : 0;
    return {
      monthlyPay: monthly, termYears: years, pslfForgiven: 0,
      realPayments: Array.from({ length: years }, (_, k) => monthly * 12 / Math.pow(1 + D.INFLATION, k + 0.5)),
      totalInterest: interest, totalAllIn: balance + interest,
    };
  }

  // Loan repayment for the balance entering repayment (today's dollars), `toRepay` years from now
  // (school years + grace). The Tiered Standard plan, or PSLF on RAP (PSLF_TERM years of
  // payments, then tax-free forgiveness), plus an informational RAP projection.
  // agiAt(k): real AGI in repayment year k (salary path; the student's own income).
  //
  // Real vs nominal: the balance is in today's dollars; the loan itself, the Tiered Standard
  // thresholds and RAP's brackets are nominal, so they're compared at (1 + INFLATION)^toRepay —
  // and RAP's brackets creep as nominal pay rises. realPayments[k] = what is paid in repayment
  // year k, in today's dollars.
  function loanPlan(balance, loanRate, loanTerm, agiAt, pslf, toRepay) {
    const infl = (t) => Math.pow(1 + D.INFLATION, t);
    const nominal = balance * infl(toRepay);
    const agiNominalAt = (k) => agiAt(k) * infl(toRepay + k + 0.5);

    // Tiered Standard: fixed nominal payment, so it shrinks in real terms over the loan.
    const term = standardTerm(loanTerm, nominal);
    const std = fixedPlan(balance, loanRate, term);

    // RAP (informational unless PSLF): first-year payment in today's dollars.
    const agi0 = agiNominalAt(0);
    const repayment = {
      standard: { monthly: std.monthlyPay, termYears: term, tiered: term === tieredStandardTerm(nominal), forgives: false },
      rap: { monthly: balance > 0 ? rapMonthly(agi0) / infl(toRepay + 0.5) : 0, termYears: RAP_TERM, forgives: true,
             ratePct: rapRatePct(agi0), agiNominal: agi0 },
    };

    if (!pslf) return { ...std, repayment };

    // PSLF: RAP payments (Tiered Standard payments don't qualify) for PSLF_TERM years, rising
    // with income, then the remaining balance is forgiven tax-free. A high earner may pay the
    // loan off first; then payments stop and nothing is forgiven.
    const sim = balance > 0 ? simulateRap(nominal, loanRate, agiNominalAt, PSLF_TERM) : { paid: [], remaining: 0 };
    const realPayments = sim.paid.map((p, k) => p / infl(toRepay + k + 0.5)).filter(p => p > 0);
    const totalPaid = realPayments.reduce((a, p) => a + p, 0);
    return {
      monthlyPay: realPayments.length ? realPayments[0] / 12 : 0, termYears: realPayments.length,
      realPayments, totalInterest: Math.max(0, totalPaid - balance), totalAllIn: totalPaid,
      pslfForgiven: sim.remaining / infl(toRepay + PSLF_TERM), repayment,
    };
  }

  // Cash flows for one outcome (finish, or leave without a degree). The net cost of each year
  // attended is financed that year (financing: student loans, then Parent PLUS, then a private
  // loan or savings). School years carry no income; their only out-of-pocket cost is any part
  // paid from savings (loan.cash). Loans enter as payments after leaving school.
  // (Not modeled: subsidized loans, which don't accrue interest while in school.)
  //
  // Earnings on every path are after tax (afterTax), since payments come out of after-tax pay.
  // Everything is in constant (real) dollars:
  //   • Loan payments come from loanPlan as real amounts per repayment year (realPayments):
  //     fixed nominal standard payments deflated by INFLATION; PSLF/RAP payments from the
  //     month-by-month simulation, deflated the same way.
  //   • Living costs: during the school years the HS-only worker pays the same room and board /
  //     living costs as the student (hsLivingCost(y)), out of wages — the student's are financed
  //     by the loan. After school, neither path deducts living costs, so
  //     living costs only count where they actually differ.
  //   • `forgone` = the HS wages (net of those living costs) given up in each school year; it is
  //     part of the degree's full cost for the verdict.
  // incomeAt(y, workYear): earnings in calendar year y (age 18 + y); workYear = years since leaving.
  function pathFlows({ schoolYears, incomeAt, loan, hsLivingCost, earnMult = 1 }) {
    const realPayment = (workYear) => loan.realPayments[workYear] || 0;
    const cashAt = (y) => (loan.cash && loan.cash[y]) || 0; // paid from savings while in school
    const totalRepaidReal = loan.realPayments.reduce((a, p) => a + p, 0) + (loan.cashPaid || 0);

    const flows = [];
    for (let y = 0; y < HORIZON_YEARS; y++) {
      const hsIncome  = hsAnnual(y, earnMult);
      const inSchool  = y < schoolYears;
      const hsExpense = inSchool ? (hsLivingCost(y) || 0) : 0;
      let degreeIncome = 0, degreeExpense = inSchool ? cashAt(y) : 0;
      if (!inSchool) {
        const workYear = y - schoolYears;
        degreeIncome = incomeAt(y, workYear);
        degreeExpense = realPayment(workYear);
      }
      flows.push({ degreeIncome, degreeExpense, hsIncome, hsExpense, forgone: inSchool ? hsIncome - hsExpense : 0 });
    }
    return { flows, totalRepaidReal };
  }

  // Probability-weighted average of outcomes. Every quantity downstream (cumulative totals, NPV,
  // full cost) is linear in the yearly flows, so blending flows gives the expected values.
  function blendPaths(paths) {
    const live = paths.filter(p => p.p > 0);
    const total = live.reduce((a, p) => a + p.p, 0) || 1;
    const keys = ["degreeIncome", "degreeExpense", "hsIncome", "hsExpense", "forgone"];
    const flows = live[0].flows.map((_, y) => {
      const f = {};
      for (const k of keys) f[k] = live.reduce((a, p) => a + p.p * p.flows[y][k], 0) / total;
      return f;
    });
    const totalRepaidReal = live.reduce((a, p) => a + p.p * p.totalRepaidReal, 0) / total;
    return { flows, totalRepaidReal };
  }

  // Cumulative series, lifetime totals, NPV and verdict from (possibly blended) yearly flows.
  // yearsCount = the finishing student's years in school (for chart phases and break-even).
  function summarize({ flows, totalRepaidReal, yearsCount, phaseOf, discount }) {
    const series = [];
    let cumDegreeNet = 0, cumHsNet = 0, cumInvestAlt = 0, cumDegreeIncome = 0;
    let costRecoveryYear = null; // when cumulative earnings cover everything repaid on the loan
    let beatHsYear = null;       // when cumDegreeNet >= cumHsNet (degree outearns HS path)

    flows.forEach((f, y) => {
      cumDegreeNet    += (f.degreeIncome - f.degreeExpense);
      cumDegreeIncome += f.degreeIncome;
      cumHsNet        += (f.hsIncome - f.hsExpense);
      // "Invest the cost" alternative: invest each loan payment at the time it would be paid.
      cumInvestAlt = cumInvestAlt * (1 + D.SP500_REAL_RETURN) + f.degreeExpense;

      if (costRecoveryYear === null && y >= yearsCount && cumDegreeIncome >= totalRepaidReal) costRecoveryYear = y;
      if (beatHsYear === null && y >= yearsCount && cumDegreeNet >= cumHsNet) beatHsYear = y;

      const point = {
        year: y, age: 18 + y,
        degreeNet: cumDegreeNet, hsNet: cumHsNet,
        investAlt: cumInvestAlt + cumHsNet,
        degreeIncome: f.degreeIncome, degreeExpense: f.degreeExpense,
        hsIncome: f.hsIncome, hsExpense: f.hsExpense,
      };
      if (phaseOf) point.phase = phaseOf(y);
      series.push(point);
    });

    const last = series[series.length - 1];
    const lifetimeDegree = last.degreeNet;
    const lifetimeHs     = last.hsNet;
    const netRoi         = lifetimeDegree - lifetimeHs;

    // NPV of the degree vs. HS-only, and the present value of the degree's full cost: the loan
    // payments plus the HS wages given up during school (net of the living costs both paths pay).
    let npv = 0, pvCost = 0;
    flows.forEach((f, y) => {
      const df = Math.pow(1 + discount, y);
      npv    += ((f.degreeIncome - f.degreeExpense) - (f.hsIncome - f.hsExpense)) / df;
      pvCost += (f.degreeExpense + f.forgone) / df;
    });

    // Verdict: present-value gain as a multiple of the present-value full cost, so timing counts
    // (a dollar at 60 isn't a loan dollar at 23) and cheap and expensive programs are judged on
    // the same scale. Thresholds match the verdict wording:
    //   strong   — gain ≥ 3× cost ("pays off many times over": total return ≥ 4× what it cost)
    //   moderate — gain ≥ 1× cost ("comfortably exceed": at least doubles the money)
    //   marginal — gain > 0 but less than the cost ("works out, but barely")
    //   negative — NPV ≤ 0
    // Across every school × offered program in the dataset (in-state, on campus, each income
    // bracket's aid, 3% discount, default completion risk and time to degree, after-tax
    // earnings), Dec 2026: median multiple 3.4× / 3.8× / 3.5× / 2.8× / 1.8× for <$30k … $110k+
    // families; 50% strong, 29% moderate, 12% marginal, 9% negative.
    const npvMultiple = pvCost > 0 ? npv / pvCost : (npv > 0 ? Infinity : -Infinity);
    let verdict;
    if (npv <= 0) verdict = "negative";
    else if (npvMultiple >= 3) verdict = "strong";
    else if (npvMultiple >= 1) verdict = "moderate";
    else verdict = "marginal";

    return {
      series, costRecoveryYear, beatHsYear,
      lifetimeDegree, lifetimeHs, lifetimeInvest: last.investAlt, netRoi,
      lifetimeEarnings: series.reduce((a, s) => a + s.degreeIncome, 0), // after tax
      npv, pvCost, npvMultiple, discountRate: discount, verdict, totalRepaidReal,
    };
  }

  // HS-only earnings by calendar year, with the same kind of employment discount as the degree
  // path (see employmentRate).
  // `mult` is the scenario multiplier: an optimistic/pessimistic outlook describes the person,
  // so it scales earnings on every path, not just the degree (see scenarioMultiplier).
  // hsPay = pre-tax pay while working; hsAnnual = expected pay after tax (tax applies to the pay
  // of a working year, then the employment rate weights it).
  function hsPay(y, mult = 1) {
    const c = hsCurve();
    return salaryAtYear(c.start, c.mid, D.HS_GRAD_GROWTH, y) * mult;
  }
  function hsAnnual(y, mult = 1) {
    return afterTax(hsPay(y, mult)) * D.EMPLOY_RATE.hs;
  }

  // ── Completion risk ────────────────────────────────────────────────────────────────────────
  // Not every student finishes. Results are the probability-weighted average of finishing and
  // of leaving without a degree. A student who leaves repays what they borrowed for the years
  // attended and earns "some college, no degree" pay: the HS earnings path (by age) scaled by
  // BLS's some-college/HS earnings ratio, with the some-college employment rate.
  function someCollegePay(y, mult = 1) {
    return hsPay(y, mult) * D.SOME_COLLEGE_EARNINGS_RATIO;
  }
  function someCollegeIncome(y, mult = 1) {
    return afterTax(someCollegePay(y, mult)) * D.EMPLOY_RATE.someCollege;
  }
  // AGI proxy for a student who left after `years` of school, by repayment year k: their pre-tax
  // pay while working (no employment discount — the same basis as the degree path's AGI).
  function someCollegeAgi(years, mult) {
    return (k) => someCollegePay(years + k, mult);
  }

  // Default chance of finishing at one school: its College Scorecard completion rate (within
  // 150% of normal time — 6 years for a bachelor's).
  function defaultFinishChance(school) {
    const g = Number(school?.grad_rate);
    return Number.isFinite(g) && g > 0 ? clamp(g, 0, 1) : D.FALLBACK_GRAD_RATE;
  }
  // Time to degree: that completion rate counts everyone who finishes within 150% of normal
  // time, so not every finisher takes the normal time. Shares of graduates finishing on time,
  // 1 year late and 2 years late come from IPEDS (ttd.js: bachelor's within 4/5/6 years, 2-year
  // schools within 100%/150% of normal time), or the median for the school's type. They apply when
  // the "Years to complete" choice is the program's normal length; a longer choice is the plan.
  function timeToDegree(school, program, years) {
    const normal = Number(program?.typical_years) || 4;
    if (years !== normal) return { shares: [1], source: "chosen" };
    const T = window.ROI_TTD;
    const kind = years >= 4 ? "b" : "a", len = kind === "b" ? 3 : 2;
    const own = T?.schools?.[school?.id];
    if (Array.isArray(own) && own.length === len) return { shares: own, source: "school" };
    const m = T?.median?.[school?.type]?.[kind] ?? T?.pooled?.[kind];
    return m ? { shares: m, source: "type" } : { shares: [1], source: "none" };
  }
  // The finishing path as a blend of finishing on time and late: each extra year is another year
  // of cost (financed the same way, under the same loan limits; same aid, which is generous, since
  // many schools limit their own grants to 8 semesters) and starts degree earnings a year later. `onTime` = the on-time path (its loan is the plan shown); pathAt(years) builds the rest.
  function finisherBlend(ttd, years, onTime, pathAt) {
    const paths = ttd.shares.map((p, extra) => ({ p, ...(extra ? pathAt(years + extra) : onTime) }));
    const expectedYears = ttd.shares.reduce((a, p, extra) => a + p * (years + extra), 0);
    return { finisher: { years, ...blendPaths(paths) }, timeToDegree: { ...ttd, years, expectedYears } };
  }

  // Default chance of finishing a 2+2 path: national share of community-college starters who
  // transfer to a four-year school × share of those transfers who then earn a bachelor's (CCRC).
  function default2plus2FinishChance() {
    return D.CC_TRANSFER_RATE * D.TRANSFER_BACHELOR_RATE;
  }
  // Finish-vs-leave figures for the UI: the chance used, where it came from, and the results
  // for each side on its own (the headline result is their probability-weighted average).
  function completionSummary(finishChance, finishChanceDefault, override, finisher, leavers, yearsCount, discount, defaultSource) {
    const ifFinish = summarize({ ...finisher, yearsCount, discount });
    const live = leavers.filter(l => l.p > 0);
    const ifLeave = live.length ? summarize({ ...blendPaths(live), yearsCount: 0, discount }) : null;
    const pLeave = live.reduce((a, l) => a + l.p, 0);
    return {
      finishChance, finishChanceDefault,
      finishChanceSource: resolveChance(override, null) != null ? "override" : defaultSource,
      ifFinish: { netRoi: ifFinish.netRoi, npv: ifFinish.npv, npvMultiple: ifFinish.npvMultiple, verdict: ifFinish.verdict },
      ifLeave: ifLeave && {
        netRoi: ifLeave.netRoi, npv: ifLeave.npv,
        avgYears: pLeave > 0 ? live.reduce((a, l) => a + l.p * l.years, 0) / pLeave : null,
      },
    };
  }

  // How a dependent student's yearly cost (after grants, aid and the AOTC) is financed under
  // federal loan limits: the student's own Direct Loans first (annual and lifetime caps), then
  // Parent PLUS (annual and lifetime caps), and anything left is a private loan (nearly always
  // co-signed). Loan amounts are what is borrowed: origination fees come out of each
  // disbursement, so covering $X takes X / (1 − fee); the limits apply to the amount borrowed.
  function fundingPlan(netByYear) {
    const F = D.FEDERAL_AID;
    let directUsed = 0, plusUsed = 0;
    const years = netByYear.map((n, y) => {
      const need = Math.max(0, n);
      const lvl = Math.min(y, F.directAnnual.length - 1);
      const student = Math.min(need / (1 - F.directFee), F.directAnnual[lvl], Math.max(0, F.directAggregate - directUsed));
      directUsed += student;
      let left = Math.max(0, need - student * (1 - F.directFee));
      const plus = Math.min(left / (1 - F.plusFee), F.plusAnnual, Math.max(0, F.plusLifetime - plusUsed));
      plusUsed += plus;
      left = Math.max(0, left - plus * (1 - F.plusFee));
      return { year: y + 1, need, student, plus, gap: left < 0.005 ? 0 : left };
    });
    const sum = (k) => years.reduce((a, r) => a + r[k], 0);
    return { years, totalNeed: sum("need"), totalStudent: sum("student"), totalPlus: sum("plus"), totalGap: sum("gap") };
  }

  // Financing the years attended: each year's cost split by fundingPlan into three loans, each
  // accruing interest from its disbursement to repayment and repaid on its own terms —
  //   • student Direct Loans: Tiered Standard (term by the student's balance), or RAP under PSLF
  //   • Parent PLUS: 9.07% + 4.228% fee; Tiered Standard only (PLUS loans made from July 2026
  //     can't use RAP, so PSLF never applies), term by the parent's balance; deferred while the
  //     student is enrolled + 6 months
  //   • private: D.PRIVATE_LOAN rate and term (or a shorter chosen term)
  // All three are the household's cost, so every payment counts in the cash flows.
  // loanRate is the rate for the student's own loans (the "Loan rate" input).
  // gapFunding: how the cost beyond federal loans is paid — "private" (a private loan) or
  // "savings" (paid in cash in the year it's due: `cash[y]`, today's dollars, no interest).
  function financing(costsByYear, loanRate, loanTerm, agiAt, pslf, toRepay, gapFunding = "private") {
    const F = D.FEDERAL_AID, P = D.PRIVATE_LOAN;
    const fund = fundingPlan(costsByYear);
    const col = (k) => fund.years.map(y => y[k]);
    const nominalOf = (b) => b * Math.pow(1 + D.INFLATION, toRepay);
    // A chosen term can shorten the private loan but not stretch it: the rate is for P.term years.
    const privateTerm = Number(loanTerm) > 0 ? Math.min(Number(loanTerm), P.term) : P.term;
    const fromSavings = gapFunding === "savings";
    const cash = fromSavings ? col("gap") : col("gap").map(() => 0);
    const cashPaid = cash.reduce((a, v) => a + v, 0);
    const parts = [
      { kind: "student", rate: loanRate,   disbursed: col("student") },
      { kind: "plus",    rate: F.plusRate, disbursed: col("plus") },
      { kind: "private", rate: P.rate,     disbursed: fromSavings ? cash.map(() => 0) : col("gap") },
    ].map(p => {
      const borrowed = p.disbursed.reduce((a, v) => a + v, 0);
      const balance = balanceAtRepayment(p.disbursed, p.rate);
      const plan = p.kind === "student" ? loanPlan(balance, p.rate, loanTerm, agiAt, pslf, toRepay)
        : p.kind === "plus" ? fixedPlan(balance, p.rate, standardTerm(loanTerm, nominalOf(balance)))
        : fixedPlan(balance, p.rate, privateTerm);
      return { kind: p.kind, rate: p.rate, borrowed, balance, ...plan };
    });
    const student = parts[0];
    const loans = parts.filter(p => p.borrowed > 0);
    const termYears = Math.max(0, ...loans.map(l => l.realPayments.length));
    const realPayments = Array.from({ length: termYears }, (_, k) => loans.reduce((a, l) => a + (l.realPayments[k] || 0), 0));
    const sum = (k) => loans.reduce((a, l) => a + l[k], 0);
    return {
      fund, loans, student, realPayments, termYears, gapFunding: fromSavings ? "savings" : "private", cash, cashPaid,
      balance: sum("balance"), monthlyPay: sum("monthlyPay"), totalAllIn: sum("totalAllIn") + cashPaid,
      pslfForgiven: student.pslfForgiven, repayment: student.repayment,
    };
  }

  // The "My chance of finishing" input: a 0–1 override, or empty/null for the default.
  function resolveChance(override, dflt) {
    const o = Number(override);
    return (override != null && override !== "" && Number.isFinite(o)) ? clamp(o, 0, 1) : dflt;
  }

  // ── Standard: one school for the whole degree ──────────────────────────────────────────────

  function computeROI(opts) {
    const _getSchool  = opts.getSchool  ?? window.ROI_CALC.getSchool;
    const _getProgram = opts.getProgram ?? window.ROI_CALC.getProgram;
    const school  = _getSchool(opts.schoolId);
    const program = _getProgram(opts.programId);
    if (!school || !program) return null;

    const scenarioMult = scenarioMultiplier(opts.scenario);

    const yearly = annualCost(school, { residency: opts.residency, living: opts.living, aid: opts.aid, livingExpenses: opts.livingExpenses ?? 0 });
    const yearsCount = Math.max(1, Math.round(Number(opts.years) || 4));
    const totalSticker = yearly.gross * yearsCount;
    const totalAid = yearly.aid * yearsCount;

    const aotcAnnual = aotcForYear(opts.incomeBracket, yearly);
    const totalAotc = aotcAnnual * Math.min(yearsCount, AOTC_MAX_YEARS);
    const netCost = Math.max(0, yearly.net * yearsCount - totalAotc);

    const loanRate = resolveLoanRate(opts.loanRate);
    const loanTerm = opts.loanTerm ?? "auto";
    const gapFunding = opts.gapFunding === "savings" ? "savings" : "private";
    const principal = netCost;

    const { salStart, salMid, mult } = salaryProfile(school, program, scenarioMult);
    const empRate = employmentRate(program);
    const degreeAgi = (yr) => degreeSalaryAtYear(salStart, salMid, program, opts.salaryGrowth, yr);
    const expectedAnnual = (yr) => afterTax(degreeAgi(yr)) * empRate; // after tax, employment-weighted

    const pslf = !!opts.pslf;
    // Year-by-year borrowing (net of AOTC in the first AOTC_MAX_YEARS years), accruing interest.
    const costsFor = (years) => Array.from({ length: years }, (_, y) => yearly.net - (y < AOTC_MAX_YEARS ? aotcAnnual : 0));
    const loan = financing(costsFor(yearsCount), loanRate, loanTerm, degreeAgi, pslf, yearsCount + D.LOAN_GRACE_YEARS, gapFunding);
    const balance = loan.balance;
    const discount = opts.discountRate ?? 0.03;
    const hsLivingCost = () => yearly.roomBoard;

    // Completion risk: finish (chance = school completion rate, or the user's override), or
    // leave without a degree. Who leaves when: students who don't return for year 2
    // (1 − first-year retention) leave after one year; other non-finishers leave about halfway.
    const finishChanceDefault = defaultFinishChance(school);
    const finishChance = resolveChance(opts.finishChance, finishChanceDefault);
    const retention = Number(school.retention);
    const earlyShare = finishChanceDefault < 1 && Number.isFinite(retention)
      ? clamp((1 - retention) / (1 - finishChanceDefault), 0, 1) : 1;
    const leaver = (years) => {
      const l = financing(costsFor(years), loanRate, loanTerm, someCollegeAgi(years, scenarioMult), pslf, years + D.LOAN_GRACE_YEARS, gapFunding);
      return { years, ...pathFlows({ schoolYears: years, incomeAt: (y) => someCollegeIncome(y, scenarioMult), loan: l, hsLivingCost, earnMult: scenarioMult }) };
    };
    const finishPath = (years, l) => pathFlows({ schoolYears: years, incomeAt: (y, wy) => expectedAnnual(wy), loan: l, hsLivingCost, earnMult: scenarioMult });
    const { finisher, timeToDegree: ttd } = finisherBlend(timeToDegree(school, program, yearsCount), yearsCount,
      finishPath(yearsCount, loan),
      (years) => finishPath(years, financing(costsFor(years), loanRate, loanTerm, degreeAgi, pslf, years + D.LOAN_GRACE_YEARS, gapFunding)));
    const leavers = [
      { p: (1 - finishChance) * earlyShare,       ...leaver(1) },
      { p: (1 - finishChance) * (1 - earlyShare), ...leaver(Math.max(1, Math.round(yearsCount / 2))) },
    ];
    const out = summarize({ ...blendPaths([{ p: finishChance, ...finisher }, ...leavers]), yearsCount, discount });
    const completion = completionSummary(finishChance, finishChanceDefault, opts.finishChance, finisher, leavers, yearsCount, discount, "school");

    const monthlyIncomeYr1 = degreeAgi(0) * empRate / 12; // pre-tax, as debt-to-income ratios use
    const debtBurden = loan.student.monthlyPay / Math.max(1, monthlyIncomeYr1); // student's own loans only

    return {
      school, program,
      yearly, yearsCount,
      totalSticker, totalAid, netCost,
      // principal = amount borrowed; totalInterest includes interest accrued in school + grace.
      principal, monthlyPay: loan.monthlyPay, totalInterest: Math.max(0, loan.totalAllIn - principal), totalAllIn: loan.totalAllIn,
      balanceAtRepayment: balance,
      funding: loan.fund, loans: loan.loans, gapFunding, cashPaid: loan.cashPaid,
      incomeBracket: opts.incomeBracket ?? null,
      loanTerm: loan.termYears,
      loanPaidOffAge: principal > 0 ? 18 + yearsCount + loan.termYears : null,
      salStart, salMid, empRate, salaryMult: mult,
      ...out,
      ...completion,
      debtBurden,
      monthlyIncomeYr1,
      pslf, pslfForgiven: loan.pslfForgiven,
      aotcAnnual, totalAotc,
      repayment: loan.repayment,
      timeToDegree: ttd,
    };
  }

  // ── 2+2: two years at a community college, then two at a transfer university ───────────────

  function compute2plus2(opts) {
    const _getSchool  = opts.getSchool  ?? window.ROI_CALC.getSchool;
    const _getProgram = opts.getProgram ?? window.ROI_CALC.getProgram;
    const cc      = _getSchool(opts.ccId);
    const univ    = _getSchool(opts.univId);
    const program = _getProgram(opts.programId);
    if (!cc || !univ || !program) return null;

    const scenarioMult = scenarioMultiplier(opts.scenario);

    const ccYearly   = annualCost(cc,   { residency: opts.residencyCC   ?? "in", living: opts.livingCC   ?? "with-parents", aid: opts.aidCC   ?? 0, livingExpenses: opts.livingExpensesCC   ?? 0 });
    const univYearly = annualCost(univ, { residency: opts.residencyUniv ?? "in", living: opts.livingUniv ?? "on-campus",    aid: opts.aidUniv ?? 0, livingExpenses: opts.livingExpensesUniv ?? 0 });
    const yearsCount = 4;

    // AOTC for all four years (= AOTC_MAX_YEARS), computed separately for each school's costs.
    // With the scholarship election the credit can exceed a year's net cost (aid already covers
    // everything), so cap it at net to keep phase costs non-negative.
    const ccAotc     = Math.min(ccYearly.net,   aotcForYear(opts.incomeBracket, ccYearly))   * 2;
    const univAotc   = Math.min(univYearly.net, aotcForYear(opts.incomeBracket, univYearly)) * 2;
    const totalAotc  = ccAotc + univAotc;
    const aotcAnnual = totalAotc / 4; // average per year, for display

    const loanRate = resolveLoanRate(opts.loanRate);
    const loanTerm = opts.loanTerm ?? "auto";
    const gapFunding = opts.gapFunding === "savings" ? "savings" : "private";
    const ccNetCost   = ccYearly.net   * 2 - ccAotc;
    const univNetCost = univYearly.net * 2 - univAotc;
    const principal   = ccNetCost + univNetCost;
    const totalAid    = (ccYearly.aid + univYearly.aid) * 2;

    const pslf = !!opts.pslf;
    // Earnings are attributed to the degree-granting university.
    const { salStart, salMid, mult } = salaryProfile(univ, program, scenarioMult);
    const empRate = employmentRate(program);
    const degreeAgi = (yr) => degreeSalaryAtYear(salStart, salMid, program, opts.salaryGrowth, yr);
    const expectedAnnual = (yr) => afterTax(degreeAgi(yr)) * empRate; // after tax, employment-weighted

    // Years past the fourth (finishing late) are at the university, with no AOTC left.
    const yearNet = (y) => y < 2 ? ccYearly.net - ccAotc / 2 : y < 4 ? univYearly.net - univAotc / 2 : univYearly.net;
    const costsFor = (years) => Array.from({ length: years }, (_, y) => yearNet(y));
    const toRepay = yearsCount + D.LOAN_GRACE_YEARS;
    const loan = financing(costsFor(yearsCount), loanRate, loanTerm, degreeAgi, pslf, toRepay, gapFunding);
    const balance = loan.balance;

    // Direct 4-year at transfer school for comparison (same residency/living/aid/AOTC/PSLF as univ phase)
    const directAotc          = Math.min(univYearly.net, aotcForYear(opts.incomeBracket, univYearly)) * 4;
    const directNetCost       = univYearly.net * 4 - directAotc;
    const directPrincipal     = directNetCost;
    const directLoan          = financing(Array(4).fill(univYearly.net - directAotc / 4), loanRate, loanTerm, degreeAgi, pslf, toRepay, gapFunding);
    const directMonthlyPay    = directLoan.monthlyPay;
    const directTotalInterest = Math.max(0, directLoan.totalAllIn - directPrincipal);
    const directTotalAllIn    = directLoan.totalAllIn;
    const savings = directNetCost - principal;

    const discount = opts.discountRate ?? 0.03;
    const hsLivingCost = (y) => y < 2 ? ccYearly.roomBoard : univYearly.roomBoard;
    const phaseOf = (y) => y < 2 ? "cc" : y < 4 ? "univ" : "work";

    // Completion risk. Default chance = national share of CC starters who transfer × share of
    // transfers who earn a bachelor's (CCRC). Ways to leave without a degree:
    //   • never transfer, leave after year 1 at the CC (share set by the CC's 1st-year retention)
    //   • never transfer, leave after year 2 at the CC
    //   • transfer, then leave after one year at the university
    // An override of the overall chance rescales these three groups proportionally.
    const finishChanceDefault = default2plus2FinishChance();
    const finishChance = resolveChance(opts.finishChance, finishChanceDefault);
    const pT = D.CC_TRANSFER_RATE;
    const ccRetention = Number(cc.retention);
    const earlyShare = Number.isFinite(ccRetention) ? clamp((1 - ccRetention) / (1 - pT), 0, 1) : 1;
    const scale = finishChanceDefault < 1 ? (1 - finishChance) / (1 - finishChanceDefault) : 0;
    const leaver = (years) => {
      const l = financing(costsFor(years), loanRate, loanTerm, someCollegeAgi(years, scenarioMult), pslf, years + D.LOAN_GRACE_YEARS, gapFunding);
      return { years, ...pathFlows({ schoolYears: years, incomeAt: (y) => someCollegeIncome(y, scenarioMult), loan: l, hsLivingCost, earnMult: scenarioMult }) };
    };
    // Time to degree: the transfer university's own split, the same as for starting there (the
    // direct path), so both are judged alike. Transfer students may well take longer; no source
    // gives their split by year (NSC reports six-year rates only).
    const finishPath = (years, l) => pathFlows({ schoolYears: years, incomeAt: (y, wy) => expectedAnnual(wy), loan: l, hsLivingCost, earnMult: scenarioMult });
    const { finisher, timeToDegree: ttd } = finisherBlend(timeToDegree(univ, program, yearsCount), yearsCount,
      finishPath(yearsCount, loan),
      (years) => finishPath(years, financing(costsFor(years), loanRate, loanTerm, degreeAgi, pslf, years + D.LOAN_GRACE_YEARS, gapFunding)));
    const leavers = [
      { p: scale * (1 - pT) * earlyShare,       ...leaver(1) },
      { p: scale * (1 - pT) * (1 - earlyShare), ...leaver(2) },
      { p: scale * pT * (1 - D.TRANSFER_BACHELOR_RATE), ...leaver(3) },
    ];
    const out = summarize({ ...blendPaths([{ p: finishChance, ...finisher }, ...leavers]), yearsCount, phaseOf, discount });
    const completion = completionSummary(finishChance, finishChanceDefault, opts.finishChance, finisher, leavers, yearsCount, discount, "transfer");

    const totalNetCost = principal;
    const totalSticker = ccYearly.gross * 2 + univYearly.gross * 2;
    const netCost      = totalNetCost;

    // Synthetic blended yearly so all chart components (CostStack, Sankey) work unchanged:
    // yearly.X * yearsCount == actual 4-year total for each cost category
    const yearly = {
      tuition:   (ccYearly.tuition   * 2 + univYearly.tuition   * 2) / 4,
      roomBoard: (ccYearly.roomBoard * 2 + univYearly.roomBoard * 2) / 4,
      books:     (ccYearly.books     * 2 + univYearly.books     * 2) / 4,
      gross:     totalSticker / 4,
      aid:       totalAid / 4,
      net:       (ccYearly.net * 2 + univYearly.net * 2) / 4, // before AOTC, matching computeROI
    };

    // Synthetic school with combined short name so ResultsView labels read correctly
    const school = { ...univ, short: `${cc.short}→${univ.short}`, _is2plus2: true };

    const monthlyIncomeYr1 = degreeAgi(0) * empRate / 12; // pre-tax, as debt-to-income ratios use
    const debtBurden = loan.student.monthlyPay / Math.max(1, monthlyIncomeYr1); // student's own loans only

    return {
      // 2+2-specific
      cc, univ, ccYearly, univYearly, ccNetCost, univNetCost, totalNetCost,
      ccAotc, univAotc, directAotc,
      directNetCost, directPrincipal, directMonthlyPay, directTotalInterest, directTotalAllIn, savings,
      // computeROI-compatible shape (consumed by ResultsView + all charts)
      school, program, yearly, yearsCount,
      totalSticker, totalAid, netCost,
      principal, monthlyPay: loan.monthlyPay, totalInterest: Math.max(0, loan.totalAllIn - principal), totalAllIn: loan.totalAllIn,
      balanceAtRepayment: balance,
      funding: loan.fund, loans: loan.loans, gapFunding, cashPaid: loan.cashPaid,
      incomeBracket: opts.incomeBracket ?? null,
      loanTerm: loan.termYears,
      loanPaidOffAge: principal > 0 ? 18 + yearsCount + loan.termYears : null,
      salStart, salMid, empRate, salaryMult: mult,
      ...out,
      ...completion,
      debtBurden, monthlyIncomeYr1,
      repayment: loan.repayment,
      pslf, pslfForgiven: loan.pslfForgiven,
      aotcAnnual, totalAotc,
      timeToDegree: ttd,
    };
  }

  async function fetchUnknownEntity(query, kind) {
    const prompt = kind === "school"
      ? `Return ONLY valid JSON for the US college named "${query}". Use this exact shape:
{"id":"slug","name":"Full Name","short":"ShortName","type":"Public 4-yr|Private 4-yr|Public 2-yr|Liberal Arts|Trade","city":"City, ST","tuition_in":number,"tuition_out":number,"room_board":number,"books":number,"avg_aid":number,"accept":number_0_to_1,"retention":number_0_to_1,"grad_rate":number_0_to_1,"employ_6mo":number_0_to_1,"_estimated":true}
Use realistic 2024 figures. If unsure of in-state vs out-of-state, set them equal. No prose, no markdown, just JSON.`
      : `Return ONLY valid JSON for the academic program "${query}". Use this exact shape:
{"id":"slug","name":"Display Name","group":"STEM|Health|Business|Education|Arts & Humanities|Social Sci.|Trade","salary_start":number_USD,"salary_mid":number_USD,"growth":number_decimal,"employ_field":number_0_to_1,"_estimated":true}
salary_start = median earnings 1 yr post-grad, salary_mid = ~10 yr post-grad. growth = annual real wage growth (e.g. 0.025). No prose, just JSON.`;

    if (!window.claude?.complete) {
      console.warn("AI fallback unavailable: window.claude not found");
      return null;
    }
    try {
      const text = await window.claude.complete(prompt);
      const cleaned = text.trim().replace(/^```(?:json)?\s*\n?|\n?```\s*$/g, "").trim();
      const obj = JSON.parse(cleaned);
      if (!obj.id) obj.id = "ai_" + query.toLowerCase().replace(/[^a-z0-9]/g, "_").slice(0, 30);
      obj._estimated = true;
      return obj;
    } catch (e) {
      console.warn("AI fallback failed:", e);
      return null;
    }
  }

  const fmt$ = (n, opts = {}) => {
    if (n == null || !Number.isFinite(n)) return "—";
    const abs = Math.abs(n);
    if (opts.compact !== false && abs >= 1e6) return (n < 0 ? "−" : "") + "$" + (abs / 1e6).toFixed(abs < 1e7 ? 2 : 1) + "M";
    if (opts.compact !== false && abs >= 1e4) return (n < 0 ? "−" : "") + "$" + Math.round(abs / 1e3) + "K";
    return (n < 0 ? "−" : "") + "$" + Math.round(abs).toLocaleString();
  };
  const fmt$Full = (n) => (n < 0 ? "−" : "") + "$" + Math.round(Math.abs(n)).toLocaleString();
  const fmtPct = (n, digits = 0) => Number.isFinite(Number(n)) ? (Number(n) * 100).toFixed(digits) + "%" : "—";

  window.ROI_CALC = {
    monthlyPayment, totalLoanInterest, tieredStandardTerm, rapMonthly, simulateRap,
    getSchool, getProgram, getMultiplier,
    annualCost, projectedSalary, salaryAtYear, degreeSalaryAtYear,
    defaultFinishChance, default2plus2FinishChance, timeToDegree, someCollegeIncome, someCollegePay, hsAnnual, hsPay, hsCurve,
    afterTax, incomeTax, balanceAtRepayment, fundingPlan,
    computeROI, compute2plus2, fetchUnknownEntity,
    fmt$, fmt$Full, fmtPct,
  };
})();
