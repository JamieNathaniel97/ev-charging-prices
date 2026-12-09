// Pure pricing helpers shared by the app and tests (no DOM).

export const DC_STANDARDS = ["CCS", "CHAdeMO", "CCS1", "Tesla"];

export const DEFAULT_PROFILE = {
  name: "",
  connectors: ["Type 2", "CCS"],
  acKw: 7.4,      // on-board charger limit (most cars 7.4 or 11 kW)
  dcKw: 100,      // max rapid charging speed; 0 = car can't rapid charge
  kwh: 30,        // typical top-up
  memberships: [], // [{network: "Tesla", p_kwh: 47, fee: 8.99}]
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
