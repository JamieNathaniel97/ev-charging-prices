"""Probe every feed in feeds/registry.toml and report what actually works today.

Stdlib only (runs locally and in GitHub Actions without installs).

For each feed:
  * fetch the first page of locations (small page size)
  * fetch ALL tariffs (they are small), capped at MAX_PAGES / MAX_BYTES
  * analyse: counts, GB coverage, connector standards, power, status, tariff linkage,
    currency, VAT, price-component types, ENERGY price range
  * save trimmed fixtures to tests/fixtures/
Writes data/probe/report.json and docs/feeds.md.

Keyed feeds are skipped unless their key_env variable is set.

Usage:  python tools/probe_feeds.py [feed_id ...]
"""
from __future__ import annotations

import base64
import datetime as dt
import json
import os
import statistics
import sys
import time
import tomllib
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
REGISTRY = ROOT / "feeds" / "registry.toml"
FIXTURES = ROOT / "tests" / "fixtures"
REPORT_JSON = ROOT / "data" / "probe" / "report.json"
REPORT_MD = ROOT / "docs" / "feeds.md"

UA = "ev-price-finder-probe/0.1 (+https://github.com/; personal non-commercial)"
TIMEOUT = 60
MAX_BYTES = 15_000_000
MAX_TARIFF_PAGES = 20
PAUSE = 1.5  # seconds between requests to the same feed

GB_BBOX = (49.8, -8.7, 60.95, 1.9)  # lat_min, lon_min, lat_max, lon_max (GB + islands)


# ----------------------------------------------------------------------------- HTTP

def http_get(url: str, feed: dict) -> dict:
    headers = {"User-Agent": UA, "Accept": "application/json"}
    key = os.environ.get(feed.get("key_env", "")) if feed.get("key_env") else None
    auth = feed.get("auth", "none")
    if auth == "token":
        headers["Authorization"] = f"Token {key}"
    elif auth == "bearer":
        headers["Authorization"] = f"Bearer {key}"
    elif auth == "x-api-key":
        headers["x-api-key"] = key or ""
    elif auth == "basic":
        headers["Authorization"] = "Basic " + base64.b64encode((key or "").encode()).decode()

    req = urllib.request.Request(url, headers=headers)
    t0 = time.monotonic()
    out = {"url": url, "status": None, "headers": {}, "bytes": 0, "error": None, "body": None}
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
            raw = r.read(MAX_BYTES + 1)
            out["status"] = r.status
            out["headers"] = {k.lower(): v for k, v in r.headers.items()}
    except urllib.error.HTTPError as e:
        raw = e.read(4096)
        out["status"] = e.code
        out["headers"] = {k.lower(): v for k, v in e.headers.items()}
        out["error"] = f"HTTP {e.code}: {raw[:200].decode('utf-8', 'replace').strip()}"
    except Exception as e:  # timeouts, DNS, TLS
        out["error"] = f"{type(e).__name__}: {e}"
        raw = b""
    out["ms"] = int((time.monotonic() - t0) * 1000)
    out["bytes"] = len(raw)
    if len(raw) > MAX_BYTES:
        out["error"] = f"body larger than {MAX_BYTES} bytes"
        return out
    if out["status"] == 200 and raw:
        try:
            out["body"] = json.loads(raw)
        except json.JSONDecodeError as e:
            out["error"] = f"not JSON: {e}"
    return out


def with_params(url: str, **params) -> str:
    parts = urllib.parse.urlsplit(url)
    q = dict(urllib.parse.parse_qsl(parts.query))
    q.update({k: str(v) for k, v in params.items()})
    return urllib.parse.urlunsplit(parts._replace(query=urllib.parse.urlencode(q)))


def items_of(body) -> list:
    """OCPI envelope {data: [...]}, bare array, or {locations: [...]} (Osprey)."""
    if isinstance(body, list):
        return body
    if isinstance(body, dict):
        for k in ("data", "locations", "items"):
            if isinstance(body.get(k), list):
                return body[k]
    return []


def next_link(headers: dict) -> str | None:
    link = headers.get("link", "")
    for part in link.split(","):
        if 'rel="next"' in part:
            return part[part.find("<") + 1: part.find(">")]
    return None


# ----------------------------------------------------------------------------- analysis

def num(x):
    try:
        return float(x)
    except (TypeError, ValueError):
        return None


def analyse_locations(locs: list) -> dict:
    a = Counter()
    standards, statuses, powers, parking = Counter(), Counter(), [], Counter()
    tariff_ids = set()
    for loc in locs:
        a["locations"] += 1
        c = loc.get("coordinates") or {}
        lat, lon = num(c.get("latitude")), num(c.get("longitude"))
        if lat is not None and lon is not None:
            a["with_coords"] += 1
            if GB_BBOX[0] <= lat <= GB_BBOX[2] and GB_BBOX[1] <= lon <= GB_BBOX[3]:
                a["in_gb"] += 1
        if loc.get("postal_code"):
            a["with_postcode"] += 1
        parking[loc.get("parking_type") or "-"] += 1
        for evse in loc.get("evses") or []:
            a["evses"] += 1
            statuses[evse.get("status") or "-"] += 1
            for con in evse.get("connectors") or []:
                a["connectors"] += 1
                standards[con.get("standard") or "-"] += 1
                p = num(con.get("max_electric_power"))
                if not p:  # derive from V x A (OCPI: 3-phase voltage is line-to-neutral)
                    v, i = num(con.get("max_voltage")), num(con.get("max_amperage"))
                    if v and i:
                        p = v * i * (3 if con.get("power_type") == "AC_3_PHASE" and v < 300 else
                                     1.732 if con.get("power_type") == "AC_3_PHASE" else 1)
                        a["connectors_power_derived"] += 1
                if p:
                    powers.append(round(p / 1000, 1))
                ids = con.get("tariff_ids") or ([con["tariff_id"]] if con.get("tariff_id") else [])
                if ids:
                    a["connectors_with_tariff_ids"] += 1
                    tariff_ids.update(ids)
    return {
        **a,
        "standards": dict(standards.most_common()),
        "statuses": dict(statuses.most_common()),
        "parking_types": dict(parking.most_common()),
        "power_kw": {"min": min(powers), "max": max(powers)} if powers else None,
        "tariff_ids_seen": len(tariff_ids),
        "_tariff_ids": tariff_ids,
    }


def analyse_tariffs(tariffs: list) -> dict:
    currencies, types, comps, restr = Counter(), Counter(), Counter(), Counter()
    energy_prices, vat_values = [], Counter()
    for t in tariffs:
        currencies[t.get("currency") or "-"] += 1
        types[t.get("type") or "-"] += 1
        for el in t.get("elements") or []:
            for k in (el.get("restrictions") or {}):
                restr[k] += 1
            for pc in el.get("price_components") or []:
                comps[pc.get("type") or "-"] += 1
                vat_values["missing" if pc.get("vat") is None else str(pc.get("vat"))] += 1
                if pc.get("type") == "ENERGY" and num(pc.get("price")) is not None:
                    energy_prices.append(num(pc.get("price")))
    return {
        "tariffs": len(tariffs),
        "currencies": dict(currencies),
        "types": dict(types),
        "component_types": dict(comps),
        "vat_values": dict(vat_values),
        "restriction_keys": dict(restr),
        "energy_price": (
            {"min": min(energy_prices), "median": statistics.median(energy_prices), "max": max(energy_prices),
             "n": len(energy_prices)} if energy_prices else None
        ),
        "_ids": {t.get("id") for t in tariffs},
    }


def verdict(r: dict) -> str:
    if r.get("skipped"):
        return "skipped (no key)"
    loc = r.get("locations") or {}
    tar = r.get("tariffs") or {}
    if not loc.get("ok"):
        return "locations failing"
    if tar.get("energy_price"):
        if r.get("tariff_link_pct", 0) >= 80:
            return "usable: locations + priced tariffs, linked"
        return "partial: priced tariffs, weak linkage"
    if tar.get("tariffs"):
        return "partial: tariffs without kWh price"
    return "locations only (no prices)"


# ----------------------------------------------------------------------------- probe

def probe(feed: dict) -> dict:
    r = {"id": feed["id"], "name": feed["name"], "tier": feed["tier"], "platform": feed["platform"],
         "public_ok": feed.get("public_ok", False), "checked_at": dt.datetime.now(dt.UTC).isoformat(timespec="seconds")}
    if feed.get("key_env") and not os.environ.get(feed["key_env"]):
        r["skipped"] = True
        r["verdict"] = verdict(r)
        return r

    # --- locations: first page only
    url = feed["locations_url"]
    if feed["paging"] == "offset":
        url = with_params(url, limit=min(feed["page_size"], 50), offset=0)
    elif feed["paging"] == "monta":
        url = with_params(url, per_page=min(feed["page_size"], 50))
    res = http_get(url, feed)
    locs = items_of(res["body"])
    L = {"ok": res["status"] == 200 and bool(locs), "status": res["status"], "error": res["error"],
         "bytes": res["bytes"], "ms": res["ms"],
         "total_count_header": res["headers"].get("x-total-count"),
         "has_next_link": bool(next_link(res["headers"]))}
    tariff_ids = set()
    embedded_tariffs = []
    if locs:
        an = analyse_locations(locs)
        tariff_ids = an.pop("_tariff_ids")
        L.update(an)
        # Some feeds (Osprey) ship tariffs inside the locations payload
        if isinstance(res["body"], dict) and isinstance(res["body"].get("tariffs"), list):
            embedded_tariffs = res["body"]["tariffs"]
        save_fixture(feed["id"], "locations", locs[:3])
    r["locations"] = L

    # --- tariffs: all pages
    tariffs, T = list(embedded_tariffs), {"ok": False}
    if feed.get("tariffs_url"):
        url = feed["tariffs_url"]
        if feed["paging"] == "offset":
            url = with_params(url, limit=100, offset=0)
        pages, last = 0, None
        while url and pages < MAX_TARIFF_PAGES:
            time.sleep(PAUSE)
            last = http_get(url, feed)
            pages += 1
            page = items_of(last["body"])
            tariffs.extend(page)
            if last["status"] != 200 or not page:
                break
            # Prefer our own offset paging when the server reports a total: some platforms
            # (smartcharging.uk) emit Link headers pointing at a non-existent route.
            total = num(last["headers"].get("x-total-count"))
            if feed["paging"] == "offset" and total:
                url = (with_params(feed["tariffs_url"], limit=100, offset=len(tariffs))
                       if len(tariffs) < total else None)
            else:
                url = next_link(last["headers"])
        T = {"ok": bool(tariffs), "status": last["status"] if last else None,
             "error": last["error"] if last else None, "pages": pages,
             "total_count_header": last["headers"].get("x-total-count") if last else None}
    if tariffs:
        an = analyse_tariffs(tariffs)
        ids = an.pop("_ids")
        T.update(an)
        if tariff_ids:
            r["tariff_link_pct"] = round(100 * len(tariff_ids & ids) / len(tariff_ids))
        save_fixture(feed["id"], "tariffs", tariffs[:10])
    r["tariffs"] = T
    r["verdict"] = verdict(r)
    return r


def save_fixture(feed_id: str, kind: str, data) -> None:
    FIXTURES.mkdir(parents=True, exist_ok=True)
    (FIXTURES / f"{feed_id}_{kind}.json").write_text(json.dumps(data, indent=1, ensure_ascii=False), encoding="utf-8")


# ----------------------------------------------------------------------------- report

def write_markdown(results: list, when: str) -> None:
    lines = [
        "# Feed probe results",
        "",
        f"*Generated by `tools/probe_feeds.py` on {when}. Do not edit by hand. Re-run the script.*",
        "",
        "Locations: first page only. Tariffs: all pages (capped). `link %` = share of connector tariff_ids",
        "on the sampled locations that resolve to a fetched tariff.",
        "",
        "| Feed | Tier | Verdict | Locations (total) | Sample GB % | Statuses | kW range | Tariffs | Currency | VAT given | kWh price range | link % |",
        "|---|---|---|---|---|---|---|---|---|---|---|---|",
    ]
    for r in results:
        L, T = r.get("locations") or {}, r.get("tariffs") or {}
        if r.get("skipped"):
            lines.append(f"| {r['name']} | {r['tier']} | {r['verdict']} | | | | | | | | | |")
            continue
        gb = f"{round(100 * L['in_gb'] / L['locations'])}%" if L.get("locations") else "-"
        stat = ", ".join(f"{k}:{v}" for k, v in list((L.get("statuses") or {}).items())[:3]) or "-"
        kw = f"{L['power_kw']['min']:g}–{L['power_kw']['max']:g}" if L.get("power_kw") else "-"
        ep = T.get("energy_price")
        price = f"{ep['min']:g}–{ep['max']:g} (med {ep['median']:g})" if ep else "-"
        vat = T.get("vat_values") or {}
        vat_s = "-" if not vat else ("no" if set(vat) == {"missing"} else "yes" if "missing" not in vat else "partly")
        err = L.get("error") or ""
        total = L.get("total_count_header") or L.get("locations") or "-"
        lines.append(
            f"| {r['name']} | {r['tier']} | {r['verdict']}{(' — ' + err[:60]) if err else ''} | {total} | {gb} | {stat} | {kw} | "
            f"{T.get('tariffs', '-')} | {', '.join(T.get('currencies', {})) or '-'} | {vat_s} | {price} | {r.get('tariff_link_pct', '-')} |"
        )
    lines += ["", "Full details: `data/probe/report.json`. Samples: `tests/fixtures/`.", ""]
    REPORT_MD.parent.mkdir(parents=True, exist_ok=True)
    REPORT_MD.write_text("\n".join(lines), encoding="utf-8")


def main(argv: list[str]) -> int:
    feeds = tomllib.loads(REGISTRY.read_text(encoding="utf-8"))["feed"]
    if argv:
        feeds = [f for f in feeds if f["id"] in argv]
    results = []
    for f in feeds:
        print(f"probing {f['id']:<12}", end=" ", flush=True)
        r = probe(f)
        print(r["verdict"])
        results.append(r)
        time.sleep(PAUSE)

    when = dt.datetime.now(dt.UTC).strftime("%Y-%m-%d %H:%M UTC")
    if argv and REPORT_JSON.exists():  # partial run: merge into previous report
        prev = {r["id"]: r for r in json.loads(REPORT_JSON.read_text(encoding="utf-8"))["results"]}
        prev.update({r["id"]: r for r in results})
        order = [f["id"] for f in tomllib.loads(REGISTRY.read_text(encoding="utf-8"))["feed"]]
        results = [prev[i] for i in order if i in prev]
    REPORT_JSON.parent.mkdir(parents=True, exist_ok=True)
    REPORT_JSON.write_text(json.dumps({"generated": when, "results": results}, indent=1, default=list), encoding="utf-8")
    write_markdown(results, when)
    print(f"\nwrote {REPORT_MD.relative_to(ROOT)} and {REPORT_JSON.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
