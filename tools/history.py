"""Compact price history per feed (written by the build workflow only):
data/history/<feed>.json holds the log below; data/history/_state/<feed>.json holds the snapshot.

  {"feed": id,
   "changes": [{"d": "2026-12-09", "t": tariff_id, "from": 44, "to": 49},      # a tariff's price changed
               {"d": "2026-12-09", "s": site_id, "from": 44, "to": 52},        # a site moved to another price
               {"d": "2026-12-09", "note": "730 sites changed price"}],        # mass change, summarised
   "daily":   [{"d": "2026-12-09", "min": 12, "med": 45, "n": 1199}],          # priced sites, p/kWh
   "tariffs": {tariff_id: price}, "sites": {site_hash: price}}                  # yesterday's snapshot
A price is the energy p/kWh inc VAT: a number, or [min, max] for time-of-day tariffs.
Only changes are logged (not daily copies). The snapshot keys sites by an 8-hex hash to stay small.
"""
from __future__ import annotations

import hashlib
import json
import statistics
from pathlib import Path

MAX_SITE_CHANGES = 300   # more than this in one day for one feed is summarised in a single note
MAX_CHANGES = 2000       # oldest dropped beyond this
MAX_DAILY = 400


def price_of(p: dict | None):
    if not p or p.get("e") is None:
        return None
    e = p["e"]
    if isinstance(e, list):
        vals = [v for v in e if v is not None]
        if not vals:
            return None
        lo, hi = round(min(vals), 1), round(max(vals), 1)
        return lo if lo == hi else [lo, hi]
    return round(e, 1)


def low(price) -> float | None:
    return price[0] if isinstance(price, list) else price


def site_hash(site_id: str) -> str:
    return hashlib.sha1(site_id.encode()).hexdigest()[:8]


def site_price(site: dict, tariffs: dict):
    """(price, tariff id) of the site's cheapest priced connector group."""
    best = (None, None)
    for g in site.get("c", []):
        pr = price_of(tariffs.get(g.get("t"))) if g.get("t") else None
        if pr is not None and (best[0] is None or low(pr) < low(best[0])):
            best = (pr, g["t"])
    return best


def update(hist: dict | None, feed_id: str, sites: list, tariffs: dict, day: str) -> dict:
    hist = dict(hist or {})
    first = "tariffs" not in hist
    old_t, old_s = hist.get("tariffs") or {}, hist.get("sites") or {}
    changes = list(hist.get("changes") or [])
    new_t = {tid: pr for tid, p in tariffs.items() if (pr := price_of(p)) is not None}
    changed_t = set()
    if not first:
        for tid, pr in sorted(new_t.items()):
            if tid in old_t and old_t[tid] != pr:
                changes.append({"d": day, "t": tid, "from": old_t[tid], "to": pr})
                changed_t.add(tid)
    new_s, site_changes = {}, []
    for s in sites:
        pr, tid = site_price(s, tariffs)
        if pr is None:
            continue
        h = site_hash(s["i"])
        new_s[h] = pr
        if not first and h in old_s and old_s[h] != pr and tid not in changed_t:
            site_changes.append({"d": day, "s": s["i"], "from": old_s[h], "to": pr})
    if len(site_changes) > MAX_SITE_CHANGES:
        changes.append({"d": day, "note": f"{len(site_changes)} sites changed price"})
    else:
        changes += site_changes
    lows = sorted(low(p) for p in new_s.values())
    daily = [x for x in hist.get("daily") or [] if x.get("d") != day]
    if lows:
        daily.append({"d": day, "min": lows[0], "med": round(statistics.median(lows), 1), "n": len(lows)})
    return {"feed": feed_id, "changes": changes[-MAX_CHANGES:], "daily": daily[-MAX_DAILY:],
            "tariffs": new_t, "sites": new_s}


def write(folder: Path, feed_id: str, sites: list, tariffs: dict, day: str) -> dict:
    """Log in <folder>/<feed>.json (small, read by the app); snapshot in <folder>/_state/<feed>.json
    (only rewritten when prices change). One JSON entry per line so git stores small deltas."""
    (folder / "_state").mkdir(parents=True, exist_ok=True)
    log_path, state_path = folder / f"{feed_id}.json", folder / "_state" / f"{feed_id}.json"
    old = {}
    for path in (log_path, state_path):
        try:
            if path.exists():
                old.update(json.loads(path.read_text(encoding="utf-8")))
        except (OSError, ValueError):
            pass
    hist = update(old or None, feed_id, sites, tariffs, day)
    dump = lambda obj: json.dumps(obj, indent=0, separators=(",", ":"), ensure_ascii=False, sort_keys=True) + "\n"
    log_path.write_text(dump({k: hist[k] for k in ("feed", "changes", "daily")}), encoding="utf-8")
    state_path.write_text(dump({k: hist[k] for k in ("tariffs", "sites")}), encoding="utf-8")
    return hist
