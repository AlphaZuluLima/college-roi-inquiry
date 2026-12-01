// main.jsx — Top-level App, state, comparison mode, AI fallback, root render.
const { useState: mUseState, useEffect: mUseEffect, useMemo: mUseMemo, useCallback: mUseCallback } = React;
const { fmt$, fmt$Full, fmtPct, computeROI, compute2plus2, fetchUnknownEntity } = window.ROI_CALC;
const D = window.ROI_DATA;

const DEFAULT_CC   = D.SCHOOLS.find(s => s.type === "Public 2-yr")?.id ?? "northern-virginia-community-college";
const DEFAULT_UNIV = "university-of-virginia-main-campus";

function App() {
  const [t, setTweak] = useTweaks(TWEAK_DEFAULTS);
  const [mode, setMode] = mUseState("standard"); // "standard" | "pathway"
  const [incomeBracket, setIncomeBracketState] = mUseState(null);
  const [pslf, setPslf] = mUseState(false);

  const [customSchools, setCustomSchools] = mUseState([]);
  const [customPrograms, setCustomPrograms] = mUseState([]);
  const [aiBusy, setAiBusy] = mUseState(null);

  const [inputs, setInputs] = mUseState({
    schoolId: "university-of-virginia-main-campus",
    programId: "liberal-arts",
    residency: "in",
    years: 4,
    living: "on-campus",
    livingExpenses: 0,
    aid: 0,
    aidTouched: false,
    loanTerm: "auto", gapFunding: "private",
    loanRate: D.FED_LOAN_RATE,
    finishChance: null,
  });
  const [compareOn, setCompareOn] = mUseState(false);
  const [inputsB, setInputsB] = mUseState({
    schoolId: "university-of-virginia-main-campus", programId: "computer-science",
    residency: "in", years: 4, living: "on-campus", livingExpenses: 0,
    aid: 0, aidTouched: false,
    loanTerm: "auto", gapFunding: "private", loanRate: D.FED_LOAN_RATE, finishChance: null,
  });
  const [pathwayInputs, setPathwayInputs] = mUseState(() => {
    return {
      ccId: DEFAULT_CC, univId: DEFAULT_UNIV, programId: "liberal-arts",
      residencyCC: "in",   livingCC: "with-parents", livingExpensesCC:   0, aidCC:   0, aidCCTouched:   false,
      residencyUniv: "in", livingUniv: "on-campus",  livingExpensesUniv: 0, aidUniv: 0, aidUnivTouched: false,
      loanTerm: "auto", gapFunding: "private", loanRate: D.FED_LOAN_RATE, finishChance: null,
    };
  });

  // Stable lookup functions — passed via opts so render stays pure (no global mutation).
  const getSchool = mUseCallback(
    (id) => D.SCHOOLS.find(s => s.id === id) || customSchools.find(s => s.id === id),
    [customSchools]
  );
  const getProgram = mUseCallback(
    (id) => D.PROGRAMS.find(p => p.id === id) || customPrograms.find(p => p.id === id),
    [customPrograms]
  );

  const onIncomeBracketChange = (bracket) => {
    setIncomeBracketState(bracket);
    const aidFor = (sch) => bracket != null ? window.aidForBracket(sch, bracket) : 0;
    setInputs(s => {
      const sch = getSchool(s.schoolId);
      return sch ? { ...s, aid: aidFor(sch), aidTouched: false } : s;
    });
    setInputsB(s => {
      const sch = getSchool(s.schoolId);
      return sch ? { ...s, aid: aidFor(sch), aidTouched: false } : s;
    });
    setPathwayInputs(s => {
      const cc   = getSchool(s.ccId);
      const univ = getSchool(s.univId);
      return {
        ...s,
        ...(cc   && !s.aidCCTouched   ? { aidCC:   aidFor(cc)   } : {}),
        ...(univ && !s.aidUnivTouched ? { aidUniv: aidFor(univ) } : {}),
      };
    });
  };

  const makeSetInput = (setter) => (k, v) => setter(s => {
    const next = { ...s, [k]: v };
    if (k === "schoolId") {
      const sch = getSchool(v);
      if (sch && !s.aidTouched) next.aid = incomeBracket != null ? window.aidForBracket(sch, incomeBracket) : 0;
      if (sch) {
        const isTwoYr = ["Public 2-yr", "Trade"].includes(sch.type);
        const prog = getProgram(s.programId);
        const typeOk    = isTwoYr === (prog?.typical_years === 2);
        const offeredOk = !sch.offered || sch.offered.includes(s.programId);
        if (!typeOk || !offeredOk) {
          const allPrograms = [...D.PROGRAMS, ...customPrograms];
          const fallback = allPrograms.find(p =>
            (isTwoYr ? p.typical_years === 2 : p.typical_years !== 2) &&
            (!sch.offered || sch.offered.includes(p.id))
          );
          if (fallback) { next.programId = fallback.id; next.years = fallback.typical_years; }
          else next.programId = null;
        }
      }
    }
    if (k === "programId") {
      const prog = getProgram(v);
      if (prog?.typical_years) next.years = prog.typical_years;
    }
    if (k === "aid") next.aidTouched = true;
    return next;
  });
  const setInput  = makeSetInput(setInputs);
  const setInputB = makeSetInput(setInputsB);
  const setPathwayInput = (k, v) => setPathwayInputs(s => {
    const next = { ...s, [k]: v };
    if (k === "ccId") {
      const cc = getSchool(v);
      if (cc && !s.aidCCTouched) next.aidCC = incomeBracket != null ? window.aidForBracket(cc, incomeBracket) : 0;
    }
    if (k === "univId") {
      const univ = getSchool(v);
      if (univ && !s.aidUnivTouched) next.aidUniv = incomeBracket != null ? window.aidForBracket(univ, incomeBracket) : 0;
    }
    if (k === "aidCC")   next.aidCCTouched   = true;
    if (k === "aidUniv") next.aidUnivTouched = true;
    return next;
  });

  const addCustomSchool = async (q) => {
    const requestId = crypto.randomUUID();
    setAiBusy({ kind: "school", q, requestId });
    try {
      const obj = await fetchUnknownEntity(q, "school");
      if (!obj) return;
      setCustomSchools(s => s.some(x => x.id === obj.id) ? s : [...s, obj]);
      setInputs(s => ({ ...s, schoolId: obj.id, aid: s.aidTouched ? s.aid : (incomeBracket != null ? window.aidForBracket(obj, incomeBracket) : 0) }));
    } catch (err) {
      console.error("Failed to fetch school estimate", err);
    } finally {
      setAiBusy(cur => cur?.requestId === requestId ? null : cur);
    }
  };
  const addCustomProgram = async (q) => {
    const requestId = crypto.randomUUID();
    setAiBusy({ kind: "program", q, requestId });
    try {
      const obj = await fetchUnknownEntity(q, "program");
      if (!obj) return;
      setCustomPrograms(s => s.some(x => x.id === obj.id) ? s : [...s, obj]);
      setInput("programId", obj.id);
    } catch (err) {
      console.error("Failed to fetch program estimate", err);
    } finally {
      setAiBusy(cur => cur?.requestId === requestId ? null : cur);
    }
  };

  const opts = mUseMemo(() => ({
    ...inputs, salaryGrowth: t.salaryGrowth, discountRate: t.discountRate, scenario: t.scenario,
    pslf, incomeBracket,
    getSchool, getProgram,
  }), [inputs, t.salaryGrowth, t.discountRate, t.scenario, pslf, incomeBracket, getSchool, getProgram]);

  const optsB = mUseMemo(() => ({
    ...inputsB, salaryGrowth: t.salaryGrowth, discountRate: t.discountRate, scenario: t.scenario,
    pslf, incomeBracket,
    getSchool, getProgram,
  }), [inputsB, t.salaryGrowth, t.discountRate, t.scenario, pslf, incomeBracket, getSchool, getProgram]);

  const pathwayOpts = mUseMemo(() => ({
    ...pathwayInputs, salaryGrowth: t.salaryGrowth, discountRate: t.discountRate, scenario: t.scenario,
    pslf, incomeBracket,
    getSchool, getProgram,
  }), [pathwayInputs, t.salaryGrowth, t.discountRate, t.scenario, pslf, incomeBracket, getSchool, getProgram]);

  const result = mUseMemo(
    () => mode === "standard" ? computeROI(opts) : compute2plus2(pathwayOpts),
    [mode, opts, pathwayOpts]
  );
  const resultB = mUseMemo(
    () => mode === "standard" && compareOn ? computeROI(optsB) : null,
    [optsB, mode, compareOn]
  );

  mUseEffect(() => {
    document.documentElement.style.setProperty("--accent", t.accent);
  }, [t.accent]);

  const today = mUseMemo(() => new Date(), []);
  const isEstimated = result?.school?._estimated || result?.program?._estimated;

  return (
    <div className="page">
      <header className="page-header">
        <div className="brand">
          <div className="brand-mark">§</div>
          <div className="brand-text">
            <div className="brand-line">The College ROI Inquiry</div>
            <div className="brand-sub">A data-driven look at whether your degree pays back</div>
          </div>
        </div>
        <div className="header-meta">
          <span>Vol. I · Issue 1</span>
          <span className="hsep" />
          <span>{today.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" })}</span>
        </div>
      </header>

      <main className="lede">
        <h1 className="lede-h1">Was the degree<br/>worth it?</h1>
        <p className="lede-dek">
          Pick a US college and a program. We'll combine published cost-of-attendance, federal loan terms,
          and graduate-outcome data to estimate the true lifetime return — including the loans you'll repay,
          the salary you'll likely earn, and what you'd have made instead.
        </p>
      </main>

      <div className="rule double" />

      <section className="ipt-section">
        <div className="rs-kicker">Inputs</div>

        <div className="mode-tabs">
          <button className={"mode-tab" + (mode === "standard" ? " on" : "")}
                  onClick={() => setMode("standard")}>Standard</button>
          <button className={"mode-tab" + (mode === "pathway" ? " on" : "")}
                  onClick={() => setMode("pathway")}>⇢ 2+2 Transfer Path</button>
        </div>

        {mode === "standard"
          ? <InputsPanel inputs={inputs} setInput={setInput}
                         customSchools={customSchools} customPrograms={customPrograms}
                         addCustomSchool={addCustomSchool} addCustomProgram={addCustomProgram}
                         incomeBracket={incomeBracket} onIncomeBracketChange={onIncomeBracketChange}
                         pslf={pslf} onPslfChange={setPslf} />
          : <PathwayPanel inputs={pathwayInputs} setInput={setPathwayInput}
                          customSchools={customSchools} customPrograms={customPrograms}
                          incomeBracket={incomeBracket} onIncomeBracketChange={onIncomeBracketChange}
                          pslf={pslf} onPslfChange={setPslf} />
        }

        {mode === "standard" && compareOn && (
          <>
            <div className="compare-divider" />
            <InputsPanel inputs={inputsB} setInput={setInputB}
                         customSchools={customSchools} customPrograms={customPrograms}
                         addCustomSchool={addCustomSchool} addCustomProgram={addCustomProgram}
                         incomeBracket={incomeBracket} onIncomeBracketChange={onIncomeBracketChange}
                         pslf={pslf} onPslfChange={setPslf} />
          </>
        )}

        <div className="ipt-footer">
          {mode === "standard" && (
            <button className={"compare-btn" + (compareOn ? " on" : "")}
                    onClick={() => setCompareOn(c => !c)}>
              {compareOn ? "✕ Remove comparison" : "+ Compare with another school / program"}
            </button>
          )}
          {aiBusy && (
            <div className="ai-busy">
              <span className="spinner" /> Estimating data for "{aiBusy.q}"…
            </div>
          )}
          {isEstimated && (
            <div className="ai-disclaimer">
              <b>AI-estimated data in use.</b> Some figures were estimated by AI rather than pulled
              from official sources. Treat with appropriate skepticism.
            </div>
          )}
        </div>
      </section>

      <div className="rule" />

      {mode === "standard" && compareOn && resultB && (
        <>
          <section className="compare-section">
            <div className="rs-kicker">Comparison</div>
            <h2 className="rs-title">vs. {resultB.school?.short ?? "Unknown school"} · {resultB.program?.name ?? "Unknown program"}</h2>
            <CompareTable a={result} b={resultB} />
          </section>
          <div className="rule" />
        </>
      )}

      {mode === "pathway" && result && <PathwaySummary result={result} />}

      <ResultsView result={result} />

      {result && !isEstimated && <FreshnessBadge />}

      <footer className="page-footer">
        <div className="footer-cols">
          <div>
            <h4>Sources & methodology</h4>
            <ul>
              <li>Tuition, room/board, aid, retention, graduation: U.S. Dept. of Ed <i>College Scorecard</i>, 2023–24 reporting year</li>
              <li>Earnings by program: BLS <i>Occupational Employment Statistics</i> + College Scorecard graduate earnings</li>
              <li>Federal loan rates: Federal Student Aid, 2026–27 (6.52% undergraduate Direct Loans, 9.07% Parent PLUS)</li>
              <li>HS-only baseline: BLS <i>Current Population Survey</i>, median weekly earnings by education, 2024</li>
              <li>Time to degree: IPEDS <i>Graduation Rates</i> (fall 2017 entrants) — each school's share of graduates finishing in 4, 5 or 6 years (2-year schools: 2 or 3); late finishers pay for the extra years and start work later</li>
              <li>Taxes: earnings on every path are after federal income tax (2026, single filer), Social Security and Medicare, and average state and local income tax (ITEP <i>Who Pays?</i>), since loans are repaid from after-tax pay</li>
              <li>Investment alternative: S&amp;P 500 historical real return, ~7%/yr (1928–2024)</li>
            </ul>
          </div>
          <div>
            <h4>Caveats</h4>
            <ul>
              <li>All figures are <i>estimates</i>. School-by-program prestige multipliers approximate published earnings spreads but are not exact.</li>
              <li>Salary curves are real (inflation-adjusted); each year's pay is weighted by the employment rate for that education level (BLS).</li>
              <li>Schools or programs not in our dataset are filled in by AI and clearly labeled.</li>
              <li>This tool ignores graduate school, qualitative gains, social mobility, and many other factors a real decision should consider.</li>
            </ul>
          </div>
        </div>
        <div className="footer-bottom">
          <span>The College ROI Inquiry · {today.getFullYear()}</span>
          <span>Built as a public-interest demonstration. Not financial advice.</span>
        </div>
      </footer>

      {t.showTweaks !== false && (
        <TweaksPanel>
          <TweakSection label="Theme" />
          <TweakColor label="Accent" value={t.accent}
            options={["#1F5E55", "#2A4D8F", "#8C2D2A", "#5C3D1A", "#1A1A1A"]}
            onChange={(v) => setTweak("accent", v)} />
          <TweakSection label="Assumptions" />
          <TweakRadio label="Scenario" value={t.scenario}
            options={[["pessimistic","Bear"], ["base","Base"], ["optimistic","Bull"]]}
            onChange={(v) => setTweak("scenario", v)} />
          <TweakSlider label="Discount rate (NPV)" value={(t.discountRate ?? 0.03) * 100}
            min={0} max={10} step={0.5} unit="%"
            onChange={(v) => setTweak("discountRate", v / 100)} />
          <TweakSlider label="Salary growth override" value={(t.salaryGrowth ?? 0) * 100}
            min={0} max={6} step={0.1} unit="%"
            onChange={(v) => setTweak("salaryGrowth", v === 0 ? null : v / 100)} />
        </TweaksPanel>
      )}
    </div>
  );
}

function CompareTable({ a, b }) {
  const rows = [
    { lbl: "Total cost (incl. interest)", val: r => fmt$(r.totalAllIn), better: "lower" },
    { lbl: "Monthly loan payment", val: r => fmt$Full(r.monthlyPay), better: "lower" },
    { lbl: "Starting salary", val: r => fmt$(r.salStart), better: "higher" },
    { lbl: "Mid-career salary", val: r => fmt$(r.salMid), better: "higher" },
    { lbl: "Loan paid off", val: r => r.loanPaidOffAge != null ? `Age ${r.loanPaidOffAge}` : "No loan", better: "lower" },
    { lbl: "Chance of finishing", val: r => fmtPct(r.finishChance), better: "higher" },
    { lbl: "Net lifetime gain (vs HS, after tax)", val: r => fmt$(r.netRoi), better: "higher" },
  ];
  function which(row) {
    const get = (r) =>
      row.lbl.includes("Total")      ? r.totalAllIn :
      row.lbl.includes("Monthly")    ? r.monthlyPay :
      row.lbl.includes("Starting")   ? r.salStart :
      row.lbl.includes("Mid")        ? r.salMid :
      row.lbl.includes("Loan paid")   ? (r.loanPaidOffAge ?? 999) :
      row.lbl.includes("Chance")      ? r.finishChance :
      r.netRoi;
    const ra = get(a), rb = get(b);
    if (row.better === "higher") return ra > rb ? "a" : rb > ra ? "b" : null;
    return ra < rb ? "a" : rb < ra ? "b" : null;
  }
  return (
    <div className="cmp-table">
      <div className="cmp-table-head">
        <div></div>
        <div className="cmp-th">
          <div className="cmp-th-school">{a.school?.short ?? "Unknown school"}</div>
          <div className="cmp-th-prog">{a.program?.name ?? "Unknown program"}</div>
        </div>
        <div className="cmp-th">
          <div className="cmp-th-school">{b.school?.short ?? "Unknown school"}</div>
          <div className="cmp-th-prog">{b.program?.name ?? "Unknown program"}</div>
        </div>
      </div>
      {rows.map((row, i) => {
        const w = which(row);
        return (
          <div key={i} className="cmp-table-row">
            <div className="cmp-row-lbl">{row.lbl}</div>
            <div className={"cmp-row-val mono" + (w === "a" ? " win" : "")}>{row.val(a)}</div>
            <div className={"cmp-row-val mono" + (w === "b" ? " win" : "")}>{row.val(b)}</div>
          </div>
        );
      })}
    </div>
  );
}

class ErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { error: null, retryKey: 0 }; }
  static getDerivedStateFromError(e) { return { error: e }; }
  render() {
    if (!this.state.error) return React.cloneElement(this.props.children, { key: this.state.retryKey });
    return (
      <div style={{ maxWidth: 640, margin: "80px auto", padding: "0 32px", fontFamily: "Georgia, serif" }}>
        <div style={{ fontSize: 32, marginBottom: 8 }}>§</div>
        <h2 style={{ fontWeight: 600, marginBottom: 12 }}>Something went wrong</h2>
        <p style={{ color: "#5A544A", marginBottom: 20 }}>
          The calculator hit an unexpected error. Try refreshing the page.
          If the problem persists, open the browser console for details.
        </p>
        <pre style={{ fontSize: 12, color: "#8A8478", whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
          {this.state.error.message}
        </pre>
        <button onClick={() => this.setState(s => ({ error: null, retryKey: s.retryKey + 1 }))}
                style={{ marginTop: 20, padding: "10px 20px", cursor: "pointer" }}>
          Try again
        </button>
      </div>
    );
  }
}

ReactDOM.createRoot(document.getElementById("root")).render(
  <ErrorBoundary><App /></ErrorBoundary>
);
