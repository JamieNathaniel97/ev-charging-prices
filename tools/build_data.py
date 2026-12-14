"""Fetch every usable feed, normalise to the app schema, and write data/build/.

Output
  data/build/manifest.json          feeds, counts, tile index, generation time
  data/build/tiles/<lat>_<lon>.json  sites in each 1x1 degree tile (lat/lon = floor)
  data/build/tariffs/<feed>.json     {tariff_id: profile} (see ocpi_tariff.py)
  data/build/cards.json              copy of data/network_cards.json (fallback prices)
  data/history/<feed>.json           price change log + daily min/median (history.py)

Site record (short keys keep the files small):
  i  id "feed:location_id"     f  feed id         n  name          a  address, city
  pc postcode                  la/lo  lat, lon    op operator      pk parking type
  c  connector groups: [{s: standard, kw, n: count, t: tariff id or null, ta: [alt tariff ids], bad: n faulty}]
  dup ids of the same site in other feeds, dropped by dedupe() (optional)
  est 1 = price is a network-card estimate (Open Charge Map locations, see ocm.py); nw card slug; uc OCM cost text

Feeds that fail keep their previous output (last good data) and are marked stale in the manifest.
Only feeds with public_ok = true are written (the repo is public).

Usage: python tools/build_data.py [feed_id ...]
"""
from __future__ import annotations

import datetime as dt
import difflib
import json
import math
import os
import re
import shutil
import sys
import time
import tomllib
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from ocpi_tariff import headline_p_kwh, profile  # noqa: E402
from probe_feeds import http_get, items_of, next_link, num, with_params  # noqa: E402
import history  # noqa: E402
import ocm  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "build"
HISTORY = ROOT / "data" / "history"  # price change log per feed (see history.py)
CACHE = ROOT / "data" / "build" / "_feeds"  # per-feed normalised output, merged into tiles
REGISTRY = ROOT / "feeds" / "registry.toml"
PAUSE = 0.6
MAX_PAGES = 400

STANDARDS = {  # OCPI connector standard -> app label
    "IEC_62196_T2": "Type 2", "IEC_62196_T2_COMBO": "CCS", "CHADEMO": "CHAdeMO",
    "DOMESTIC_G": "3-pin", "IEC_62196_T1": "Type 1", "IEC_62196_T1_COMBO": "CCS1", "TESLA_S": "Tesla",
}
GOOD = {"AVAILABLE", "CHARGING", "RESERVED", "BLOCKED", "WORKING"}
BAD = {"OUTOFORDER", "INOPERATIVE", "FAULTED"}


def in_gb(lat: float, lon: float) -> bool:
    if not (49.8 <= lat <= 60.95 and -8.7 <= lon <= 1.9):
        return False
    if 54.0 <= lat <= 55.3 and lon < -5.43:  # Northern Ireland (out of scope)
        return False
    if 54.04 <= lat <= 54.42 and -4.85 <= lon <= -4.3:  # Isle of Man
        return False
    return True


def connector_kw(con: dict) -> float | None:
    p = num(con.get("max_electric_power"))
    if p:
        return round(p / 1000, 1)
    v, i = num(con.get("max_voltage")), num(con.get("max_amperage"))
    if v and i:
        three = con.get("power_type") == "AC_3_PHASE"
        return round(v * i * ((3 if v < 300 else 1.732) if three else 1) / 1000, 1)
    return None


# ----------------------------------------------------------------------------- fetching

def http_get_retry(url: str, feed: dict) -> dict:
    """GET with backoff for rate limiting (403/429) and server errors.

    feed["min_interval"] (seconds) is the operator's minimum gap between requests (GRIDSERVE: 30);
    retries never come sooner than that.
    """
    res = {}
    floor = feed.get("min_interval") or 0
    for wait in (0, 15, 45, 90):
        if wait:
            wait = max(wait, floor)
            print(f"[{res.get('status')} retry in {wait}s]", end=" ", flush=True)
            time.sleep(wait)
        res = http_get(url, feed)
        if res["status"] not in (403, 429, 500, 502, 503, 504) and res["status"] is not None:
            return res
    return res

def camel_to_snake(obj):
    """Recursively convert camelCase keys to snake_case (Osprey publishes OCPI-like camelCase tariffs)."""
    if isinstance(obj, list):
        return [camel_to_snake(x) for x in obj]
    if isinstance(obj, dict):
        return {re.sub(r"(?<=[a-z0-9])([A-Z])", r"_\1", k).lower(): camel_to_snake(v) for k, v in obj.items()}
    return obj


def fetch_bundle(feed: dict) -> tuple[list, list]:
    """One request returning {locations: [...], tariffs: [...]} (Osprey). Returns (locations, raw tariffs)."""
    res = http_get_retry(feed["locations_url"], feed)
    if res["status"] != 200:
        raise RuntimeError(res["error"] or f"HTTP {res['status']}")
    body = res["body"]
    tariffs = body.get("tariffs") if isinstance(body, dict) else None
    return items_of(body), tariffs if isinstance(tariffs, list) else []


def parse_tariffs(raw: list, camel: bool = False) -> tuple[dict, int]:
    """OCPI tariff objects -> {id: profile}. Unknown shapes are skipped, never fatal. Returns (profiles, skipped)."""
    out, skipped = {}, 0
    for t in raw:
        if camel:
            t = camel_to_snake(t)
        try:
            p = profile(t) if isinstance(t, dict) and isinstance(t.get("elements"), list) else None
        except Exception:  # noqa: BLE001 - a tariff in an unexpected format must not sink the feed
            p = None
        if p is not None and t.get("id"):
            out[str(t["id"])] = p
        else:
            skipped += 1
    return out, skipped


def fetch_all(url: str, feed: dict, kind: str) -> list:
    paging, size = feed["paging"], feed.get("page_size") or 50
    if kind == "tariffs" and paging == "offset":
        size = max(size, 100)
    items: list = []
    if paging == "none":
        res = http_get_retry(url, feed)
        if res["status"] != 200:
            raise RuntimeError(res["error"] or f"HTTP {res['status']}")
        return items_of(res["body"])
    if paging == "monta":
        cursor = None
        for _ in range(MAX_PAGES):
            u = with_params(url, per_page=size, **({"after": cursor} if cursor else {}))
            res = http_get_retry(u, feed)
            if res["status"] != 200:
                raise RuntimeError(res["error"] or f"HTTP {res['status']}")
            items += items_of(res["body"])
            pag = ((res["body"] or {}).get("meta") or {}).get("pagination") or {}
            if not pag.get("has_more"):
                break
            cursor = pag.get("after")
            time.sleep(feed.get("pause", PAUSE))
        return items
    # offset paging: trust X-Total-Count, fall back to Link header
    offset, u = 0, with_params(url, limit=size, offset=0)
    for _ in range(MAX_PAGES):
        res = http_get_retry(u, feed)
        if res["status"] != 200:
            raise RuntimeError(res["error"] or f"HTTP {res['status']}")
        page = items_of(res["body"])
        items += page
        total = num(res["headers"].get("x-total-count"))
        if not page:
            break
        if total:
            if len(items) >= total:
                break
            offset = len(items)
            u = with_params(url, limit=size, offset=offset)
        else:
            u = next_link(res["headers"])
            if not u:
                break
        time.sleep(feed.get("pause", PAUSE))
    return items


# ----------------------------------------------------------------------------- normalising

def normalise(feed: dict, locations: list, tariffs: dict) -> list:
    sites = []
    for loc in locations:
        if loc.get("publish") is False:
            continue
        c = loc.get("coordinates") or {}
        lat, lon = num(c.get("latitude")), num(c.get("longitude"))
        if lat is None or lon is None or not in_gb(lat, lon):
            continue
        groups: dict = {}
        for evse in loc.get("evses") or []:
            status = (evse.get("status") or "UNKNOWN").upper()
            if status == "REMOVED":
                continue
            for con in evse.get("connectors") or []:
                std = STANDARDS.get(con.get("standard"), con.get("standard") or "?")
                kw = connector_kw(con)
                ids = [str(t) for t in (con.get("tariff_ids") or con.get("tariffIds") or []) if str(t) in tariffs]
                # prefer an ad-hoc (contactless / no account) tariff for the headline price
                ids.sort(key=lambda t: tariffs[t].get("type") != "AD_HOC_PAYMENT")
                key = (std, kw, ids[0] if ids else None)
                g = groups.setdefault(key, {"s": std, "kw": kw, "n": 0, "t": key[2], "ta": set(), "bad": 0})
                g["n"] += 1
                g["ta"].update(ids[1:])
                if status in BAD:
                    g["bad"] += 1
        if not groups:
            continue
        cons = []
        for g in groups.values():
            g["ta"] = sorted(g["ta"])
            cons.append({k: v for k, v in g.items() if v not in ([], 0, None) or k in ("n", "t")})
        cons.sort(key=lambda g: -(g.get("kw") or 0))
        op = ((loc.get("operator") or {}).get("name") or (loc.get("owner") or {}).get("name")
              or (loc.get("suboperator") or {}).get("name") or feed["name"])
        addr = ", ".join(x for x in (loc.get("address"), loc.get("city")) if x)
        site = {
            "i": f"{feed['id']}:{loc.get('id')}", "f": feed["id"], "n": (loc.get("name") or addr or "Charger").strip(),
            "a": addr, "pc": loc.get("postal_code"), "la": round(lat, 5), "lo": round(lon, 5),
            "op": op, "pk": loc.get("parking_type"), "c": cons,
        }
        sites.append({k: v for k, v in site.items() if v})
    return sites


def build_ocm(feed: dict) -> tuple[list, list, dict]:
    """Open Charge Map: locations for networks without a feed, priced from the network cards."""
    cards = json.loads((ROOT / "data" / "network_cards.json").read_text(encoding="utf-8"))["networks"]

    def get(url):
        res = http_get_retry(url, feed)
        if res["status"] != 200:
            raise RuntimeError(res["error"] or f"HTTP {res['status']}")
        return res["body"]

    res = ocm.build(feed, cards, get, in_gb)
    return [None] * res["locations_fetched"], res["sites"], res["tariffs"]


def build_feed(feed: dict) -> dict:
    t0 = time.monotonic()
    tariffs: dict = {}
    skipped = 0
    if feed.get("platform") == "ocm":
        locations, sites, tariffs = build_ocm(feed)
    elif feed.get("paging") == "bundle":  # Osprey: one object with locations[] and (non-OCPI) tariffs[]
        locations, raw = fetch_bundle(feed)
        tariffs, skipped = parse_tariffs(raw, camel=True)
    else:
        if feed.get("tariffs_url"):
            tariffs, skipped = parse_tariffs(fetch_all(feed["tariffs_url"], feed, "tariffs"))
        locations = fetch_all(feed["locations_url"], feed, "locations")
    if feed.get("platform") != "ocm":
        sites = normalise(feed, locations, tariffs)
    used = {g["t"] for s in sites for g in s["c"] if g.get("t")} | {t for s in sites for g in s["c"] for t in g.get("ta", [])}
    tariffs = {k: v for k, v in tariffs.items() if k in used}
    priced = sum(1 for s in sites if any(g.get("t") for g in s["c"]))
    prices = [headline_p_kwh(tariffs[g["t"]]) for s in sites for g in s["c"] if g.get("t")]
    prices = [p for p in prices if p is not None]
    return {
        "sites": sites, "tariffs": tariffs,
        "stats": {"locations_fetched": len(locations), "sites": len(sites), "sites_priced": priced,
                  "tariffs": len(tariffs), **({"tariffs_skipped": skipped} if skipped else {}), "p_kwh_min": min(prices) if prices else None,
                  "p_kwh_max": max(prices) if prices else None, "seconds": round(time.monotonic() - t0)},
    }


# ----------------------------------------------------------------------------- dedupe

DUP_METRES = 30
_OP_NOISE = re.compile(r"\b(ltd|limited|plc|aps|uk|gb|the|charging|charge|network|networks|ev|electric|"
                       r"recharge|energy|group|services|hospitality|point|points)\b")
_NAME_NOISE = re.compile(r"\b(ev|charging|charger|chargers|charge|point|points|station|hub|car ?park|the|and|"
                         r"rapid|ultra|fast)\b")


def _norm(text: str | None, noise: re.Pattern) -> str:
    t = re.sub(r"[^a-z0-9 ]+", " ", (text or "").lower().replace("&", " and "))
    return " ".join(noise.sub(" ", t).split())


def norm_operator(op: str | None) -> str:
    return _norm(op, _OP_NOISE).replace(" ", "")


def similar_name(a: dict, b: dict) -> bool:
    """Loose name match: same postcode, one name containing the other, shared words, or close spelling."""
    pa, pb = (a.get("pc") or "").replace(" ", "").upper(), (b.get("pc") or "").replace(" ", "").upper()
    if pa and pa == pb:
        return True
    na, nb = _norm(a.get("n"), _NAME_NOISE), _norm(b.get("n"), _NAME_NOISE)
    if not na or not nb:
        return False
    if na in nb or nb in na:
        return True
    ta, tb = set(na.split()), set(nb.split())
    if len(ta & tb) / len(ta | tb) >= 0.5:
        return True
    return difflib.SequenceMatcher(None, na, nb).ratio() >= 0.75


def same_operator(a: dict, b: dict) -> bool:
    oa, ob = norm_operator(a.get("op")), norm_operator(b.get("op"))
    return bool(oa) and bool(ob) and (oa == ob or (min(len(oa), len(ob)) >= 4 and (oa in ob or ob in oa)))


def metres(a: dict, b: dict) -> float:
    rad = math.pi / 180
    x = (b["lo"] - a["lo"]) * rad * math.cos((a["la"] + b["la"]) / 2 * rad)
    y = (b["la"] - a["la"]) * rad
    return 6371000 * math.hypot(x, y)


def site_rank(s: dict, platforms: set) -> tuple:
    """Higher is better: has prices, then richer record, then a direct operator feed over a platform."""
    priced = sum(g["n"] for g in s["c"] if g.get("t"))
    est = bool(s.get("est"))  # Open Charge Map + network card: always below a real feed record
    return (priced > 0 and not est, not est, priced > 0, priced, sum(g["n"] for g in s["c"]), len(s), s["f"] not in platforms, s["i"])


def dedupe(sites: list, platforms: set = frozenset(), metres_max: float = DUP_METRES) -> tuple[list, int]:
    """Drop the same physical site published by two feeds (e.g. Monta re-publishing Urban Fox).

    Sites are visited best first (see site_rank). Each one is absorbed into the nearest already-kept
    site from a different feed that is within metres_max and shares its operator or has a similar name;
    otherwise it is kept. Sites from the same feed are never merged, and matching is not chained, so
    two neighbouring sites can't collapse into one through a third. Kept sites list the ids they
    absorbed in "dup". Returns (kept sites, number dropped).
    """
    cell = metres_max / 111000 * 1.5  # grid cell in degrees, a little bigger than the match radius
    grid = defaultdict(list)
    kept: list = []
    dropped = 0
    for s in sorted(sites, key=lambda s: site_rank(s, platforms), reverse=True):
        gy, gx = math.floor(s["la"] / cell), math.floor(s["lo"] / cell)
        best, best_d = None, None
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                for k in grid.get((gy + dy, gx + dx), ()):
                    if k["f"] == s["f"]:
                        continue
                    d = metres(k, s)
                    if d <= metres_max and (best_d is None or d < best_d) and (same_operator(k, s) or similar_name(k, s)):
                        best, best_d = k, d
        if best is not None:
            best.setdefault("dup", []).append(s["i"])
            dropped += 1
            continue
        s = dict(s)
        kept.append(s)
        grid[(gy, gx)].append(s)
    for s in kept:
        if "dup" in s:
            s["dup"].sort()
    kept.sort(key=lambda s: s["i"])
    return kept, dropped


# ----------------------------------------------------------------------------- main

def main(argv: list[str]) -> int:
    feeds = [f for f in tomllib.loads(REGISTRY.read_text(encoding="utf-8"))["feed"]
             if f.get("public_ok") and f.get("build", True)]
    targets = [f for f in feeds if not argv or f["id"] in argv]
    CACHE.mkdir(parents=True, exist_ok=True)
    manifest_path = OUT / "manifest.json"
    old = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.exists() else {}
    feed_meta = {m["id"]: m for m in old.get("feeds", [])}
    now = dt.datetime.now(dt.UTC).isoformat(timespec="seconds")

    for f in targets:
        if f.get("key_env") and not os.environ.get(f["key_env"]):
            print(f"skip {f['id']} (no key)")
            continue
        if f.get("fetch", True) is False:  # frozen: serve the last good data, don't contact the server
            print(f"skip {f['id']} (fetch = false; keeping last good data)")
            if f["id"] in feed_meta:
                feed_meta[f["id"]]["frozen"] = True
            continue
        print(f"build {f['id']:<12}", end=" ", flush=True)
        try:
            res = build_feed(f)
            (CACHE / f"{f['id']}.json").write_text(json.dumps({"sites": res["sites"], "tariffs": res["tariffs"]},
                                                              separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
            feed_meta[f["id"]] = {"id": f["id"], "name": f["name"], "ok": True, "updated": now, "checked": now,
                                  "notes": f.get("notes"), **res["stats"]}
            print(res["stats"])
            if f.get("platform") != "ocm":  # OCM prices are network-card estimates, not feed prices
                try:
                    history.write(HISTORY, f["id"], res["sites"], res["tariffs"], now[:10])
                except Exception as e:  # noqa: BLE001 - history must never fail the build
                    print(f"history {f['id']} failed: {e}")
        except Exception as e:  # keep last good data
            prev = feed_meta.get(f["id"], {"id": f["id"], "name": f["name"], "updated": None})
            prev.update({"ok": False, "checked": now, "error": str(e)[:300]})
            feed_meta[f["id"]] = prev
            print(f"FAILED: {e}")

    # ---- merge all cached feeds into tiles + per-feed tariff files
    if (OUT / "tiles").exists():
        shutil.rmtree(OUT / "tiles")
    (OUT / "tiles").mkdir(parents=True)
    (OUT / "tariffs").mkdir(parents=True, exist_ok=True)
    tiles = defaultdict(list)
    live_ids = {f["id"] for f in feeds}
    platforms = {f["id"] for f in feeds if "platform" in (f.get("name") or "").lower()}
    all_sites = []
    for path in sorted(CACHE.glob("*.json")):
        fid = path.stem
        if fid not in live_ids:
            continue
        data = json.loads(path.read_text(encoding="utf-8"))
        (OUT / "tariffs" / f"{fid}.json").write_text(json.dumps(data.get("tariffs") or {}, separators=(",", ":")), encoding="utf-8")
        all_sites += [{k: v for k, v in s.items() if k != "dup"} for s in data.get("sites") or []]
    all_sites, dropped = dedupe(all_sites, platforms)
    print(f"dedupe: dropped {dropped} duplicate sites")
    for s in all_sites:
        tiles[f"{math.floor(s['la'])}_{math.floor(s['lo'])}"].append(s)
    for key, sites in tiles.items():
        (OUT / "tiles" / f"{key}.json").write_text(json.dumps(sites, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    shutil.copyfile(ROOT / "data" / "network_cards.json", OUT / "cards.json")

    manifest = {
        "generated": now, "tile_deg": 1, "tiles": {k: len(v) for k, v in sorted(tiles.items())},
        "feeds": [feed_meta[f["id"]] for f in feeds if f["id"] in feed_meta],
        "total_sites": sum(len(v) for v in tiles.values()), "duplicates_removed": dropped,
    }
    manifest_path.write_text(json.dumps(manifest, indent=1), encoding="utf-8")
    print(f"\n{manifest['total_sites']} sites in {len(tiles)} tiles")
    return 0 if all(feed_meta.get(f["id"], {}).get("ok", True) for f in targets) else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
