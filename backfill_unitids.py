#!/usr/bin/env python3
"""
backfill_unitids.py — Add each data.js school's College Scorecard ID (UNITID) to data.js, and
pick up names of schools Scorecard has since renamed.

Matching, per data.js school (within its state):
  1. exact   — the data.js id equals the slug of a Scorecard name (how data.js ids were made)
               or the names match exactly; ties broken by city
  2. renamed — a same-city school whose distinctive words overlap the old name AND that passes
               independent checks (name similarity alone picked University of Houston for
               Houston Community College):
                 • ownership agrees with the data.js type (public vs. private)
                 • earnings fingerprint: where earnings.js has data under both the old slug and
                   the candidate's current-name slug, the figures must be identical (Scorecard
                   publishes the same numbers under the new name) — a mismatch rules it out
                 • with no fingerprint data, only an exact distinctive-word match is accepted
  3. unmatched — reported for review, left without a unitid (the app then keeps its old data)

Writes `unitid:NNN, ` after each matched entry's id. For "renamed" matches on auto-generated
entries (id == slug of the old name), the display name is updated to Scorecard's current name;
hand-curated names are never changed. ids stay the same, so nothing else in the app changes.

Usage:
  python backfill_unitids.py --key YOUR_API_KEY            # dry run: report only
  python backfill_unitids.py --key YOUR_API_KEY --write    # update data.js
"""

import argparse
import json
import re
import sys
from collections import defaultdict

import os

from scorecard_ids import ENTRY_RE, api_get, load_data_schools, read_js_object, slugify

STATES = [
    "AL","AK","AZ","AR","CA","CO","CT","DE","DC","FL","GA","HI","ID","IL","IN",
    "IA","KS","KY","LA","ME","MD","MA","MI","MN","MS","MO","MT","NE","NV","NH",
    "NJ","NM","NY","NC","ND","OH","OK","OR","PA","RI","SC","SD","TN","TX","UT",
    "VT","VA","WA","WV","WI","WY",
]
GENERIC = {"college", "university", "community", "the", "of", "and", "at", "in", "campus", "main",
           "institute", "school", "state", "inc", "llc", "center", "technical", "career"}


def words(name):
    return {w for w in re.findall(r"[a-z0-9]+", name.lower()) if w not in GENERIC}


def norm(name):
    return " ".join(re.findall(r"[a-z0-9]+", name.lower()))


# Known mappings that can't be inferred from names (documented elsewhere in the repo).
MANUAL = {
    # Scorecard consolidated ASU's Tempe campus as "Arizona State University Campus Immersion"
    # (see the manual alias note at the top of income.js).
    "arizona-state-university-tempe": 104151,
}

FIELDS = "id,school.name,school.city,school.state,school.operating,school.ownership"


def fetch_all(key, cache=None):
    """Every Scorecard school (operating or closed): id, name, city, state, operating, ownership.
    With `cache`, reuses a previous download saved at that path."""
    if cache and os.path.exists(cache):
        return json.load(open(cache, encoding="utf-8"))
    rows = []
    for st in STATES:
        page = 0
        while True:
            data = api_get(key, {"school.state": st, "per_page": 100, "page": page, "fields": FIELDS})
            if not data:
                break
            batch = data.get("results", [])
            rows += batch
            total = data.get("metadata", {}).get("total", 0)
            if not batch or (page + 1) * 100 >= total:
                break
            page += 1
        print(f"  {st}: {len(rows)} schools so far", file=sys.stderr)
    if cache:
        json.dump(rows, open(cache, "w", encoding="utf-8"))
    return rows


def ownership_ok(data_type, ownership):
    """data.js type vs Scorecard ownership (1 public, 2 private nonprofit, 3 for-profit)."""
    if ownership is None:
        return True
    return (ownership == 1) == data_type.startswith("Public")


def fingerprint(earnings, old_id, new_name):
    """Compare earnings.js under the old slug vs. the candidate's current-name slug.
    Returns True (identical figures), False (conflicting figures) or None (no data to compare)."""
    a, b = earnings.get(old_id) or {}, earnings.get(slugify(new_name)) or {}
    common = [p for p in a if p in b and a[p].get("sal2yr") and b[p].get("sal2yr")]
    if not common:
        return None
    same = sum(1 for p in common if a[p]["sal2yr"] == b[p]["sal2yr"])
    return same >= max(1, len(common) / 2)  # multi-code programs changed with the weighting fix


def match(schools, sc_rows, earnings):
    by_state = defaultdict(list)
    for r in sc_rows:
        by_state[r["school.state"]].append(r)
    results = []
    by_id = {r["id"]: r for r in sc_rows}
    for s in schools:
        if s["id"] in MANUAL and MANUAL[s["id"]] in by_id:
            results.append((s, by_id[MANUAL[s["id"]]], "manual"))
            continue
        cands = by_state.get(s["state"], [])
        same_city = lambda r: (r.get("school.city") or "").lower() == s["city"].lower()
        exact = [r for r in cands if slugify(r["school.name"]) == s["id"] or norm(r["school.name"]) == norm(s["name"])]
        if len(exact) > 1:
            exact = [r for r in exact if same_city(r)] or exact
        if len(exact) > 1:
            exact = [r for r in exact if ownership_ok(s["type"], r.get("school.ownership"))] or exact
        if len(exact) > 1:
            # Main campus (6-digit UNITID) vs. branch campuses (8-digit, main ID + 2 digits).
            mains = [r for r in exact if r["id"] < 1_000_000]
            if len(mains) == 1 and all(r is mains[0] or r["id"] // 100 == mains[0]["id"] for r in exact):
                exact = mains
        if len(exact) == 1:
            results.append((s, exact[0], "exact"))
            continue
        if len(exact) > 1:
            results.append((s, None, f"ambiguous ({len(exact)} exact matches: "
                                     + ", ".join(f"{r['school.name']} [{r['id']}]" for r in exact) + ")"))
            continue
        w = words(s["name"])
        accepted, rejected = [], []
        for r in cands:
            if not same_city(r) or not w:
                continue
            rw = words(r["school.name"])
            score = len(w & rw) / len(w | rw) if rw else 0
            if score < 0.5:
                continue
            if not ownership_ok(s["type"], r.get("school.ownership")):
                rejected.append(f"{r['school.name']} (ownership)")
                continue
            fp = fingerprint(earnings, s["id"], r["school.name"])
            if fp is False:
                rejected.append(f"{r['school.name']} (earnings differ)")
            elif fp is True:
                accepted.append((2.0 + score, r, f"renamed (earnings match, words {score:.2f})"))
            elif score == 1.0:
                accepted.append((score, r, "renamed (same distinctive words, no earnings to compare)"))
            else:
                rejected.append(f"{r['school.name']} (words {score:.2f}, nothing to confirm)")
        accepted.sort(key=lambda t: -t[0])
        if accepted and (len(accepted) == 1 or accepted[0][0] > accepted[1][0]):
            results.append((s, accepted[0][1], accepted[0][2]))
        else:
            why = "; ".join([a[1]["school.name"] + " (tie)" for a in accepted] + rejected) or "no same-city candidate"
            results.append((s, None, f"unmatched — {why}"))

    # A "renamed" match must not claim a school another data.js entry already matches exactly
    # (e.g. an online-campus entry whose figures equal the main campus's): that's a duplicate
    # entry, not a rename.
    exact_ids = {r["id"]: s["id"] for s, r, how in results if r and how in ("exact", "manual")}
    for i, (s, r, how) in enumerate(results):
        if r and how.startswith("renamed") and r["id"] in exact_ids:
            results[i] = (s, None, f"unmatched — {r['school.name']} is already data.js entry {exact_ids[r['id']]}")
    return results


def write_data_js(path, results):
    src = open(path, encoding="utf-8").read()
    by_id = {s["id"]: (s, r, how) for s, r, how in results if r}
    renamed = []

    def repl(m):
        hit = by_id.get(m.group("id"))
        if not hit:
            return m.group(0)
        s, r, how = hit
        text = m.group(0)
        if m.group("unitid"):
            text = text.replace(f'unitid:{m.group("unitid")}, ', "")
        text = text.replace(f'id:"{s["id"]}", ', f'id:"{s["id"]}", unitid:{r["id"]}, ', 1)
        new_name = r["school.name"]
        if how.startswith("renamed") and slugify(s["name"]) == s["id"] and new_name != s["name"]:
            text = text.replace(f'name:"{m.group("name")}"', 'name:' + json.dumps(new_name), 1)
            renamed.append((s["id"], s["name"], new_name))
        return text

    src = ENTRY_RE.sub(repl, src)
    open(path, "w", encoding="utf-8", newline="").write(src)
    return renamed


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--key", required=True)
    ap.add_argument("--data", default="data.js")
    ap.add_argument("--write", action="store_true", help="update data.js (default: dry run)")
    ap.add_argument("--report", default=None, help="optional path for a JSON report")
    ap.add_argument("--cache", default=None, help="save/reuse the Scorecard school list at this path")
    ap.add_argument("--earnings", default="earnings.js", help="earnings file used for fingerprint checks")
    args = ap.parse_args()

    schools = load_data_schools(args.data)
    print(f"data.js schools: {len(schools)}", file=sys.stderr)
    sc = fetch_all(args.key, args.cache)
    results = match(schools, sc, read_js_object(args.earnings, "ROI_EARNINGS") or {})

    kinds = defaultdict(int)
    for _, _, how in results:
        kinds[how.split(" ")[0]] += 1
    print("Match summary:", dict(kinds))
    print("\nRenamed matches:")
    for s, r, how in results:
        if how.startswith("renamed"):
            print(f"  {s['id']}: {s['name']} -> {r['school.name']} [{r['id']}] {how}")
    print("\nNot matched:")
    for s, r, how in results:
        if r is None:
            print(f"  {s['id']} ({s['city']}, {s['state']}): {how}")
    if args.report:
        json.dump([{"id": s["id"], "name": s["name"], "unitid": r and r["id"], "scorecard_name": r and r["school.name"],
                    "how": how} for s, r, how in results], open(args.report, "w", encoding="utf-8"), indent=1)
    if args.write:
        renamed = write_data_js(args.data, results)
        print(f"\nWrote unitids to {args.data}; updated {len(renamed)} renamed display names.")


if __name__ == "__main__":
    main()
