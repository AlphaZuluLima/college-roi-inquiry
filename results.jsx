// results.jsx — Results / verdict / charts section.
if (!window.ROI_CALC) throw new Error("ROI_CALC must load before results.jsx");
if (!window.ROI_DATA) throw new Error("ROI_DATA must load before results.jsx");
const { fmt$, fmt$Full, fmtPct } = window.ROI_CALC;
const D = window.ROI_DATA;
const { useState, useEffect, useCallback } = React;

// Wraps a chart so that clicking it opens a full-screen modal.
// The SVG uses viewBox (no explicit width/height attrs) so CSS scaling to 100% works perfectly.
function ExpandableChart({ children, label }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  useEffect(() => {
    if (!open) return;
    const onKey = e => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = ''; };
  }, [open, close]);
  return (
    <>
      <div className="chart-expand-wrap" onClick={() => setOpen(true)} title="Click to expand">
        {children}
        <span className="chart-expand-hint" aria-hidden="true">⤢</span>
      </div>
      {open && ReactDOM.createPortal(
        <div className="chart-modal-backdrop" onClick={close}>
          <div className="chart-modal" onClick={e => e.stopPropagation()}>
            {label && <div className="chart-modal-label">{label}</div>}
            <button className="chart-modal-close" onClick={close} aria-label="Close">✕</button>
            <div className="chart-modal-body">{children}</div>
          </div>
        </div>,
        document.body
      )}
    </>
  );
}

function VerdictCard({ result }) {
  const r = result;
  const v = r.verdict;
  const txt = ({
    strong:   { kicker: "STRONG ROI", line: "This degree pays off many times over.", tone: "pos" },
    moderate: { kicker: "POSITIVE ROI", line: "Earnings comfortably exceed the cost.", tone: "pos" },
    marginal: { kicker: "MARGINAL ROI", line: "The math works out, but barely.", tone: "warn" },
    negative: { kicker: "NEGATIVE ROI", line: "Accounting for timing, the payoff doesn't cover the cost.", tone: "neg" },
  })[v] || { kicker: "ROI UNKNOWN", line: "Not enough data to determine the payoff.", tone: "warn" };
  const m = r.npvMultiple;
  const basis = r.npv == null ? null
    : `Present-value gain after taxes ${r.npv >= 0 ? "+" : "−"}${fmt$(Math.abs(r.npv))}` +
      (Number.isFinite(m) ? ` = ${m.toFixed(1)}× the full cost` : "") +
      ` (loans + after-tax wages forgone in school), at a ${fmtPct(r.discountRate, 1)} discount rate.`;
  const src = { school: "the school's completion rate", transfer: "national transfer-and-finish rate", override: "your estimate" }[r.finishChanceSource];
  const odds = r.finishChance == null ? null
    : `Weighs a ${fmtPct(r.finishChance, 0)} chance of finishing (${src}): ` +
      `if you finish ${r.ifFinish.netRoi >= 0 ? "+" : "−"}${fmt$(Math.abs(r.ifFinish.netRoi))} lifetime` +
      (r.ifLeave ? `; if you leave early ${r.ifLeave.netRoi >= 0 ? "+" : "−"}${fmt$(Math.abs(r.ifLeave.netRoi))}.` : ".");
  const t = r.timeToDegree;
  const late = t && t.shares.length > 1 && t.shares[0] < 1
    ? `Not every graduate finishes on time: ${t.shares.map((p, i) => [p, t.years + i]).filter(([p]) => p >= 0.005).map(([p, y]) => `${fmtPct(p, 0)} in ${y} years`).join(", ")}` +
      ` (${t.source === "school" ? (r.school._is2plus2 ? `${r.univ.short}'s graduates` : "this school's graduates") : "typical for this type of school"}, IPEDS).` +
      ` Extra years cost another year of school and start earnings later; the loan figures assume ${t.years} years.`
    : null;
  return (
    <div className={"verdict v-" + v}>
      <div className="verdict-mark">
        <span className={"verdict-kicker " + txt.tone}>{txt.kicker}</span>
        {r.pslf && <span className="pslf-badge">PSLF</span>}
        <span className="verdict-line">{txt.line}</span>
        {basis && <span className="verdict-basis">{basis}</span>}
        {odds && <span className="verdict-basis">{odds}</span>}
        {late && <span className="verdict-basis">{late}</span>}
      </div>
      <div className="verdict-grid">
        <div>
          <div className="vg-lbl">Expected lifetime gain vs. HS only, after tax</div>
          <div className={"vg-num mono " + (r.netRoi >= 0 ? "pos" : "neg")}>
            {r.netRoi >= 0 ? "+" : ""}{fmt$(r.netRoi)}
          </div>
        </div>
        <div>
          <div className="vg-lbl">{r.pslf && r.pslfForgiven > 0 ? "Forgiveness age" : "Est. loan payoff age"}</div>
          <div className="vg-num mono">
            {r.loanPaidOffAge != null ? `Age ${r.loanPaidOffAge}` : "No loan"}
          </div>
        </div>
        <div>
          <div className="vg-lbl">{r.pslf ? "Est. forgiven" : "Years of payments"}</div>
          <div className="vg-num mono">
            {r.pslf
              ? (r.pslfForgiven > 0 ? fmt$(r.pslfForgiven) : "—")
              : (r.principal > 0 ? `${r.loanTerm} yrs` : "—")}
          </div>
        </div>
      </div>
    </div>
  );
}

// "Student $210 + Parent PLUS $640 + Private $1,100" when the cost is split across several loans.
const LOAN_KIND_LABEL = { student: "Student", plus: "Parent PLUS", private: "Private" };
function loanBreakdown(r) {
  return r.loans?.length > 1 ? r.loans.map(l => `${LOAN_KIND_LABEL[l.kind]} ${fmt$Full(l.monthlyPay)}`).join(" + ") : null;
}

function HeroRow({ result }) {
  const r = result;
  return (
    <div className="hero-row">
      <HeroStat
        label="Total cost of attendance"
        value={fmt$(r.totalSticker)}
        sublabel={r.totalAotc > 0
          ? `Aid: −${fmt$(r.totalAid)} · AOTC: −${fmt$(r.totalAotc)} → Net: ${fmt$(r.netCost)} · ${r.yearsCount} yr`
          : `Net of aid: ${fmt$(r.netCost)} · ${r.yearsCount} years`}
        source={D.SOURCES.tuition}
        big
      />
      <HeroStat
        label={r.pslf ? (r.cashPaid > 0 ? "Total paid (loans + savings)" : "Total loan payments") : "Net cost incl. interest"}
        value={fmt$(r.totalAllIn)}
        sublabel={[
          r.cashPaid > 0 ? `Net cost: ${fmt$(r.principal)} (${fmt$(r.cashPaid)} from savings)` : `Cost financed: ${fmt$(r.principal)}`,
          r.pslf ? `Est. forgiven: ${fmt$(r.pslfForgiven)}` : `Interest & fees: ${fmt$(r.totalInterest)}`,
        ].join(" · ")}
        source={D.SOURCES.loanRate}
        big
      />
      <HeroStat
        label={r.pslf ? "Monthly loan payment (yr 1)" : "Monthly loan payment"}
        value={fmt$Full(r.monthlyPay)}
        sublabel={[
          loanBreakdown(r),
          r.pslf
            ? `student's RAP payment is ${(r.debtBurden * 100).toFixed(0)}% of yr-1 income, rises with income, ${r.pslfForgiven > 0 ? "rest forgiven after 10 yrs" : "repaid within 10 yrs"}`
            : `student's own loans: ${(r.debtBurden * 100).toFixed(0)}% of expected yr-1 income (emp.-adj.)`,
        ].filter(Boolean).join(" · ")}
        big mono
      />
      <HeroStat
        label="Median starting salary"
        value={fmt$(r.salStart)}
        sublabel={`School/program/scenario adj. ×${r.salaryMult.toFixed(2)}`}
        source={D.SOURCES.salary}
        big
      />
      <HeroStat
        label="Mid-career salary"
        value={fmt$(r.salMid)}
        sublabel="~10 years post-grad, real $"
        source={D.SOURCES.salary}
        big
      />
      <HeroStat
        label="Expected employment"
        value={fmtPct(r.empRate, 1)}
        sublabel={`${r.program?.typical_years === 2 ? "Associate's" : "Bachelor's"} holders · HS only: ${fmtPct(D.EMPLOY_RATE.hs, 1)} · BLS 2024`}
        source={D.SOURCES.employment}
        big
      />
    </div>
  );
}

function Section({ kicker, title, dek, children }) {
  return (
    <div className="rs-sec">
      <div className="rs-head">
        <div className="rs-kicker">{kicker}</div>
        <h2 className="rs-title">{title}</h2>
        <p className="rs-dek">{dek}</p>
      </div>
      <div className="rs-body">{children}</div>
    </div>
  );
}

function Legend({ items }) {
  return (
    <div className="legend">
      {items.map((it, i) => (
        <div key={i} className="legend-item">
          <span
            className={"legend-swatch" + (it.dashed ? " dashed" : "")}
            style={it.dashed
              ? { borderColor: it.color, color: it.color }
              : { background: it.color }}
          />
          {it.label}
        </div>
      ))}
    </div>
  );
}

const FOUR_YR_TYPES = new Set(["Public 4-yr", "Private 4-yr", "Liberal Arts"]);
const TWO_YR_TYPES  = new Set(["Public 2-yr", "Trade"]);

function SchoolProgramMismatchFlag({ result }) {
  const r = result;
  if (!r || r.school?._is2plus2) return null;
  const schoolIs4yr = FOUR_YR_TYPES.has(r.school?.type);
  const schoolIs2yr = TWO_YR_TYPES.has(r.school?.type);
  if (schoolIs4yr && r.program?.isTrade) {
    return (
      <div className="mismatch-flag">
        <span className="mf-kicker">Program availability — verify</span>
        <span className="mf-body">
          <strong>{r.program.name}</strong> is a trade/vocational credential typically offered at
          community colleges or trade schools, not 4-year universities. Confirm that{" "}
          {r.school.short} actually offers this program before planning around these numbers.
        </span>
      </div>
    );
  }
  if (schoolIs2yr && !r.program?.isTrade) {
    return (
      <div className="mismatch-flag">
        <span className="mf-kicker">Program availability — verify</span>
        <span className="mf-body">
          <strong>{r.program.name}</strong> is typically a 4-year bachelor's program. If you plan
          to transfer after this school, use the <strong>⇢ 2+2 Transfer Path</strong> tab for a
          more accurate projection.
        </span>
      </div>
    );
  }
  return null;
}

// Programs that commonly pipeline into graduate or professional school.
// tier:'pro' = medicine/law/dentistry ($50k/yr, $200k lifetime cap under OBBBA)
// tier:'grad' = master's/PhD ($20.5k/yr, $100k lifetime cap under OBBBA)
// funded:true = PhD programs in this field are typically stipend-funded (waiver + $25-37k/yr)
const GRAD_PATHS = {
  'pre-med':         { tier:'pro',  label:'medical school (MD/DO)',          typical:'$60–80k/yr tuition', alt:'NHSC scholarship · Military HPSP · PSLF on RAP payments' },
  'biology':         { tier:'pro',  label:'medical school or a funded PhD',   typical:'$60–80k/yr (MD)',    alt:'NHSC scholarship · Military HPSP · PSLF on RAP payments' },
  'chemistry':       { tier:'pro',  label:'medical school or a funded PhD',   typical:'$60–80k/yr (MD)',    alt:'NHSC scholarship · Military HPSP · PSLF on RAP payments' },
  'poli-sci':        { tier:'pro',  label:'law school (JD)',                  typical:'$55–75k/yr tuition', alt:'Law school LRAPs (Harvard/Yale/NYU) · PSLF for public interest law' },
  'psychology':      { tier:'grad', label:'clinical/research PhD or PsyD',   typical:'$25–50k/yr',  funded:false },
  'mathematics':     { tier:'grad', label:'PhD or MS programs',               typical:'often funded', funded:true  },
  'economics':       { tier:'grad', label:'PhD or MBA programs',              typical:'$65–80k/yr (MBA); PhD often funded', funded:false },
  'computer-science':{ tier:'grad', label:'MS programs',                      typical:'$25–55k/yr',  funded:false },
  'data-science':    { tier:'grad', label:'MS programs',                      typical:'$25–55k/yr',  funded:false },
  'engineering-mech':{ tier:'grad', label:'MS or PhD programs',               typical:'often funded', funded:true  },
  'engineering-elec':{ tier:'grad', label:'MS or PhD programs',               typical:'often funded', funded:true  },
  'engineering-civil':{ tier:'grad',label:'MS or PhD programs',               typical:'often funded', funded:true  },
  'public-health':   { tier:'grad', label:'MPH or DrPH programs',             typical:'$25–45k/yr',  funded:false },
  'social-work':     { tier:'grad', label:'MSW programs',                     typical:'$20–40k/yr',  funded:false },
  'nursing':         { tier:'grad', label:'MSN or DNP programs',              typical:'$20–35k/yr',  funded:false },
};

function GradSchoolFlag({ result }) {
  const r = result;
  if (!r) return null;
  const path = GRAD_PATHS[r.program?.id];
  if (!path) return null;
  const isPro = path.tier === 'pro';
  return (
    <div className={"grad-flag" + (isPro ? " gf-pro" : " gf-grad")}>
      <div className="gf-kicker">
        {isPro ? "Professional school pathway · OBBBA July 2026" : "Graduate school pathway · OBBBA July 2026"}
      </div>
      <div className="gf-body">
        <span className="gf-prog">{r.program.name}</span> commonly leads to {path.label} ({path.typical}).{" "}
        As of July 1, 2026, <strong>Grad PLUS loans are eliminated</strong>. New federal limit:{" "}
        {isPro
          ? <strong>$50,000/yr · $200,000 lifetime</strong>
          : <strong>$20,500/yr · $100,000 lifetime</strong>}.
        {isPro && " Any gap above the federal cap requires private loans at 10–23% APR."}
        {!isPro && path.funded && " PhD programs in this field are typically fully funded — tuition waiver plus a $25–37k/yr stipend — making the cap largely irrelevant if you pursue research rather than a coursework-only MS."}
      </div>
      {isPro && (
        <div className="gf-alt">Alternatives: {path.alt}.</div>
      )}
    </div>
  );
}

function RepaymentPanel({ result }) {
  const r = result;
  if (!r || r.pslf || r.principal <= 0) return null;
  const { repayment: rp, salStart } = r;
  const others = (r.loans || []).filter(l => l.kind !== "student");
  const plans = [
    { label: rp.standard.tiered ? "Tiered Standard" : "Standard",
      sub: `${rp.standard.termYears}-yr payoff${rp.standard.tiered ? " (set by balance)" : ""}`, monthly: rp.standard.monthly, active: true },
    { label: "RAP", sub: `${rp.rap.ratePct}% of income · rises with pay · 30-yr → forgiven†`, monthly: rp.rap.monthly, active: false },
  ];
  return (
    <div className="rp-panel">
      <div className="rp-head">
        <span className="rp-title">Student's federal loans: monthly payment at {fmt$(salStart)} starting salary</span>
        <span className="rp-note">Loans made from July 2026 can use only these two plans (IBR is closed to them). RAP requires enrolling with your servicer</span>
      </div>
      <div className="rp-rows">
        {plans.map(p => (
          <div key={p.label} className={"rp-row" + (p.active ? " rp-active" : "")}>
            <span className="rp-plan">{p.label}{p.active && <span className="rp-tag">this calc</span>}</span>
            <span className="rp-mo mono">{fmt$Full(p.monthly)}<span className="rp-mounit">/mo</span></span>
            <span className="rp-sub">{p.sub}</span>
          </div>
        ))}
      </div>
      {others.length > 0 && (
        <div className="rp-foot">
          Also in the results: {others.map(l => l.kind === "plus"
            ? `Parent PLUS ${fmt$Full(l.monthlyPay)}/mo for ${l.termYears} yrs (${fmtPct(l.rate, 2)}, Tiered Standard; the parent's debt, no RAP or PSLF)`
            : `private loan ${fmt$Full(l.monthlyPay)}/mo for ${l.termYears} yrs (${fmtPct(l.rate, 2)}, typical co-signed rate)`).join("; ")}.
        </div>
      )}
      <div className="rp-foot">RAP shown at year-1 pay, in today's dollars; it waives interest the payment doesn't cover. † IDR forgiveness is taxable income (ARPA exemption expired Jan 2026). Enable PSLF toggle for tax-free forgiveness (PSLF counts RAP payments, not Tiered Standard).</div>
    </div>
  );
}

// How the cost after grants and aid would actually be paid each year under federal loan limits
// (calc.js fundingPlan). Flags any amount federal loans can't cover.
function FundingPanel({ result }) {
  const f = result?.funding;
  if (!f || f.totalNeed <= 0) return null;
  const F = D.FEDERAL_AID;
  const n = f.years.length;
  const avgGap = f.totalGap / n;
  const fromSavings = result.gapFunding === "savings";
  return (
    <div className="rp-panel fp-panel">
      <div className="rp-head">
        <span className="rp-title">How you'd pay for it</span>
        <span className="rp-note">Federal loan limits for a dependent student, 2026–27</span>
      </div>
      <div className="fp-table">
        <div className="fp-row fp-hd">
          <span>Year</span><span>Cost after grants, aid &amp; tax credit</span><span>Student federal loans</span>
          <span>Parent PLUS loans</span><span>{fromSavings ? "Paid from savings" : "Private loan"} (not covered by federal loans)</span>
        </div>
        {f.years.map(y => (
          <div key={y.year} className="fp-row">
            <span>{y.year}</span>
            <span className="mono">{fmt$Full(y.need)}</span>
            <span className="mono">{fmt$Full(y.student)}</span>
            <span className="mono">{y.plus > 0 ? fmt$Full(y.plus) : "—"}</span>
            <span className={"mono" + (y.gap > 0 ? " fp-gap" : "")}>{y.gap > 0 ? fmt$Full(y.gap) : "—"}</span>
          </div>
        ))}
        <div className="fp-row fp-total">
          <span>Total</span>
          <span className="mono">{fmt$Full(f.totalNeed)}</span>
          <span className="mono">{fmt$Full(f.totalStudent)}</span>
          <span className="mono">{f.totalPlus > 0 ? fmt$Full(f.totalPlus) : "—"}</span>
          <span className={"mono" + (f.totalGap > 0 ? " fp-gap" : "")}>{f.totalGap > 0 ? fmt$Full(f.totalGap) : "—"}</span>
        </div>
      </div>
      {f.totalGap > 0 && (
        <div className="fp-alert">
          <b>About {fmt$(avgGap)} a year isn't covered by federal loans.</b> {fromSavings
            ? <>The results assume it's paid from savings (or work) in the year it's due.</>
            : <>The results assume a private loan — about {Math.round(F.privateCosignedShare * 100)}% of undergraduate
              private loans have a creditworthy co-signer, usually a parent.</>} Switch "Beyond federal loans" to
          compare {fromSavings ? "a private loan" : "paying from savings"}. Federal loans for parents are
          capped at {fmt$Full(F.plusAnnual)} a year and {fmt$Full(F.plusLifetime)} in total per student.
        </div>
      )}
      <div className="rp-foot">
        Student loans are capped at {F.directAnnual.map(v => fmt$Full(v)).join(" / ")} a year and {fmt$Full(F.directAggregate)} in
        total.{f.totalPlus > 0 && <> Parent PLUS loans are the parent's debt ({fmtPct(F.plusRate, 2)} interest plus a {fmtPct(F.plusFee, 3)} fee) and
        require a credit check; if a parent is turned down, the student can borrow up to {fmt$Full(F.plusDeniedExtra[0])} more a year
        in years 1–2 and {fmt$Full(F.plusDeniedExtra[2])} in years 3+.</>}
        {result.totalAotc > 0 && <> The AOTC tax credit ({fmt$(result.aotcAnnual)}/yr) is counted against each year's cost, though it arrives at tax time, not when the bill is due.</>}
        {" "}Loan amounts include origination fees ({fmtPct(F.directFee, 3)} student, {fmtPct(F.plusFee, 3)} PLUS). The results
        include all of these loans, each at its own rate and term{fromSavings
          ? <>, and anything beyond them paid from savings in the year it's due.</>
          : <>: any private loan at {fmtPct(D.PRIVATE_LOAN.rate, 2)} (average co-signed rate,
        Credible 2025–26) over {D.PRIVATE_LOAN.term} years, unless a shorter loan term is chosen.</>}
      </div>
    </div>
  );
}

// What a student has to keep doing for the aid in these numbers to arrive every year. Shown for
// families under $75k or whenever aid is part of the calculation.
function AidChecklist({ result }) {
  const r = result;
  const lowIncome = r?.incomeBracket != null && r.incomeBracket <= 2;
  if (!r || !(lowIncome || r.totalAid > 0)) return null;
  const F = D.FEDERAL_AID;
  const items = [
    { t: "File the FAFSA every year.", d: "Aid is decided one year at a time — last year's award doesn't carry over. Check each school's deadline; state and school aid can run out.",
      href: "https://studentaid.gov/", link: "StudentAid.gov" },
    { t: "Answer verification requests quickly.", d: `Schools review ${F.verificationShare} FAFSA filers' paperwork (tax transcripts, W-2s, ID). No federal aid is paid until it's done.` },
    { t: "Keep your grades and pace up.", d: "To keep federal aid you typically need a 2.0 GPA, to pass at least 67% of the credits you attempt, and to finish within 150% of your program's length. Falling short means a warning, then losing aid." },
    { t: "Know the Pell Grant limits.", d: `Up to ${fmt$Full(F.pellMax)} a year (2026–27), for at most ${F.pellLifetimeYears} full-time years in a lifetime. Changing majors or taking extra time uses it up.`,
      href: "https://studentaid.gov/articles/dont-miss-out-on-pell-grants/", link: "Pell Grants" },
    { t: "Parent PLUS needs a credit check.", d: `If a parent is turned down, ask the aid office about the extra unsubsidized loan for the student (up to ${fmt$Full(F.plusDeniedExtra[0])}–${fmt$Full(F.plusDeniedExtra[2])} a year).`,
      href: "https://studentaid.gov/articles/plus-loans-denied-adverse-credit/", link: "If PLUS is denied" },
  ];
  return (
    <div className="rp-panel ac-panel">
      <div className="rp-head">
        <span className="rp-title">Keeping your aid — what you'll need to do</span>
        <span className="rp-note">The aid in these numbers isn't automatic</span>
      </div>
      <ol className="ac-list">
        {items.map(i => (
          <li key={i.t}>
            <b>{i.t}</b> {i.d}
            {i.href && <> <a href={i.href} target="_blank" rel="noopener noreferrer">{i.link} ↗</a></>}
          </li>
        ))}
      </ol>
    </div>
  );
}

function ResultsView({ result }) {
  if (!result) return null;
  const r = result;
  return (
    <div className="results">
      <VerdictCard result={r} />
      <SchoolProgramMismatchFlag result={r} />
      <HeroRow result={r} />
      <RepaymentPanel result={r} />
      <FundingPanel result={r} />
      <AidChecklist result={r} />
      <GradSchoolFlag result={r} />

      <Section
        kicker="Section 01"
        title="Earnings vs. debt over a lifetime"
        dek={`Cumulative net cash position after taxes by age, comparing the ${r.program.name} path at ${r.school.short} against finishing high school and either working or investing the cost of college in the S&P 500.`}
      >
        <ExpandableChart label="Earnings vs. debt over a lifetime">
          <EarningsChart result={r} width={760} height={380} />
        </ExpandableChart>
        <Legend items={[
          { label: "Degree path (expected, incl. chance of not finishing)", color: "var(--accent)" },
          { label: "HS-only worker", color: "var(--hs)" },
          { label: "HS + invest the cost in S&P 500", color: "var(--alt)", dashed: true },
        ]} />
      </Section>

      <Section
        kicker="Section 02"
        title="Where the money goes"
        dek={`Your net cost with interest is ${fmt$Full(r.totalAllIn)} — ${r.cashPaid > 0 ? `net cost ${fmt$Full(r.principal)} (${fmt$Full(r.cashPaid)} paid from savings)` : `principal ${fmt$Full(r.principal)}`} plus ${fmt$Full(r.totalInterest)} in interest and fees. ${r.totalAid > 0 ? `Of the ${fmt$Full(r.yearly.gross * r.yearsCount)} sticker price, ${fmt$Full(r.totalAid)} comes back as aid.` : `Sticker price comes to ${fmt$Full(r.yearly.gross * r.yearsCount)}.`}`}
      >
        <div className="cost-row">
          <CostStack result={r} width={760} height={120} />
        </div>
        <ExpandableChart label="Where the money goes">
          <Sankey result={r} width={760} height={300} />
        </ExpandableChart>
      </Section>

      <Section
        kicker="Section 03"
        title="Compared to the alternatives"
        dek="Lifetime cumulative after-tax cash by age 68 across three paths. The 'invest the cost' path assumes someone with a HS diploma works while putting equivalent dollars into the S&P 500 at long-run real returns."
      >
        <ExpandableChart label="Compared to the alternatives">
          <CompareBars result={r} width={680} height={220} />
        </ExpandableChart>
        <p className="footnote">
          Baselines: <Info source={D.SOURCES.hsBaseline} label="HS earnings" detail="Median weekly earnings × 52, BLS Current Population Survey" /> · <Info source={D.SOURCES.taxes} label="Taxes" detail="Earnings on every path are after federal income tax (2026 brackets, single filer, standard deduction), Social Security and Medicare, and the national average state and local income tax rate for that income (ITEP). Loans and savings are paid from after-tax pay. Tax credits and the student loan interest deduction aren't modeled." /> · S&P 500 long-run real return ~7%.
        </p>
      </Section>
    </div>
  );
}

Object.assign(window, { VerdictCard, HeroRow, RepaymentPanel, GradSchoolFlag, SchoolProgramMismatchFlag, Section, Legend, ResultsView });
