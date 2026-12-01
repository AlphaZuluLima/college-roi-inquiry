#!/usr/bin/env python3
"""
fetch_ipeds_time_to_degree.py — How a school's graduates split by time to degree.

Outputs ttd.js:
  window.ROI_TTD = {
    schools: { id: [on time, 1 year late, 2 years late], ... }   // bachelor's (4/5/6 years)
             { id: [on time, 1 year late], ... }                 // 2-year schools (100%/150% time)
    median:  { "<school type>": { b: [...], a: [...] }, ... },   // fallback by type
    pooled:  { b: [...], a: [...] },                             // fallback when a type has too few
  }
Each array is the share of the school's graduates (finishers within 150% of normal time)
finishing on time, one year late and two years late; it sums to 1.

Why: completion risk uses the 150%-of-normal-time graduation rate (6 years for a bachelor's), but
finishers were all assumed to take exactly the normal time. A fifth or sixth year costs another
year of school and pushes every year of degree earnings back.

Source: IPEDS Graduation Rates derived variables (DRVGR), cohort entering fall 2017 for 4-year
schools:
  • GBA4RTT / GBA5RTT / GBA6RTT — bachelor's-seeking cohort, bachelor's within 4 / 5 / 6 years
    (GBA6RTT is the rate College Scorecard reports, our grad_rate)
  • L4GR100 / L4GR150 — less-than-4-year schools, completion within 100% / 150% of normal time
Bachelor's split = [GBA4, GBA5 − GBA4, GBA6 − GBA5] / GBA6; 2-year split = [L4GR100, L4GR150 −
L4GR100] / L4GR150. 150% of a 2-year program is 3 years, so "1 year late" is the most it allows.
Schools with no usable figures (missing, a zero 150% rate, or rates that fall with more time) use
the median split of their type (all types pooled when fewer than 50 schools have data).

Usage:
  python fetch_ipeds_time_to_degree.py [--year 2023] [--data data.js] [--out ttd.js]
                                       [--csv drvgr2023.csv]
"""

import argparse
import csv
import io
import sys
import urllib.request
import zipfile

from scorecard_ids import load_data_schools

URL = "https://nces.ed.gov/ipeds/datacenter/data/DRVGR{year}.zip"
MIN_N = 50


def num(row, key):
    try:
        return float((row.get(key) or "").strip())
    except ValueError:
        return None  # blank or "." (not applicable)


def normalize(xs):
    """Shares that sum exactly to 1 at 3 decimals (the last absorbs rounding)."""
    t = sum(xs)
    r = [round(x / t, 3) for x in xs[:-1]]
    return r + [round(1 - sum(r), 3)]


def bachelor_split(row):
    g4, g5, g6 = (num(row, k) for k in ("GBA4RTT", "GBA5RTT", "GBA6RTT"))
    if None in (g4, g5, g6) or not g6 > 0 or not 0 <= g4 <= g5 <= g6:
        return None
    return normalize([g4, g5 - g4, g6 - g5])


def two_year_split(row):
    l100, l150 = num(row, "L4GR100"), num(row, "L4GR150")
    if None in (l100, l150) or not l150 > 0 or not 0 <= l100 <= l150:
        return None
    return normalize([l100, l150 - l100])


def median_split(splits):
    """Element-wise median, renormalized."""
    def med(xs):
        xs = sorted(xs)
        m = len(xs) // 2
        return xs[m] if len(xs) % 2 else (xs[m - 1] + xs[m]) / 2
    return normalize([med(col) for col in zip(*splits)])


def load_rows(args):
    if args.csv:
        return list(csv.DictReader(open(args.csv, encoding="latin-1")))
    url = URL.format(year=args.year)
    print(f"Downloading {url}", file=sys.stderr)
    with urllib.request.urlopen(url, timeout=120) as r:
        z = zipfile.ZipFile(io.BytesIO(r.read()))
    names = sorted((n for n in z.namelist() if n.lower().endswith(".csv")), key=lambda n: "_rv" not in n.lower())
    return list(csv.DictReader(io.StringIO(z.read(names[0]).decode("latin-1"))))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--year", default="2023", help="IPEDS DRVGR year, e.g. 2023 (fall 2017 bachelor's cohort)")
    ap.add_argument("--data", default="data.js")
    ap.add_argument("--out", default="ttd.js")
    ap.add_argument("--csv", help="use an already-downloaded drvgrYYYY.csv instead of downloading")
    args = ap.parse_args()

    rows = {r["UNITID"].strip(): {k.strip(): v for k, v in r.items()} for r in load_rows(args)}
    schools = load_data_schools(args.data)
    out, by_type = {}, {}
    for s in schools:
        row = rows.get(str(s["unitid"])) if s["unitid"] else None
        if not row:
            continue
        b, a = bachelor_split(row), two_year_split(row)
        t = by_type.setdefault(s["type"], {"b": [], "a": []})
        if b:
            t["b"].append(b)
        if a:
            t["a"].append(a)
        if b or a:
            out[s["id"]] = b or a  # a school reports one or the other

    pooled = {k: median_split([x for t in by_type.values() for x in t[k]]) for k in ("b", "a")}
    median = {}
    for name in sorted(by_type):
        t = by_type[name]
        median[name] = {k: median_split(t[k]) if len(t[k]) >= MIN_N else pooled[k] for k in ("b", "a")}
        print(f"  {name}: bachelor's n={len(t['b'])} {median[name]['b']}, 2-year n={len(t['a'])} {median[name]['a']}",
              file=sys.stderr)
    print(f"{len(schools)} data.js schools; own split for {len(out)}, type median for the rest", file=sys.stderr)

    fmt = lambda xs: "[" + ",".join(f"{x:g}" for x in xs) + "]"
    with open(args.out, "w", encoding="utf-8", newline="") as f:
        f.write("// ttd.js — Share of each school's graduates finishing on time, 1 year late, 2 years late.\n")
        f.write(f"// IPEDS Graduation Rates (DRVGR{args.year}): bachelor's within 4/5/6 years; 2-year schools within\n")
        f.write("// 100%/150% of normal time. Auto-generated by fetch_ipeds_time_to_degree.py — do not edit by hand.\n")
        f.write("window.ROI_TTD = {\n")
        f.write(f"  pooled: {{ b: {fmt(pooled['b'])}, a: {fmt(pooled['a'])} }},\n")
        f.write("  median: {\n")
        f.write(",\n".join(f'    "{n}": {{ b: {fmt(m["b"])}, a: {fmt(m["a"])} }}' for n, m in median.items()))
        f.write("\n  },\n  schools: {\n")
        f.write(",\n".join(f'    "{k}":{fmt(v)}' for k, v in sorted(out.items())))
        f.write("\n  },\n};\n")
    print(f"Wrote {args.out}", file=sys.stderr)


if __name__ == "__main__":
    main()
