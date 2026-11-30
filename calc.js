// calc.js — Financial math for the ROI calculator.
// All money values in constant-dollar (real) terms; salary growth params are real rates.
// Rates as decimal (0.07 = 7%).

(function () {
  const D = window.ROI_DATA;

  const HORIZON_YEARS = 50;
  const PSLF_TERM    = 10;    // years of qualifying payments before forgiveness
  const IBR_FPL_150  = 23475; // 150% of 2025 federal poverty line, single filer
  const RAP_MIN_MONTHLY = 10; // RAP minimum payment, $/month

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

  // Loan repayment for a lump-sum principal taken at graduation: the standard plan, or PSLF
  // (IBR payments for PSLF_TERM years, then tax-free forgiveness), plus informational
  // IBR / RAP projections. salStart (year-1 salary) is the AGI proxy.
  function loanPlan(principal, loanRate, loanTerm, salStart, pslf) {
    const stdMonthlyPay    = monthlyPayment(principal, loanRate, loanTerm);
    const stdTotalInterest = totalLoanInterest(principal, loanRate, loanTerm);

    // Repayment plan projections (informational — shown alongside result, not used in series).
    //
    // IBR (new): 10% of income above 150% FPL, but never more than the 10-year standard payment
    // (computed on the balance when entering IBR). A borrower who hits the cap is effectively on
    // the 10-year standard schedule: the loan is paid off in 10 years and nothing is forgiven.
    const std10MonthlyPay = monthlyPayment(principal, loanRate, 10);
    const ibrUncapped     = principal > 0 ? Math.max(0, (salStart - IBR_FPL_150) * 0.10 / 12) : 0;
    const ibrCapped       = principal > 0 && ibrUncapped >= std10MonthlyPay;
    const ibrNewMonthly   = ibrCapped ? std10MonthlyPay : ibrUncapped;
    //
    // RAP: a flat % of the whole AGI by bracket — $10,001–$20,000 → 1%, $20,001–$30,000 → 2%, …,
    // $90,001–$100,000 → 9%, over $100,000 → 10% — with a $10/month minimum payment.
    // NOTE: RAP also specifies a $50/month reduction per dependent, which is omitted here because
    // household size is unknown. RAP payments are overstated for borrowers with dependents.
    const rapRatePct = clamp(Math.ceil(salStart / 10000) - 1, 0, 10);
    const rapMonthly = principal > 0 ? Math.max(RAP_MIN_MONTHLY, (salStart * rapRatePct / 100) / 12) : 0;
    const repayment = {
      standard: { monthly: stdMonthlyPay, termYears: loanTerm, forgives: false },
      ibr:      { monthly: ibrNewMonthly, termYears: ibrCapped ? 10 : 20, forgives: !ibrCapped, capped: ibrCapped },
      rap:      { monthly: rapMonthly,    termYears: 30,       forgives: true, ratePct: rapRatePct },
    };

    // fixedNominal: the standard plan's payment is fixed in nominal dollars, so it shrinks in real
    // terms over the loan; IBR/PSLF payments are a share of income, which grows with inflation,
    // so they stay roughly constant in real terms.
    if (!pslf) {
      return {
        monthlyPay: stdMonthlyPay, termYears: loanTerm, fixedNominal: true,
        totalInterest: stdTotalInterest, totalAllIn: principal + stdTotalInterest,
        pslfForgiven: 0, repayment,
      };
    }

    // PSLF: IBR (new) payments, capped at the 10-year standard payment (see above); 0 when
    // nothing is borrowed. At the cap the loan is fully repaid in PSLF_TERM years, so
    // pslfForgiven comes out 0 and total paid equals principal + standard 10-yr interest.
    const pslfMonthlyPay = ibrNewMonthly;
    // Remaining balance after PSLF_TERM years of IBR payments (standard amortization formula).
    let pslfForgiven = 0;
    if (principal > 0) {
      const r = loanRate / 12;
      const n = PSLF_TERM * 12;
      const grown = principal * Math.pow(1 + r, n);
      const paid  = r > 0
        ? pslfMonthlyPay * ((Math.pow(1 + r, n) - 1) / r)
        : pslfMonthlyPay * n;
      pslfForgiven = Math.max(0, grown - paid);
    }
    const pslfTotalPaid = pslfMonthlyPay * 12 * PSLF_TERM;
    return {
      monthlyPay: pslfMonthlyPay, termYears: PSLF_TERM, fixedNominal: false,
      totalInterest: Math.max(0, pslfTotalPaid - principal), totalAllIn: pslfTotalPaid,
      pslfForgiven, repayment,
    };
  }

  // Cash flows for one outcome (finish, or leave without a degree). "Borrow everything" model:
  // the net cost of the years attended is financed as one lump loan taken when the student
  // leaves school, so school years carry no income and no out-of-pocket cost — the cost enters
  // only as loan payments afterwards. (In practice, students borrow incrementally and
  // subsidized loans defer interest while in school.)
  //
  // Everything is in constant (real) dollars:
  //   • Fixed nominal loan payments (standard plan) are deflated by INFLATION, measured from
  //     leaving school to the middle of each payment year. Income-based (PSLF/IBR) payments track
  //     income and are left as-is.
  //   • Living costs: during the school years the HS-only worker pays the same room and board /
  //     living costs as the student (hsLivingCost(y)), out of wages — the student's are financed
  //     by the loan. After school, neither path deducts living costs (both are gross income), so
  //     living costs only count where they actually differ.
  //   • `forgone` = the HS wages (net of those living costs) given up in each school year; it is
  //     part of the degree's full cost for the verdict.
  // incomeAt(y, workYear): earnings in calendar year y (age 18 + y); workYear = years since leaving.
  function pathFlows({ schoolYears, incomeAt, loan, hsLivingCost, earnMult = 1 }) {
    const realPayment = (workYear) => loan.fixedNominal
      ? (loan.monthlyPay * 12) / Math.pow(1 + D.INFLATION, workYear + 0.5)
      : loan.monthlyPay * 12;
    let totalRepaidReal = 0;
    for (let k = 0; k < loan.termYears; k++) totalRepaidReal += realPayment(k);

    const flows = [];
    for (let y = 0; y < HORIZON_YEARS; y++) {
      const hsIncome  = hsAnnual(y, earnMult);
      const inSchool  = y < schoolYears;
      const hsExpense = inSchool ? (hsLivingCost(y) || 0) : 0;
      let degreeIncome = 0, degreeExpense = 0;
      if (!inSchool) {
        const workYear = y - schoolYears;
        degreeIncome = incomeAt(y, workYear);
        if (workYear < loan.termYears) degreeExpense = realPayment(workYear);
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
    // Calibrated on every school × offered program in the dataset (in-state, out-of-state, and
    // $48–75k aid; 3% discount; capped career growth; default completion risk; anchored salary
    // curves; in-school loan interest): 4-year median ≈ 2.7× (46% strong). By median: music and
    // fine arts ~0 (negative/marginal); psychology, social work, English, sociology and biology
    // marginal; history, education, liberal arts, poli-sci moderate; STEM, business, nursing and
    // the trades strong.
    const npvMultiple = pvCost > 0 ? npv / pvCost : (npv > 0 ? Infinity : -Infinity);
    let verdict;
    if (npv <= 0) verdict = "negative";
    else if (npvMultiple >= 3) verdict = "strong";
    else if (npvMultiple >= 1) verdict = "moderate";
    else verdict = "marginal";

    return {
      series, costRecoveryYear, beatHsYear,
      lifetimeDegree, lifetimeHs, lifetimeInvest: last.investAlt, netRoi,
      lifetimeEarningsGross: series.reduce((a, s) => a + s.degreeIncome, 0),
      npv, pvCost, npvMultiple, discountRate: discount, verdict, totalRepaidReal,
    };
  }

  // HS-only earnings by calendar year, with the same kind of employment discount as the degree
  // path (see employmentRate).
  // `mult` is the scenario multiplier: an optimistic/pessimistic outlook describes the person,
  // so it scales earnings on every path, not just the degree (see scenarioMultiplier).
  function hsAnnual(y, mult = 1) {
    const c = hsCurve();
    return salaryAtYear(c.start, c.mid, D.HS_GRAD_GROWTH, y) * D.EMPLOY_RATE.hs * mult;
  }

  // ── Completion risk ────────────────────────────────────────────────────────────────────────
  // Not every student finishes. Results are the probability-weighted average of finishing and
  // of leaving without a degree. A student who leaves repays what they borrowed for the years
  // attended and earns "some college, no degree" pay: the HS earnings path (by age) scaled by
  // BLS's some-college/HS earnings ratio, with the some-college employment rate.
  function someCollegeIncome(y, mult = 1) {
    const c = hsCurve();
    return salaryAtYear(c.start, c.mid, D.HS_GRAD_GROWTH, y)
      * D.SOME_COLLEGE_EARNINGS_RATIO * D.EMPLOY_RATE.someCollege * mult;
  }

  // Default chance of finishing at one school: its College Scorecard completion rate (within
  // 150% of normal time — 6 years for a bachelor's).
  function defaultFinishChance(school) {
    const g = Number(school?.grad_rate);
    return Number.isFinite(g) && g > 0 ? clamp(g, 0, 1) : D.FALLBACK_GRAD_RATE;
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

  // How a dependent student's net cost (after grants and aid) would actually be paid each year
  // under federal loan limits: the student's own Direct Loans first (annual and lifetime caps),
  // then Parent PLUS (annual and lifetime caps), and anything left is a gap that federal loans
  // don't cover (private loans — nearly always needing a co-signer — or savings and work).
  // Informational: the ROI math still assumes everything is borrowed at the student loan rate.
  function fundingPlan(netByYear) {
    const F = D.FEDERAL_AID;
    let directUsed = 0, plusUsed = 0;
    const years = netByYear.map((n, y) => {
      const need = Math.max(0, n);
      const lvl = Math.min(y, F.directAnnual.length - 1);
      const student = Math.min(need, F.directAnnual[lvl], Math.max(0, F.directAggregate - directUsed));
      directUsed += student;
      const plus = Math.min(need - student, F.plusAnnual, Math.max(0, F.plusLifetime - plusUsed));
      plusUsed += plus;
      return { year: y + 1, need, student, plus, gap: Math.max(0, need - student - plus) };
    });
    const sum = (k) => years.reduce((a, r) => a + r[k], 0);
    return { years, totalNeed: sum("need"), totalStudent: sum("student"), totalPlus: sum("plus"), totalGap: sum("gap") };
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

    const loanRate = Number(opts.loanRate) || D.FED_LOAN_RATE;
    const loanTerm = Number(opts.loanTerm) || 10;
    const principal = netCost;

    const { salStart, salMid, mult } = salaryProfile(school, program, scenarioMult);
    const empRate = employmentRate(program);
    const expectedAnnual = (yr) => degreeSalaryAtYear(salStart, salMid, program, opts.salaryGrowth, yr) * empRate;

    const pslf = !!opts.pslf;
    // Year-by-year borrowing (net of AOTC in the first AOTC_MAX_YEARS years), accruing interest.
    const costsFor = (years) => Array.from({ length: years }, (_, y) => yearly.net - (y < AOTC_MAX_YEARS ? aotcAnnual : 0));
    const balance = balanceAtRepayment(costsFor(yearsCount), loanRate);
    const loan = loanPlan(balance, loanRate, loanTerm, salStart, pslf);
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
      const l = loanPlan(balanceAtRepayment(costsFor(years), loanRate), loanRate, loanTerm, someCollegeIncome(years, scenarioMult), pslf);
      return { years, ...pathFlows({ schoolYears: years, incomeAt: (y) => someCollegeIncome(y, scenarioMult), loan: l, hsLivingCost, earnMult: scenarioMult }) };
    };
    const finisher = { years: yearsCount, ...pathFlows({ schoolYears: yearsCount, incomeAt: (y, wy) => expectedAnnual(wy), loan, hsLivingCost, earnMult: scenarioMult }) };
    const leavers = [
      { p: (1 - finishChance) * earlyShare,       ...leaver(1) },
      { p: (1 - finishChance) * (1 - earlyShare), ...leaver(Math.max(1, Math.round(yearsCount / 2))) },
    ];
    const out = summarize({ ...blendPaths([{ p: finishChance, ...finisher }, ...leavers]), yearsCount, discount });
    const completion = completionSummary(finishChance, finishChanceDefault, opts.finishChance, finisher, leavers, yearsCount, discount, "school");

    const monthlyIncomeYr1 = expectedAnnual(0) / 12;
    const debtBurden = loan.monthlyPay / Math.max(1, monthlyIncomeYr1);

    return {
      school, program,
      yearly, yearsCount,
      totalSticker, totalAid, netCost,
      // principal = amount borrowed; totalInterest includes interest accrued in school + grace.
      principal, monthlyPay: loan.monthlyPay, totalInterest: Math.max(0, loan.totalAllIn - principal), totalAllIn: loan.totalAllIn,
      balanceAtRepayment: balance,
      funding: fundingPlan(Array(yearsCount).fill(yearly.net)),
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

    const loanRate = Number(opts.loanRate) || D.FED_LOAN_RATE;
    const loanTerm = Number(opts.loanTerm) || 10;
    const ccNetCost   = ccYearly.net   * 2 - ccAotc;
    const univNetCost = univYearly.net * 2 - univAotc;
    const principal   = ccNetCost + univNetCost;
    const totalAid    = (ccYearly.aid + univYearly.aid) * 2;

    const pslf = !!opts.pslf;
    // Earnings are attributed to the degree-granting university.
    const { salStart, salMid, mult } = salaryProfile(univ, program, scenarioMult);
    const empRate = employmentRate(program);
    const expectedAnnual = (yr) => degreeSalaryAtYear(salStart, salMid, program, opts.salaryGrowth, yr) * empRate;

    const yearNet = (y) => y < 2 ? ccYearly.net - ccAotc / 2 : univYearly.net - univAotc / 2;
    const costsFor = (years) => Array.from({ length: years }, (_, y) => yearNet(y));
    const balance = balanceAtRepayment(costsFor(yearsCount), loanRate);
    const loan = loanPlan(balance, loanRate, loanTerm, salStart, pslf);

    // Direct 4-year at transfer school for comparison (same residency/living/aid/AOTC/PSLF as univ phase)
    const directAotc          = Math.min(univYearly.net, aotcForYear(opts.incomeBracket, univYearly)) * 4;
    const directNetCost       = univYearly.net * 4 - directAotc;
    const directPrincipal     = directNetCost;
    const directLoan          = loanPlan(balanceAtRepayment(Array(4).fill(univYearly.net - directAotc / 4), loanRate), loanRate, loanTerm, salStart, pslf);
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
      const l = loanPlan(balanceAtRepayment(costsFor(years), loanRate), loanRate, loanTerm, someCollegeIncome(years, scenarioMult), pslf);
      return { years, ...pathFlows({ schoolYears: years, incomeAt: (y) => someCollegeIncome(y, scenarioMult), loan: l, hsLivingCost, earnMult: scenarioMult }) };
    };
    const finisher = { years: yearsCount, ...pathFlows({ schoolYears: yearsCount, incomeAt: (y, wy) => expectedAnnual(wy), loan, hsLivingCost, earnMult: scenarioMult }) };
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

    const monthlyIncomeYr1 = expectedAnnual(0) / 12;
    const debtBurden = loan.monthlyPay / Math.max(1, monthlyIncomeYr1);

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
      funding: fundingPlan([ccYearly.net, ccYearly.net, univYearly.net, univYearly.net]),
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
    monthlyPayment, totalLoanInterest,
    getSchool, getProgram, getMultiplier,
    annualCost, projectedSalary, salaryAtYear, degreeSalaryAtYear,
    defaultFinishChance, default2plus2FinishChance, someCollegeIncome, hsAnnual, hsCurve, balanceAtRepayment, fundingPlan,
    computeROI, compute2plus2, fetchUnknownEntity,
    fmt$, fmt$Full, fmtPct,
  };
})();
