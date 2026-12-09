// Pure pricing helpers shared by the app and tests (no DOM).

export const DC_STANDARDS = ["CCS", "CHAdeMO", "CCS1", "Tesla"];

export const DEFAULT_PROFILE = {
  name: "",
  connectors: ["Type 2", "CCS"],
  acKw: 7.4,      // on-board charger limit (most cars 7.4 or 11 kW)
  dcKw: 100,      // max rapid charging speed; 0 = car can't rapid charge
  kwh: 30,        // typical top-up
  memberships: [], // [{network: "Tesla", p_kwh: 47, fee: 8.99}]
  home: null,      // {kind: "octopus"|"flat"|"tou", product, productName, postcode, region, p, peak, offpeak, offStart, offEnd, kw}
};

/** Minutes since Monday 00:00, UK local time. */
export function minuteOfWeek(d = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(d).map((p) => [p.type, p.value]));
  const day = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(parts.weekday);
  return day * 1440 + Number(parts.hour) * 60 + Number(parts.minute);
}

/** Index into a 7x48 weekly price grid for the UK local time of `d` (Mon 00:00 = 0). */
export function slotIndex(d = new Date()) {
  return Math.floor(minuteOfWeek(d) / 30);
}

/** Energy price (p/kWh inc VAT) at a slot, or null if unknown. */
export function energyNow(p, slot) {
  if (!p || p.e == null) return null;
  const v = Array.isArray(p.e) ? p.e[slot] : p.e;
  return v ?? null;
}

/**
 * Average charging power (kW) this car will get from a connector group, or null if incompatible.
 * DC: limited by the car's rapid limit, ~75% average over a 10-80% charge (taper).
 * AC: limited by the car's on-board charger, ~95% average.
 */
export function chargeKw(group, car) {
  const dc = DC_STANDARDS.includes(group.s);
  const limit = dc ? car.dcKw : car.acKw;
  if (!limit) return null;
  const kw = group.kw || (dc ? 50 : group.s === "3-pin" ? 2.3 : 7);
  return Math.max(1.4, Math.min(kw, limit) * (dc ? 0.75 : 0.95));
}

/** Find the user's membership that applies at a site (matched on operator or feed name). */
export function membershipFor(names, memberships) {
  const hay = names.filter(Boolean).join(" ").toLowerCase();
  return (memberships || []).find((m) => m.network && hay.includes(m.network.toLowerCase())) || null;
}

/**
 * Simulate a session in 5-minute steps.
 * @param p      price profile (see tools/ocpi_tariff.py)
 * @param opts   {kw: average kW, kwh, startMin: minute of week, member: {p_kwh} | null}
 * @returns {cost, minutes, energy, fees, penalties: [{after_min, amount}], memberUsed} in pence, or null
 */
export function simulate(p, { kw, kwh, startMin, member = null }) {
  if (!p || !kw || !kwh) return null;
  const minutes = Math.ceil((kwh / kw) * 60);
  let energy = 0, delivered = 0, memberUsed = false;
  for (let t = 0; t < minutes; t += 5) {
    const step = Math.min(kw * (5 / 60), kwh - delivered);
    const slot = Math.floor(((startMin + t) % 10080) / 30);
    let e = energyNow(p, slot);
    if (member && member.p_kwh != null && (e == null || member.p_kwh < e)) { e = member.p_kwh; memberUsed = true; }
    if (e == null) return null;
    energy += e * step;
    delivered += step;
  }
  let fees = (p.f || 0) + (p.t || 0) * (minutes / 60);
  const penalties = [];
  for (const d of p.dur || []) {
    if (minutes < d.after_min) continue;
    const amount = d.flat ? d.flat : d.per_hr * ((Math.min(minutes, d.until_min ?? Infinity) - d.after_min) / 60);
    if (amount > 0) { fees += amount; penalties.push({ after_min: d.after_min, amount }); }
  }
  return { cost: energy + fees, minutes, energy, fees, penalties, memberUsed };
}

/** Next duration-triggered fee the session doesn't reach (to warn "fee after N min"). */
export function nextPenalty(p, minutes) {
  return (p?.dur || []).find((d) => d.after_min > minutes) || null;
}

export function haversineMi(a, b) {
  const R = 3958.8, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Lowest energy price (p/kWh) in a profile: the flat price, or the cheapest half-hour. */
export function headlineP(p) {
  if (!p || p.e == null) return null;
  if (!Array.isArray(p.e)) return p.e;
  const vals = p.e.filter((v) => v != null);
  return vals.length ? Math.min(...vals) : null;
}

/** Cheapest headline price among a site's connector groups that this car can use. */
export function siteHeadline(site, tariffs, car) {
  let best = null;
  for (const g of site.c || []) {
    if (!g.t || (car && chargeKw(g, car) == null)) continue;
    const h = headlineP(tariffs?.[g.t]);
    if (h != null && (best == null || h < best)) best = h;
  }
  return best;
}

/** Tile keys ("lat_lon", 1-degree, floor) covering a radius in miles around a point. */
export function tileKeys(lat, lon, radiusMi) {
  const dLat = radiusMi / 69, dLon = radiusMi / (69 * Math.cos(lat * Math.PI / 180));
  const keys = [];
  for (let la = Math.floor(lat - dLat); la <= Math.floor(lat + dLat); la++)
    for (let lo = Math.floor(lon - dLon); lo <= Math.floor(lon + dLon); lo++) keys.push(`${la}_${lo}`);
  return keys;
}

/** Most recent logged price change affecting a site (history file from tools/history.py), or null. */
export function latestChange(hist, site) {
  if (!hist?.changes?.length || !site) return null;
  const tids = new Set((site.c || []).flatMap((g) => [g.t, ...(g.ta || [])]).filter(Boolean));
  for (let i = hist.changes.length - 1; i >= 0; i--) {
    const c = hist.changes[i];
    if (c.s === site.i || (c.t && tids.has(c.t))) return c;
  }
  return null;
}

/** "44p" or "40–60p" for a history price (number or [min, max]). */
export function fmtPrice(v) {
  const one = (x) => `${Number.isInteger(x) ? x : x.toFixed(1)}p`;
  if (v == null) return "?";
  return Array.isArray(v) ? `${one(v[0])}–${one(v[1])}` : one(v);
}

/** Prefilled GitHub "new issue" link for reporting a wrong price (no backend). */
export function reportUrl(repo, { id, name, operator, shown, date, source }) {
  const title = `Wrong price: ${name}`.slice(0, 120);
  const body = [
    "**Site:** " + name, "**Site id:** `" + id + "`", "**Operator:** " + (operator || "?"),
    "**Price shown in the app:** " + shown, "**Data source:** " + (source || "?"), "**Date:** " + date,
    "", "**Price I saw on the charger / app (p/kWh, any fees):** ", "", "**Anything else:** ",
  ].join("\n");
  return `https://github.com/${repo}/issues/new?labels=wrong-price&title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
}

// ------------------------------------------------------------------ home charging (Phase 3)
const HALF_HOUR = 30 * 60e3;

/** UK local minute of the day (0-1439) for a timestamp. */
export function ukMinuteOfDay(ms) {
  return minuteOfWeek(new Date(ms)) % 1440;
}

/** "HH:MM" -> minutes since midnight (null if invalid). */
export function parseHHMM(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || "").trim());
  return m && +m[1] < 24 && +m[2] < 60 ? +m[1] * 60 + +m[2] : null;
}

/**
 * Half-hour price slots [{start, end, p}] (p = p/kWh inc VAT) for the next `hours` from `fromMs`
 * for a manual home tariff: {kind: "flat", p} or {kind: "tou", peak, offpeak, offStart: "HH:MM", offEnd: "HH:MM"}.
 */
export function manualSlots(home, fromMs, hours = 24) {
  const t0 = Math.ceil(fromMs / HALF_HOUR) * HALF_HOUR, out = [];
  const a = parseHHMM(home.offStart), b = parseHHMM(home.offEnd);
  for (let t = t0; t < t0 + hours * 3600e3; t += HALF_HOUR) {
    let p = home.kind === "flat" ? +home.p : +home.peak;
    if (home.kind === "tou" && a != null && b != null) {
      const m = ukMinuteOfDay(t);
      const off = a <= b ? m >= a && m < b : m >= a || m < b; // window may cross midnight
      if (off) p = +home.offpeak;
    }
    if (Number.isFinite(p)) out.push({ start: t, end: t + HALF_HOUR, p });
  }
  return out;
}

/** Octopus standard-unit-rates results -> half-hour slots between fromMs and fromMs + hours. */
export function octopusSlots(results, fromMs, hours = 24) {
  const t0 = Math.ceil(fromMs / HALF_HOUR) * HALF_HOUR, out = [];
  const rates = (results || []).map((r) => ({
    from: r.valid_from ? Date.parse(r.valid_from) : -Infinity, to: r.valid_to ? Date.parse(r.valid_to) : Infinity,
    p: r.value_inc_vat, dd: !r.payment_method || r.payment_method === "DIRECT_DEBIT",
  })).filter((r) => Number.isFinite(r.p));
  for (let t = t0; t < t0 + hours * 3600e3; t += HALF_HOUR) {
    const hits = rates.filter((r) => r.from <= t && t < r.to);
    const hit = hits.find((r) => r.dd) || hits[0];
    if (hit) out.push({ start: t, end: t + HALF_HOUR, p: hit.p });
  }
  return out;
}

/**
 * Cheapest contiguous charging window (a simple timer) for `kwh` at `kw` within the slots.
 * Returns {cost (pence), start, end, avgP, minutes} or null if the slots don't cover the session.
 */
export function cheapestWindow(slots, kwh, kw) {
  if (!slots?.length || !kwh || !kw) return null;
  const minutes = Math.ceil((kwh / kw) * 60), n = Math.ceil(minutes / 30);
  let best = null;
  for (let i = 0; i + n <= slots.length; i++) {
    if (slots[i + n - 1].start - slots[i].start !== (n - 1) * HALF_HOUR) continue; // gap in the data
    let cost = 0, left = kwh;
    for (let j = 0; j < n; j++) {
      const e = Math.min(left, kw * 0.5);
      cost += e * slots[i + j].p;
      left -= e;
    }
    if (!best || cost < best.cost - 1e-9) best = { cost, start: slots[i].start, end: slots[i].start + minutes * 60e3, avgP: cost / kwh, minutes };
  }
  return best;
}

/** Pick the Octopus tariff code for a region ("_A".."_P") from a product detail response. */
export function octopusTariffCode(product, region) {
  const regs = product?.single_register_electricity_tariffs || {};
  const r = regs[region] || {};
  const pm = r.direct_debit_monthly || r.varying || Object.values(r)[0];
  return pm?.code || null;
}

/** Octopus products worth offering for home EV charging: import, not business/prepay; EV/time-of-use first. */
export function octopusProducts(results) {
  const ev = /agile|go|flux|cosy|intelligent|tracker/i;
  return (results || [])
    .filter((p) => p.direction === "IMPORT" && !p.is_business && !p.is_prepay && !/outgoing|export/i.test(p.display_name || ""))
    .map((p) => ({ code: p.code, name: p.display_name || p.full_name || p.code, ev: ev.test(`${p.display_name} ${p.code}`) }))
    .sort((a, b) => b.ev - a.ev || a.name.localeCompare(b.name));
}
