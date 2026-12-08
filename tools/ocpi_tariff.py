"""Convert OCPI 2.2.1 Tariff objects into compact, VAT-inclusive price profiles for the app.

Profile (all money in pence, VAT included):
    {
      "e":   44.0 | [336 floats]   # energy p/kWh; list = 7 days x 48 half-hour slots (Mon 00:00 first)
      "f":   100.0                 # flat fee per session (omitted if 0)
      "t":   120.0                 # time fee per hour while charging (omitted if 0)
      "dur": [{"after_min": 60, "flat": 3000.0},        # fees triggered by session length (overstay);
              {"after_min": 60, "per_hr": 6000.0, "until_min": 120}]   # flat once, or per hour beyond
      "park": [{"after_min": 0, "per_hr": 250.0}]       # PARKING_TIME: only while plugged in, not charging
      "type": "AD_HOC_PAYMENT" | "REGULAR" | ...
      "flags": ["vat_assumed", "conditional_energy", "suspect_price", "free"]
    }

OCPI rules applied:
  * price is excl. VAT; `vat` is a percentage. Missing vat => assume 20% (UK standard rate) and flag.
  * For each dimension, the FIRST element whose restrictions match and which contains that
    component type applies.
  * ENERGY per kWh, TIME and PARKING_TIME per hour, FLAT per session.
Restrictions on kWh / power / current / duration for ENERGY can't be shown as one number;
those elements are skipped for the headline profile and the tariff is flagged "conditional_energy".
"""
from __future__ import annotations

DAYS = ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"]
UK_VAT = 20.0
SLOTS = 48  # half-hours per day
SESSION_DEPENDENT = ("min_kwh", "max_kwh", "min_current", "max_current", "min_power", "max_power",
                     "min_duration", "max_duration", "reservation")


def _inc_vat(pc: dict, flags: set) -> float:
    price = float(pc.get("price") or 0)
    vat = pc.get("vat")
    if vat is None:
        vat = UK_VAT
        flags.add("vat_assumed")
    return round(price * (1 + float(vat) / 100) * 100, 1)  # pounds -> pence, 0.1p


def _restrictions(el: dict) -> dict:
    return {k: v for k, v in (el.get("restrictions") or {}).items() if v not in (None, [], "")}


def _hhmm(s: str) -> int:
    h, m = s.split(":")
    return int(h) * 60 + int(m)


def _time_matches(r: dict, day: int, minute: int) -> bool:
    """Does a time-of-day / day-of-week restriction allow this slot? (Dates are ignored.)"""
    if r.get("day_of_week") and DAYS[day] not in r["day_of_week"]:
        return False
    st, et = r.get("start_time"), r.get("end_time")
    if st is None and et is None:
        return True
    s = _hhmm(st) if st else 0
    e = _hhmm(et) if et else 24 * 60
    if s == e:  # e.g. 00:00-00:00 = all day
        return True
    if s < e:
        return s <= minute < e
    return minute >= s or minute < e  # wraps past midnight


def _is_session_dependent(r: dict) -> bool:
    if r.get("min_duration") in (0, "0"):  # 0 = from the start, i.e. unconditional
        r = {k: v for k, v in r.items() if k != "min_duration"}
    return any(k in r for k in SESSION_DEPENDENT)


def profile(tariff: dict) -> dict | None:
    """Build a profile, or None if the tariff can't be priced in GBP."""
    if (tariff.get("currency") or "GBP") != "GBP":
        return None
    flags: set[str] = set()
    elements = tariff.get("elements") or []

    # ---- energy: evaluate every half-hour slot of the week
    grid = []
    for day in range(7):
        for slot in range(SLOTS):
            minute = slot * 30
            price = None
            for el in elements:
                r = _restrictions(el)
                comps = [pc for pc in el.get("price_components") or [] if pc.get("type") == "ENERGY"]
                if not comps:
                    continue
                if _is_session_dependent(r):
                    flags.add("conditional_energy")
                    continue
                if _time_matches(r, day, minute):
                    price = _inc_vat(comps[0], flags)
                    break
            grid.append(price)
    known = [p for p in grid if p is not None]
    if not known:
        e = None
    elif len(set(known)) == 1 and len(known) == len(grid):
        e = known[0]
    else:
        e = grid  # may contain None for slots with no energy price

    # ---- flat and time fees
    # Unconditional (no restriction, or min_duration 0): first matching element per type -> "f" / "t".
    # Duration-triggered (min_duration > 0, e.g. overstay penalties): every such element -> "dur".
    out: dict = {}
    dur = []
    for kind, key in (("FLAT", "f"), ("TIME", "t")):
        found = False
        for el in elements:
            comps = [pc for pc in el.get("price_components") or [] if pc.get("type") == kind]
            if not comps:
                continue
            r = _restrictions(el)
            delay = r.get("min_duration")
            if delay not in (None, 0, "0") and not (_is_session_dependent({k: v for k, v in r.items()
                                                                          if k not in ("min_duration", "max_duration")})):
                p = _inc_vat(comps[0], flags)
                if p:
                    d = {"after_min": round(int(delay) / 60), ("flat" if kind == "FLAT" else "per_hr"): p}
                    if r.get("max_duration"):
                        d["until_min"] = round(int(r["max_duration"]) / 60)
                    dur.append(d)
                continue
            if found or _is_session_dependent(r) or r.get("start_time") or r.get("day_of_week"):
                continue  # time-of-day flat/time fees are rare; not modelled
            p = _inc_vat(comps[0], flags)
            if p:
                out[key] = p
            found = True
    # Parking fees apply only while plugged in but NOT charging: shown as a note, not in the session cost.
    park = []
    for el in elements:
        for pc in el.get("price_components") or []:
            if pc.get("type") == "PARKING_TIME":
                p = _inc_vat(pc, flags)
                if p:
                    delay = _restrictions(el).get("min_duration") or 0
                    park.append({"after_min": round(int(delay) / 60), "per_hr": p})

    if e is None and not out:
        return None
    if e is not None:
        values = known
        if any(v == 0 for v in values) and not out:
            flags.add("free")
        if any(v and (v < 10 or v > 120) for v in values):
            flags.add("suspect_price")
    res = {"e": e, **out}
    if dur:
        res["dur"] = sorted(dur, key=lambda x: x["after_min"])
    if park:
        res["park"] = sorted(park, key=lambda x: x["after_min"])
    if tariff.get("type"):
        res["type"] = tariff["type"]
    if flags:
        res["flags"] = sorted(flags)
    return res


def headline_p_kwh(p: dict) -> float | None:
    """Lowest-to-highest energy price summary used for sorting when time isn't known."""
    e = p.get("e")
    if e is None:
        return None
    if isinstance(e, list):
        vals = [v for v in e if v is not None]
        return min(vals) if vals else None
    return e
