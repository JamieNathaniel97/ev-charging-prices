"""Open Charge Map (OCM) adapter: locations for networks with no open-data feed, priced from our
network cards (data/network_cards.json) as *estimates*.

UNTESTED AGAINST THE LIVE API (no key yet). Written to the documented v3 response shape
(https://openchargemap.org/site/develop/api) and tested with hand-written fixtures.

  GET /v3/referencedata/                 -> {"Operators": [{"ID", "Title"}], ...}
  GET /v3/poi/?countrycode=GB&operatorid=1,2&compact=true&verbose=false&maxresults=N
      -> [{"ID", "StatusTypeID", "OperatorID", "UsageCost",
           "AddressInfo": {"Title", "AddressLine1", "Town", "Postcode", "Latitude", "Longitude"},
           "Connections": [{"ConnectionTypeID", "PowerKW", "Quantity", "StatusTypeID", "CurrentTypeID"}]}]
The key goes in the X-API-Key header (registry auth = "x-api-key", key_env = "KEY_OCM").
OCM data is CC BY 4.0: the app credits it in the Data tab.

Site records use the normal schema plus: est = 1 (price is a network-card estimate), nw = card slug,
uc = OCM's free-text usage cost (unverified). Connector groups point at tariff id "card:<slug>".
"""
from __future__ import annotations

import re
import time

BASE = "https://api.openchargemap.io/v3/"

# network card slug -> regex on the OCM operator title
NETWORKS = {
    "tesla": r"^tesla",
    "instavolt": r"instavolt",
    "pod": r"pod ?point|pod energy",
    "mer": r"^mer\b",
    "connectedkerb": r"connected ?kerb",
    "bev": r"\bbe\.? ?ev\b",
    "applegreen": r"applegreen",
    "mfg": r"\bmfg\b|motor fuel",
    "eon": r"^e\.?on\b",
}

CONNECTION_TYPES = {  # OCM ConnectionTypeID -> app label
    25: "Type 2", 1036: "Type 2", 33: "CCS", 2: "CHAdeMO", 3: "3-pin", 1: "Type 1", 32: "CCS1",
    27: "Tesla", 30: "Tesla", 8: "Tesla",
}
DC_LABELS = {"CCS", "CHAdeMO", "CCS1", "Tesla"}
GONE = {150, 200, 210}       # planned, removed (decommissioned), removed (duplicate)
BAD = {30, 100}               # temporarily unavailable, not operational
RAPID_KW = 40                 # "rapid" cards only price connectors at least this fast


def card_profile(card: dict) -> dict | None:
    """Flat price profile (pence inc VAT) from a network card, flagged as an estimate; None if no price."""
    p = card.get("adhoc_contactless_p_kwh")
    if p is None:
        rates = [r.get("p_kwh") for r in card.get("app_rates") or [] if r.get("p_kwh") is not None]
        p = max(rates) if rates else None  # the dearest published rate, to stay on the safe side
    if p is None:
        return None
    return {"e": float(p), "type": "AD_HOC_PAYMENT", "flags": ["estimate"]}


def match_operators(operators: list, slugs) -> dict:
    """{ocm operator id: card slug} for the networks we want."""
    out = {}
    for op in operators or []:
        title = (op.get("Title") or "").lower()
        for slug in slugs:
            if slug in NETWORKS and re.search(NETWORKS[slug], title):
                out[op.get("ID")] = slug
                break
    return out


def normalise(pois: list, op_slugs: dict, cards: dict, in_gb) -> list:
    sites = []
    for poi in pois or []:
        if poi.get("StatusTypeID") in GONE:
            continue
        a = poi.get("AddressInfo") or {}
        lat, lon = a.get("Latitude"), a.get("Longitude")
        if not isinstance(lat, (int, float)) or not isinstance(lon, (int, float)) or not in_gb(lat, lon):
            continue
        slug = op_slugs.get(poi.get("OperatorID"))
        card = cards.get(slug)
        if not card:
            continue
        rapid_only = card.get("speed") == "rapid"
        tid = f"card:{slug}" if card_profile(card) else None
        groups: dict = {}
        for con in poi.get("Connections") or []:
            if con.get("StatusTypeID") in GONE:
                continue
            ct = con.get("ConnectionTypeID")
            label = CONNECTION_TYPES.get(ct) or ((con.get("ConnectionType") or {}).get("Title")) or "?"
            kw = con.get("PowerKW")
            kw = round(float(kw), 1) if isinstance(kw, (int, float)) and kw > 0 else None
            if rapid_only and not (label in DC_LABELS or (kw or 0) >= RAPID_KW):
                continue  # e.g. Tesla destination chargers: the card price is for Superchargers
            qty = con.get("Quantity") if isinstance(con.get("Quantity"), int) and con.get("Quantity") > 0 else 1
            g = groups.setdefault((label, kw), {"s": label, "kw": kw, "n": 0, "t": tid, "bad": 0})
            g["n"] += qty
            if con.get("StatusTypeID") in BAD:
                g["bad"] += qty
        if not groups:
            continue
        cons = [{k: v for k, v in g.items() if v not in (0, None) or k in ("n", "t")} for g in groups.values()]
        cons.sort(key=lambda g: -(g.get("kw") or 0))
        addr = ", ".join(x for x in (a.get("AddressLine1"), a.get("Town")) if x)
        site = {
            "i": f"ocm:{poi.get('ID')}", "f": "ocm", "n": (a.get("Title") or addr or "Charger").strip(),
            "a": addr, "pc": a.get("Postcode"), "la": round(lat, 5), "lo": round(lon, 5),
            "op": card.get("name"), "c": cons, "est": 1, "nw": slug,
            "uc": (poi.get("UsageCost") or "").strip()[:80],
        }
        sites.append({k: v for k, v in site.items() if v})
    return sites


def build(feed: dict, cards: list, get, in_gb, pause: float = 2.0) -> dict:
    """get(url) -> parsed JSON body (raises on failure). Returns {sites, tariffs, locations_fetched}."""
    by_slug = {c["slug"]: c for c in cards if c.get("slug") in NETWORKS}
    ref = get(BASE + "referencedata/")
    op_slugs = match_operators((ref or {}).get("Operators"), by_slug)
    if not op_slugs:
        raise RuntimeError("no matching operators in OCM reference data")
    pois: list = []
    for slug in sorted(set(op_slugs.values())):
        ids = ",".join(str(i) for i, s in op_slugs.items() if s == slug)
        time.sleep(pause)
        body = get(f"{BASE}poi/?output=json&countrycode=GB&operatorid={ids}&compact=true&verbose=false&maxresults=20000")
        pois += body if isinstance(body, list) else []
    sites = normalise(pois, op_slugs, by_slug, in_gb)
    tariffs = {f"card:{s}": p for s, c in by_slug.items() if (p := card_profile(c))}
    return {"sites": sites, "tariffs": tariffs, "locations_fetched": len(pois)}
