#!/usr/bin/env python3
"""
scorecard_ids.py — Shared helpers for matching data.js schools to College Scorecard by the
federal school ID (UNITID, the Scorecard API's `id` field) instead of by name.

Why: the data scripts used to key everything by a slug of the school's *current* Scorecard name,
so a renamed school (e.g. Houston Community College -> Houston City College) silently lost its
earnings / net-price data, and same-slug schools (Penn State branch campuses; same-named schools
in different states) overwrote each other. The UNITID never changes with a rename.

Used by:
  backfill_unitids.py        — one-time/occasional: find each data.js school's UNITID, write it in
  fetch_program_earnings.py  — fetch earnings for data.js schools by UNITID
  fetch_income_brackets.py   — fetch net price by income bracket for data.js schools by UNITID
"""

import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

BASE_URL = "https://api.data.gov/ed/collegescorecard/v1/schools"

# One data.js school entry header: { id:"...", [unitid:NNN, ]name:"...", short:"...", type:"...", city:"..."
ENTRY_RE = re.compile(
    r'\{ id:"(?P<id>[^"]+)", (?:unitid:(?P<unitid>\d+), )?name:"(?P<name>(?:[^"\\]|\\.)*)", '
    r'short:"(?:[^"\\]|\\.)*", type:"(?P<type>[^"]*)", city:"(?P<city>[^"]*)"'
)


def slugify(name):
    s = re.sub(r"[^a-z0-9]+", "-", name.lower())
    return s.strip("-")[:40]


def load_data_schools(path="data.js"):
    """Return [{id, unitid (int|None), name, city, state}] for every school entry in data.js."""
    src = open(path, encoding="utf-8").read()
    out = []
    for m in ENTRY_RE.finditer(src):
        city, _, state = m.group("city").rpartition(", ")
        out.append({
            "id": m.group("id"),
            "unitid": int(m.group("unitid")) if m.group("unitid") else None,
            "name": m.group("name").replace('\\"', '"'),
            "type": m.group("type"),
            "city": city or m.group("city"),
            "state": state if len(state) == 2 else "",
        })
    return out


def api_get(key, params, timeout=60):
    """GET the Scorecard API with retries; returns parsed JSON or None."""
    url = BASE_URL + "?" + urllib.parse.urlencode({**params, "api_key": key})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(url, timeout=timeout) as r:
                return json.loads(r.read())
        except urllib.error.HTTPError as e:
            if e.code == 429:
                print("  Rate limited, waiting 5s…", file=sys.stderr)
                time.sleep(5)
                continue
            body = e.read().decode("utf-8", errors="replace")[:300]
            print(f"HTTP {e.code}: {body}", file=sys.stderr)
            return None
        except Exception as e:  # network hiccup
            print(f"Request error: {e}", file=sys.stderr)
            time.sleep(2 * (attempt + 1))
    return None


def fetch_by_ids(key, unitids, fields, batch=100):
    """Yield API result rows for the given UNITIDs (comma-separated `id` filter, in batches).
    Includes closed schools — no operating filter — so historical data is kept."""
    ids = sorted(set(unitids))
    for i in range(0, len(ids), batch):
        chunk = ids[i:i + batch]
        data = api_get(key, {"id": ",".join(map(str, chunk)), "fields": fields, "per_page": batch})
        if data is None:
            print(f"  batch {i // batch + 1}: failed", file=sys.stderr)
            continue
        rows = data.get("results", [])
        print(f"  batch {i // batch + 1}/{(len(ids) + batch - 1) // batch}: {len(rows)} schools", file=sys.stderr)
        yield from rows
        time.sleep(0.1)


def read_js_object(path, var):
    """Read `window.VAR = {...};` from a generated .js file into a dict (None if missing).
    Converts the JS object literal (unquoted keys, null) to JSON."""
    try:
        src = open(path, encoding="utf-8").read()
    except FileNotFoundError:
        return None
    body = src[src.index("window." + var):]
    body = body[body.index("{"):body.rindex("}") + 1]
    body = re.sub(r"//[^\n]*", "", body)
    body = re.sub(r'([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:', r'\1"\2":', body)
    body = re.sub(r",(\s*[}\]])", r"\1", body)
    return json.loads(body)
