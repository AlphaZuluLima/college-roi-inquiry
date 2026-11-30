// calc.js — Financial math for the ROI calculator.
// All money values in constant-dollar (real) terms; salary growth params are real rates.
// Rates as decimal (0.07 = 7%).

(function () {
  const D = window.ROI_DATA;

  const HORIZON_YEARS = 50;
  const PSLF_TERM    = 10;    // years of qualifying payments before forgiveness
  const IBR_FPL_150  = 23475; // 150% of 2025 federal poverty line, single filer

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

  function salaryAtYear(start, mid, growth, year) {
    const s = Math.max(1, start);
    const m = Math.max(1, mid);
    if (year <= 0) return s;
    if (year <= 10) {
      const t = year / 10;
      return Math.exp(Math.log(s) * (1 - t) + Math.log(m) * t);
    }
    return m * Math.pow(1 + growth, year - 10);
  }

  function computeROI(opts) {
    const _getSchool  = opts.getSchool  ?? window.ROI_CALC.getSchool;
    const _getProgram = opts.getProgram ?? window.ROI_CALC.getProgram;
    const school  = _getSchool(opts.schoolId);
    const program = _getProgram(opts.programId);
    if (!school || !program) return null;

    const scenarioMult = opts.scenario === "optimistic" ? 1.12
                       : opts.scenario === "pessimistic" ? 0.85
                       : 1.0;

    const yearly = annualCost(school, { residency: opts.residency, living: opts.living, aid: opts.aid, livingExpenses: opts.livingExpenses ?? 0 });
    const yearsCount = Math.max(1, Math.round(Number(opts.years) || 4));
    const totalSticker = yearly.gross * yearsCount;
    const totalAid = yearly.aid * yearsCount;

    // AOTC: up to $2,500/yr tax credit for first 5 years of post-secondary study (OBBBA).
    // Bracket 0 (<$30k): $1,500 (40% refundable cap raised by OBBBA; reliable even at near-zero tax liability).
    // Brackets 1–3 ($30k–$110k): $2,500 (full credit; OBBBA phaseout $80k–$100k single,
    //   $160k–$200k MFJ; most families in this range file MFJ and qualify fully).
    // Bracket 4 ($110k+): $0 (above single phaseout ceiling of $100k; MFJ varies but unknown filing status).
    // Manual (null): $0 (user controls aid directly).
    const AOTC_BY_BRACKET = [1500, 2500, 2500, 2500, 0];
    const aotcAnnual = (opts.incomeBracket != null && opts.incomeBracket >= 0)
      ? (AOTC_BY_BRACKET[opts.incomeBracket] ?? 0)
      : 0;
    const aotcYears = Math.min(yearsCount, 5);
    const totalAotc = aotcAnnual * aotcYears;

    const netCost = Math.max(0, yearly.net * yearsCount - totalAotc);

    // "Borrow everything" model: the full net cost (after AOTC) is financed as a single lump loan
    // taken at graduation, so the student has no out-of-pocket cost during school — the degree's
    // cost enters the cash-flow series only as loan payments after graduation.
    // In practice, students borrow incrementally and subsidized loans defer interest while in school.
    const loanRate = Number(opts.loanRate) || 0.0639; // fall back to 2025–26 federal undergraduate rate
    const loanTerm = Number(opts.loanTerm) || 10;
    const principal = netCost;
    const stdMonthlyPay = monthlyPayment(principal, loanRate, loanTerm);
    const stdTotalInterest = totalLoanInterest(principal, loanRate, loanTerm);

    const sal = projectedSalary(school, program, { scenarioMult });
    const scorecard = (window.ROI_EARNINGS || {})[school.id]?.[program.id];
    const salStart = scorecard?.sal2yr ? scorecard.sal2yr * scenarioMult : sal.start;
    // When Scorecard sal2yr overrides salStart, project salMid from that same starting point
    // (sal2yr is ~2 yr post-completion; mid-career is ~10 yr post-completion = 8 more years).
    // This prevents double-counting the school premium that is already embedded in sal2yr.
    const salMid = scorecard?.sal2yr
      ? scorecard.sal2yr * scenarioMult * Math.pow(1 + program.growth, 8)
      : sal.mid;
    // 0.7 exponent compresses field-employment distribution toward 1 (calibrated to reduce
    // over-penalizing fields with moderate placement rates). scenarioMult is NOT applied here —
    // it affects salary level, not the structural employment probability of the field/school.
    const rawEmpRate = school.employ_6mo * Math.pow(program.employ_field, 0.7);
    const empRate = Number.isFinite(rawEmpRate) ? clamp(rawEmpRate, 0, 0.99) : 0;
    const expectedAnnual = (yr) => salaryAtYear(salStart, salMid, opts.salaryGrowth ?? program.growth, yr) * empRate;

    // Repayment plan projections (informational — shown alongside result, not used in series).
    // Uses year-1 salary as AGI proxy. RAP rate = min(10%, floor(AGI/$10k)+1%).
    // NOTE: RAP also specifies a $50/month reduction per dependent (min $10/month), which is
    // omitted here because household size is unknown. RAP payments are overstated for borrowers
    // with dependents.
    const ibrNewMonthly  = principal > 0 ? Math.max(0, (salStart - IBR_FPL_150) * 0.10 / 12) : 0;
    const rapRatePct     = Math.min(10, Math.floor(salStart / 10000) + 1);
    const rapMonthly     = principal > 0 ? (salStart * rapRatePct / 100) / 12 : 0;
    const repayment = {
      standard: { monthly: stdMonthlyPay, termYears: loanTerm,  forgives: false },
      ibr:      { monthly: ibrNewMonthly, termYears: 20,        forgives: true  },
      rap:      { monthly: rapMonthly,    termYears: 30,        forgives: true  },
    };

    // PSLF: IBR (new) payments for 10 years, then tax-free forgiveness.
    // IBR payment = max(0, (AGI − 150% FPL) × 10% / 12); AGI proxied by year-1 salary.
    const pslf = !!opts.pslf;
    const pslfMonthlyPay = pslf
      ? Math.max(0, (salStart - IBR_FPL_150) * 0.10 / 12)
      : null;
    // Remaining balance after PSLF_TERM years of IBR payments (standard amortization formula).
    const pslfForgiven = (() => {
      if (!pslf || principal <= 0) return 0;
      const r = loanRate / 12;
      const n = PSLF_TERM * 12;
      const grown = principal * Math.pow(1 + r, n);
      const paid  = r > 0
        ? pslfMonthlyPay * ((Math.pow(1 + r, n) - 1) / r)
        : pslfMonthlyPay * n;
      return Math.max(0, grown - paid);
    })();
    const pslfTotalPaid = pslf ? pslfMonthlyPay * 12 * PSLF_TERM : null;

    const activeLoanTerm   = pslf ? PSLF_TERM : loanTerm;
    const monthlyPay       = pslf ? pslfMonthlyPay : stdMonthlyPay;
    const totalInterest    = pslf ? Math.max(0, pslfTotalPaid - principal) : stdTotalInterest;
    const totalAllIn       = pslf ? pslfTotalPaid : principal + stdTotalInterest;

    const hsAnnual = (yr) => salaryAtYear(D.HS_GRAD_SALARY_START, D.HS_GRAD_SALARY_MID, D.HS_GRAD_GROWTH, yr);

    const horizon = HORIZON_YEARS;
    const series = [];
    let cumDegreeNet = 0;
    let cumHsNet = 0;
    let cumInvestAlt = 0;
    let cumDegreeIncome = 0;
    let costRecoveryYear = null; // when cumulative earnings cover everything repaid on the loan
    let beatHsYear = null;      // when cumDegreeNet >= cumHsNet (degree outearns HS path)
    let workYear = 0;

    for (let y = 0; y < horizon; y++) {
      let degreeIncome = 0;
      let degreeExpense = 0;
      let hsIncome = hsAnnual(y);

      // School years: no income and no out-of-pocket cost (everything is borrowed).
      if (y >= yearsCount) {
        degreeIncome = expectedAnnual(workYear);
        if (workYear < activeLoanTerm) {
          degreeExpense = monthlyPay * 12;
        }
        workYear++;
      }

      cumDegreeNet += (degreeIncome - degreeExpense);
      cumDegreeIncome += degreeIncome;
      cumHsNet += hsIncome;

      // "Invest the cost" alternative: invest each loan payment at the time it would be paid.
      cumInvestAlt = cumInvestAlt * (1 + D.SP500_REAL_RETURN) + degreeExpense;

      if (costRecoveryYear === null && y >= yearsCount && cumDegreeIncome >= totalAllIn) costRecoveryYear = y;
      if (beatHsYear === null && cumDegreeNet >= cumHsNet && y >= yearsCount) beatHsYear = y;

      series.push({
        year: y,
        age: 18 + y,
        degreeNet: cumDegreeNet,
        hsNet: cumHsNet,
        investAlt: cumInvestAlt + cumHsNet,
        degreeIncome,
        degreeExpense,
        hsIncome,
      });
    }

    const lifetimeDegree = series[series.length - 1].degreeNet;
    const lifetimeHs = series[series.length - 1].hsNet;
    const lifetimeInvest = series[series.length - 1].investAlt;
    const netRoi = lifetimeDegree - lifetimeHs;
    const lifetimeEarningsGross = series.reduce((a, s) => a + s.degreeIncome, 0);

    const discount = opts.discountRate ?? 0.03;
    let npv = 0;
    for (const s of series) {
      npv += (s.degreeIncome - s.degreeExpense - s.hsIncome) / Math.pow(1 + discount, s.year);
    }

    const monthlyIncomeYr1 = expectedAnnual(0) / 12;
    const debtBurden = monthlyPay / Math.max(1, monthlyIncomeYr1);

    let verdict;
    if (netRoi > 800000 && (beatHsYear ?? 99) - yearsCount <= 10) verdict = "strong";
    else if (netRoi > 250000) verdict = "moderate";
    else if (netRoi > 0) verdict = "marginal";
    else verdict = "negative";

    return {
      school, program,
      yearly, yearsCount,
      totalSticker, totalAid, netCost,
      principal, monthlyPay, totalInterest, totalAllIn,
      loanTerm: activeLoanTerm,
      loanPaidOffAge: principal > 0 ? 18 + yearsCount + activeLoanTerm : null,
      salStart, salMid, empRate, salaryMult: sal.mult,
      series,
      costRecoveryYear, beatHsYear,
      lifetimeDegree, lifetimeHs, lifetimeInvest, netRoi, lifetimeEarningsGross,
      npv, debtBurden, verdict,
      monthlyIncomeYr1,
      pslf, pslfForgiven,
      aotcAnnual, totalAotc,
      repayment,
    };
  }

  function compute2plus2(opts) {
    const _getSchool  = opts.getSchool  ?? window.ROI_CALC.getSchool;
    const _getProgram = opts.getProgram ?? window.ROI_CALC.getProgram;
    const cc      = _getSchool(opts.ccId);
    const univ    = _getSchool(opts.univId);
    const program = _getProgram(opts.programId);
    if (!cc || !univ || !program) return null;

    const scenarioMult = opts.scenario === "optimistic" ? 1.12
                       : opts.scenario === "pessimistic" ? 0.85
                       : 1.0;

    const ccYearly   = annualCost(cc,   { residency: opts.residencyCC   ?? "in", living: opts.livingCC   ?? "with-parents", aid: opts.aidCC   ?? 0, livingExpenses: opts.livingExpensesCC   ?? 0 });
    const univYearly = annualCost(univ, { residency: opts.residencyUniv ?? "in", living: opts.livingUniv ?? "on-campus",    aid: opts.aidUniv ?? 0, livingExpenses: opts.livingExpensesUniv ?? 0 });

    const loanRate = Number(opts.loanRate) || 0.0639; // fall back to 2025–26 federal undergraduate rate
    const loanTerm = Number(opts.loanTerm) || 10;
    const ccNetCost   = Math.max(0, ccYearly.net)   * 2;
    const univNetCost = Math.max(0, univYearly.net) * 2;
    const principal   = ccNetCost + univNetCost;
    const monthlyPay  = monthlyPayment(principal, loanRate, loanTerm);
    const totalInterest = totalLoanInterest(principal, loanRate, loanTerm);
    const totalAid    = (ccYearly.aid + univYearly.aid) * 2;
    const totalAllIn  = principal + totalInterest;

    // Direct 4-year at transfer school for comparison (same residency/living/aid as univ phase)
    const directYearly      = univYearly;
    const directNetCost     = Math.max(0, directYearly.net) * 4;
    const directPrincipal   = directNetCost;
    const directMonthlyPay  = monthlyPayment(directPrincipal, loanRate, loanTerm);
    const directTotalInterest = totalLoanInterest(directPrincipal, loanRate, loanTerm);
    const savings = directNetCost - (ccNetCost + univNetCost);

    const sal      = projectedSalary(univ, program, { scenarioMult });
    const scorecard2p2 = (window.ROI_EARNINGS || {})[univ.id]?.[program.id];
    const salStart = scorecard2p2?.sal2yr ? scorecard2p2.sal2yr * scenarioMult : sal.start;
    const salMid   = sal.mid;
    const rawEmpRate2 = univ.employ_6mo * Math.pow(program.employ_field, 0.7) * scenarioMult;
    const empRate  = Number.isFinite(rawEmpRate2) ? clamp(rawEmpRate2, 0, 0.99) : 0;
    const expectedAnnual = (yr) => salaryAtYear(salStart, salMid, opts.salaryGrowth ?? program.growth, yr) * empRate;

    const ibrNew2p2   = principal > 0 ? Math.max(0, (salStart - IBR_FPL_150) * 0.10 / 12) : 0;
    const rapRate2p2  = Math.min(10, Math.floor(salStart / 10000) + 1);
    const repayment   = {
      standard: { monthly: monthlyPay,    termYears: loanTerm, forgives: false },
      ibr:      { monthly: ibrNew2p2,     termYears: 20,       forgives: true  },
      rap:      { monthly: (salStart * rapRate2p2 / 100) / 12, termYears: 30, forgives: true },
    };

    const hsAnnual = (yr) => salaryAtYear(D.HS_GRAD_SALARY_START, D.HS_GRAD_SALARY_MID, D.HS_GRAD_GROWTH, yr);

    // "Borrow everything" model (same as computeROI): both phases are financed by one loan
    // repaid after graduation, so school years carry no out-of-pocket cost.
    const series = [];
    let cumDegreeNet = 0, cumHsNet = 0, cumInvestAlt = 0, cumDegreeIncome = 0;
    let costRecoveryYear = null, beatHsYear = null, workYear = 0;

    for (let y = 0; y < HORIZON_YEARS; y++) {
      let degreeIncome = 0, degreeExpense = 0;
      const hsIncome = hsAnnual(y);

      if (y >= 4) {
        degreeIncome = expectedAnnual(workYear);
        if (workYear < loanTerm) degreeExpense = monthlyPay * 12;
        workYear++;
      }

      cumDegreeNet    += (degreeIncome - degreeExpense);
      cumDegreeIncome += degreeIncome;
      cumHsNet        += hsIncome;
      // "Invest the cost" alternative: invest each loan payment at the time it would be paid.
      cumInvestAlt = cumInvestAlt * (1 + D.SP500_REAL_RETURN) + degreeExpense;
      if (costRecoveryYear === null && y >= 4 && cumDegreeIncome >= totalAllIn) costRecoveryYear = y;
      if (beatHsYear    === null && y >= 4 && cumDegreeNet >= cumHsNet) beatHsYear = y;

      series.push({
        year: y, age: 18 + y,
        degreeNet: cumDegreeNet, hsNet: cumHsNet,
        investAlt: cumInvestAlt + cumHsNet,
        degreeIncome, degreeExpense, hsIncome,
        phase: y < 2 ? "cc" : y < 4 ? "univ" : "work",
      });
    }

    const last                  = series[series.length - 1];
    const lifetimeDegree        = last.degreeNet;
    const lifetimeHs            = last.hsNet;
    const lifetimeInvest        = last.investAlt;
    const lifetimeEarningsGross = series.reduce((a, s) => a + s.degreeIncome, 0);
    const netRoi                = lifetimeDegree - lifetimeHs;
    const totalNetCost          = ccNetCost + univNetCost;
    const totalSticker          = ccYearly.gross * 2 + univYearly.gross * 2;
    const netCost               = totalNetCost;
    const yearsCount            = 4;

    // Synthetic blended yearly so all chart components (CostStack, Sankey) work unchanged:
    // yearly.X * yearsCount == actual 4-year total for each cost category
    const yearly = {
      tuition:   (ccYearly.tuition   * 2 + univYearly.tuition   * 2) / 4,
      roomBoard: (ccYearly.roomBoard * 2 + univYearly.roomBoard * 2) / 4,
      books:     (ccYearly.books     * 2 + univYearly.books     * 2) / 4,
      gross:     totalSticker / 4,
      aid:       totalAid / 4,
      net:       netCost / 4,
    };

    // Synthetic school with combined short name so ResultsView labels read correctly
    const school = { ...univ, short: `${cc.short}→${univ.short}`, _is2plus2: true };

    const discount = opts.discountRate ?? 0.03;
    let npv = 0;
    for (const s of series)
      npv += (s.degreeIncome - s.degreeExpense - s.hsIncome) / Math.pow(1 + discount, s.year);

    const monthlyIncomeYr1 = expectedAnnual(0) / 12;
    const debtBurden = monthlyPay / Math.max(1, monthlyIncomeYr1);
    const verdict = netRoi > 800000 && (beatHsYear ?? 99) - 4 <= 10 ? "strong"
                  : netRoi > 250000 ? "moderate"
                  : netRoi > 0 ? "marginal" : "negative";

    return {
      // 2+2-specific
      cc, univ, ccYearly, univYearly, ccNetCost, univNetCost, totalNetCost,
      directNetCost, directPrincipal, directMonthlyPay, directTotalInterest, savings,
      // computeROI-compatible shape (consumed by ResultsView + all charts)
      school, program, yearly, yearsCount,
      totalSticker, totalAid, netCost, totalAllIn,
      principal, monthlyPay, totalInterest,
      loanTerm,
      loanPaidOffAge: principal > 0 ? 18 + yearsCount + loanTerm : null,
      salStart, salMid, empRate, salaryMult: sal.mult,
      series, costRecoveryYear, beatHsYear,
      lifetimeDegree, lifetimeHs, lifetimeInvest, lifetimeEarningsGross, netRoi,
      npv, debtBurden, verdict, monthlyIncomeYr1,
      repayment,
      pslf: false, pslfForgiven: 0, aotcAnnual: 0, totalAotc: 0,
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
    annualCost, projectedSalary, salaryAtYear,
    computeROI, compute2plus2, fetchUnknownEntity,
    fmt$, fmt$Full, fmtPct,
  };
})();
