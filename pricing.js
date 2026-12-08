// Pure pricing helpers shared by the app and tests (no DOM).

/** Index into a 7x48 weekly price grid for the UK local time of `d` (Mon 00:00 = 0). */
export function slotIndex(d = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(d).map((p) => [p.type, p.value]));
  const day = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(parts.weekday);
  return day * 48 + Number(parts.hour) * 2 + (Number(parts.minute) >= 30 ? 1 : 0);
}

/** Energy price (p/kWh inc VAT) at a slot, or null if unknown. */
export function energyNow(p, slot) {
  if (!p || p.e == null) return null;
  const v = Array.isArray(p.e) ? p.e[slot] : p.e;
  return v ?? null;
}

/** Estimated session cost in pence: flat fee + energy + time fee, at ~80% of connector power. */
export function sessionCost(p, kw, kwh, slot) {
  const e = energyNow(p, slot);
  if (e == null) return null;
  const avgKw = Math.max(3, (kw || 7) * 0.8);
  return (p.f || 0) + e * kwh + (p.t || 0) * (kwh / avgKw);
}

export function haversineMi(a, b) {
  const R = 3958.8, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
