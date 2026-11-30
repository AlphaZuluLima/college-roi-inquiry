#!/usr/bin/env python3
"""
fetch_ipeds_aid110.py — Average grant aid for ALL first-time students from $110k+ families.

Outputs aid110.js: window.ROI_AID110 = { id: dollars per year, ... }

Why: College Scorecard's net price by income (income.js) only averages students who were awarded
federal Title IV aid (grants or loans). Above $110k most families get none, so Scorecard's $110k+
figure describes the minority who qualified for need-based aid, took federal loans, or got merit
aid alongside them — e.g. UVA: $7.8k/yr, while 86% of its in-state $110k+ first-years aren't in
that group.

Method (IPEDS Student Financial Aid survey, one consistent year):
  • Title IV group: full-time first-time (FTFT) students awarded Title IV aid — at public schools
    only those paying in-state/in-district tuition (group 4: GIS4*), at private schools all of
    them (GRN4*). IPEDS reports their count and total grant aid by family income.
  • Students outside it = the FTFT cohort (public: in-district + in-state SCFA11N + SCFA12N;
    private: SCFA1N) minus the Title IV group. With no Title IV aid, their family income isn't
    reported; like Ithaka S+R's IPEDS income work, they're counted as $110k+ (low- and
    middle-income students nearly all receive Pell or federal loans).
  • Their grant aid (merit, or need-based aid without federal loans) = grant aid to all FTFT
    students (public: GISTT2 in-state; private: GRNTT2) minus grant aid to the Title IV group.
  • $110k+ average = (grants to $110k+ Title IV students + grants to students outside it)
                     / ($110k+ Title IV students + students outside it).
Check against NPSAS:20 (NACAC, "The Shifting Role of Institutional Aid", App. C Tables 1b/1f):
top-income-quartile dependent full-time students receive institutional grants at 37% of public
4-years (30% at very selective ones) and 66% of private 4-years.

Known biases: at no-loan schools families just under $110k may also get no Title IV aid and are
counted as $110k+, and private schools' international students (not Title IV eligible) are
counted too — both push the estimate up at wealthy privates. Schools without IPEDS data keep the
Scorecard figure (app.jsx aidForBracket).

Usage:
  python fetch_ipeds_aid110.py [--year 2223] [--data data.js] [--out aid110.js] [--csv sfa2223.csv]
"""

import argparse
import csv
import io
import sys
import urllib.request
import zipfile

from scorecard_ids import load_data_schools

URL = "https://nces.ed.gov/ipeds/datacenter/data/SFA{year}.zip"


def num(row, key):
    v = (row.get(key) or "").strip()
    try:
        return float(v)
    except ValueError:
        return None


def estimate(row):
    """Average grant aid for all FTFT $110k+ students, or None if IPEDS lacks the data."""
    public = num(row, "GIS4N2") is not None
    t4, allg = ("GIS4", "GIST") if public else ("GRN4", "GRNT")
    if public:
        parts = [num(row, "SCFA11N"), num(row, "SCFA12N")]
        cohort = None if all(p is None for p in parts) else sum(p or 0 for p in parts)
    else:
        cohort = num(row, "SCFA1N")
    t4_n, t4_grants = num(row, t4 + "N2"), num(row, t4 + "T2")
    hi_n, hi_grants = num(row, t4 + "N52"), num(row, t4 + "T52")
    all_grants = num(row, allg + "T2")
    if hi_n == 0:
        hi_grants = hi_grants or 0
    if any(v is None for v in (cohort, t4_n, t4_grants, hi_n, hi_grants, all_grants)):
        return None
    out_n = max(0.0, cohort - t4_n)
    out_grants = max(0.0, all_grants - t4_grants)
    if hi_n + out_n <= 0:
        return None
    return (hi_grants + out_grants) / (hi_n + out_n)


def load_rows(args):
    if args.csv:
        return list(csv.DictReader(open(args.csv, encoding="latin-1")))
    url = URL.format(year=args.year)
    print(f"Downloading {url}", file=sys.stderr)
    with urllib.request.urlopen(url, timeout=120) as r:
        z = zipfile.ZipFile(io.BytesIO(r.read()))
    # Use the revised file (…_rv.csv) when IPEDS has published one.
    names = sorted((n for n in z.namelist() if n.lower().endswith(".csv")), key=lambda n: "_rv" not in n.lower())
    text = z.read(names[0]).decode("latin-1")
    return list(csv.DictReader(io.StringIO(text)))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--year", default="2223", help="IPEDS SFA year code, e.g. 2223 for 2022-23")
    ap.add_argument("--data", default="data.js")
    ap.add_argument("--out", default="aid110.js")
    ap.add_argument("--csv", help="use an already-downloaded sfaYYYY.csv instead of downloading")
    args = ap.parse_args()

    rows = {r["UNITID"].strip(): r for r in load_rows(args)}
    schools = load_data_schools(args.data)
    out = {}
    for s in schools:
        row = rows.get(str(s["unitid"])) if s["unitid"] else None
        est = estimate({k.strip(): v for k, v in row.items()}) if row else None
        if est is not None:
            out[s["id"]] = round(est)
    print(f"{len(schools)} data.js schools; $110k+ estimate for {len(out)}", file=sys.stderr)

    y = args.year
    with open(args.out, "w", encoding="utf-8", newline="") as f:
        f.write("// aid110.js — Average grant aid per year for all full-time first-time students from\n")
        f.write(f"// $110k+ families, IPEDS Student Financial Aid 20{y[:2]}-{y[2:]} (in-state students at public schools).\n")
        f.write("// Auto-generated by fetch_ipeds_aid110.py — do not edit by hand; see its docstring for the method.\n")
        f.write("window.ROI_AID110 = {\n")
        f.write(",\n".join(f'  "{k}":{v}' for k, v in sorted(out.items())))
        f.write("\n};\n")
    print(f"Wrote {args.out}", file=sys.stderr)


if __name__ == "__main__":
    main()
