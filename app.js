// EV Charging Prices — client. Data is built daily by tools/build_data.py into data/build/.
import {
  chargeKw, cheapestWindow, DC_STANDARDS, DEFAULT_PROFILE, energyNow, fmtPrice, haversineMi, latestChange, manualSlots,
  membershipFor, minuteOfWeek, nextPenalty, octopusProducts, octopusSlots, octopusTariffCode, reportUrl, simulate,
  siteHeadline, tileKeys,
} from "./pricing.js";

const DATA = "data/build/";
const CONNECTORS = ["Type 2", "CCS", "CHAdeMO", "3-pin"];
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const SETTINGS_KEY = "evp.settings.v1";
const PROFILE_KEY = "evp.profile.v1";
const WATCH_KEY = "evp.watch.v1";   // {site id: {n, op, f, la, lo, p: headline p/kWh when last seen, seen: date}}
const PLACES_KEY = "evp.places.v1"; // [{name, lat, lon, label}]
const REPO = "JamieNathaniel97/ev-charging-prices";
const OCTO = "https://api.octopus.energy/v1/";
const OCTO_CACHE = "evp.octo.v1"; // {url: {at, data}}

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const state = {
  manifest: null, cards: null, tiles: new Map(), tariffs: new Map(),
  here: null, // {lat, lon, label}
  settings: { radius: 5, minkw: 0, start: "now", sort: "price", unknown: false, connectors: null, here: null },
  profile: null, firstRun: false,
  results: [], map: null, layer: null,
  history: new Map(), watch: {}, places: [], watchRows: [],
};
const readLS = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const writeLS = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full or blocked */ } };
const today = () => new Date().toISOString().slice(0, 10);
const fmtDate = (d) => new Date(d + "T12:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

// ------------------------------------------------------------------ settings & profile
function loadSettings() {
  try { Object.assign(state.settings, JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}")); } catch { /* ignore */ }
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    state.firstRun = !raw;
    state.profile = { ...DEFAULT_PROFILE, ...(raw ? JSON.parse(raw) : {}) };
  } catch { state.profile = { ...DEFAULT_PROFILE }; }
  const s = state.settings;
  s.connectors ??= [...state.profile.connectors];
  $("#radius").value = s.radius; $("#minkw").value = s.minkw; $("#start").value = s.start;
  $("#sort").value = s.sort; $("#unknown").checked = s.unknown;
  renderConnectorChips();
  renderProfileButton();
  state.here = s.here;
  state.watch = readLS(WATCH_KEY, {});
  state.places = readLS(PLACES_KEY, []);
}
function renderConnectorChips() {
  const s = state.settings;
  $("#connectors").innerHTML = CONNECTORS.map((c) =>
    `<label class="chip"><input type="checkbox" value="${c}" ${s.connectors.includes(c) ? "checked" : ""}> ${c}</label>`).join("");
}
function renderProfileButton() {
  const p = state.profile;
  $("#profile-btn").textContent = `🚗 ${p.name || "My car"}`;
  $("#profile-summary").textContent = `${p.kwh} kWh top-up · AC ${p.acKw} kW · ${p.dcKw ? `rapid ${p.dcKw} kW` : "no rapid"}`
    + (p.memberships.length ? ` · ${p.memberships.length} membership${p.memberships.length > 1 ? "s" : ""}` : "");
}
function saveSettings() { localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...state.settings, here: state.here })); }
function saveProfile() { localStorage.setItem(PROFILE_KEY, JSON.stringify(state.profile)); state.firstRun = false; }

/** Start time for estimates as minute-of-week (UK), from the "Start" filter. */
function startMinute() {
  const now = new Date(), v = state.settings.start;
  if (v === "now") return { min: minuteOfWeek(now), label: "now" };
  if (v.startsWith("+")) {
    const h = +v.slice(1);
    return { min: minuteOfWeek(new Date(now.getTime() + h * 3600e3)), label: `in ${h} h` };
  }
  // "HH:MM" = next occurrence of that UK time
  const [hh, mm] = v.split(":").map(Number);
  const cur = minuteOfWeek(now), dayStart = cur - (cur % 1440);
  let min = dayStart + hh * 60 + mm;
  if (min <= cur) min += 1440;
  return { min: min % 10080, label: `${v}${min >= dayStart + 1440 ? " tomorrow" : ""}` };
}

// ------------------------------------------------------------------ data
async function getJSON(path) {
  const r = await fetch(DATA + path);
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.json();
}
async function tile(key) {
  if (!state.manifest.tiles[key]) return [];
  if (!state.tiles.has(key)) state.tiles.set(key, getJSON(`tiles/${key}.json`));
  return state.tiles.get(key);
}
async function tariffsFor(feed) {
  if (!state.tariffs.has(feed)) state.tariffs.set(feed, getJSON(`tariffs/${feed}.json`).catch(() => ({})));
  return state.tariffs.get(feed);
}
/** Price change log for a feed (data/history/<feed>.json, written by the build); null if none yet. */
async function historyFor(feed) {
  if (!state.history.has(feed)) {
    state.history.set(feed, fetch(`data/history/${feed}.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null));
  }
  return state.history.get(feed);
}
const feedName = (id) => state.manifest.feeds.find((f) => f.id === id)?.name || id;

// ------------------------------------------------------------------ search
/** Price every compatible connector group at a site for this car; returns the cheapest option. */
function priceSite(site, groups, tariffs, startMin) {
  const prof = state.profile;
  const member = membershipFor([site.op, feedName(site.f)], prof.memberships);
  let best = null;
  for (const g of groups) {
    const p = g.t ? tariffs[g.t] : null;
    const kw = chargeKw(g, prof);
    if (!p || !kw) continue;
    const sim = simulate(p, { kw, kwh: prof.kwh, startMin, member });
    if (!sim) continue;
    const eff = sim.cost / prof.kwh;
    if (!best || eff < best.eff) best = { ...sim, eff, kw, g, p, member: sim.memberUsed ? member : null, next: nextPenalty(p, sim.minutes) };
  }
  return best;
}

async function search() {
  if (!state.here || !state.manifest) return;
  const s = state.settings, here = state.here, prof = state.profile;
  const keys = tileKeys(here.lat, here.lon, s.radius);
  setStatus(`Searching within ${s.radius} miles of ${here.label}…`);
  const sites = (await Promise.all(keys.map(tile))).flat();
  const start = startMinute();
  const out = [];
  for (const site of sites) {
    const dist = haversineMi(here, { lat: site.la, lon: site.lo });
    if (dist > s.radius) continue;
    const groups = site.c.filter((g) => (g.kw || 0) >= s.minkw
      && (s.connectors.includes(g.s) || (!CONNECTORS.includes(g.s) && s.connectors.length === CONNECTORS.length))
      && chargeKw(g, prof) != null);
    if (!groups.length) continue;
    const best = priceSite(site, groups, await tariffsFor(site.f), start.min);
    if (!best && !s.unknown) continue;
    const row = { site, dist, best, groups };
    if (state.watch[site.i]) row.changed = watchChange(row, await tariffsFor(site.f));
    out.push(row);
  }
  out.sort(s.sort === "dist" ? (a, b) => a.dist - b.dist
    : (a, b) => (a.best?.eff ?? 1e9) - (b.best?.eff ?? 1e9) || a.dist - b.dist);
  state.results = out;
  const priced = out.filter((r) => r.best).length;
  setStatus(out.length
    ? `${out.length} chargers within ${s.radius} mi of ${here.label} · ${priced} priced for ${prof.kwh} kWh starting ${start.label}`
    : `No matching chargers within ${s.radius} mi of ${here.label}. Try a bigger radius, or see “Other networks”.`);
  renderList(); renderMap(); renderPlaces(); renderHomeCard();
}

// ------------------------------------------------------------------ rendering
const fmtP = (p) => (p == null ? "?" : p < 10 ? p.toFixed(1) : Math.round(p)) + "p";
const fmtGBP = (pence) => "£" + (pence / 100).toFixed(2);
const fmtDur = (m) => (m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min` : `${m} min`);
const band = (eff) => (eff == null ? "unknown" : eff < 45 ? "cheap" : eff < 65 ? "mid" : "dear");

function badges(r) {
  const out = [];
  const b = r.best, flags = b?.p.flags || [];
  if (r.site.est) out.push(`<span class="badge est" title="Location from Open Charge Map; price is this network's typical national price, not a live feed">estimate</span>`);
  if (b && !r.site.est) out.push(`<span class="badge live" title="From the operator's statutory open-data feed">live feed</span>`);
  else if (!b) out.push(`<span class="badge unk">price unknown</span>`);
  if (b?.member) out.push(`<span class="badge live" title="Your membership price">${esc(b.member.network)} member</span>`);
  if (b?.penalties.length) out.push(`<span class="badge bad" title="This session runs long enough to trigger an overstay fee">incl. ${fmtGBP(b.penalties.reduce((n, x) => n + x.amount, 0))} overstay fee</span>`);
  else if (b?.next) out.push(`<span class="badge warn" title="Fee if the session runs longer">${b.next.flat ? fmtGBP(b.next.flat) : fmtGBP(b.next.per_hr) + "/h"} fee after ${b.next.after_min} min</span>`);
  if (flags.includes("vat_assumed")) out.push(`<span class="badge warn" title="Feed omits VAT; 20% added">VAT assumed</span>`);
  if (flags.includes("suspect_price")) out.push(`<span class="badge warn" title="Price outside the normal range – check on site">check price</span>`);
  if (flags.includes("free")) out.push(`<span class="badge" title="Feed lists 0p/kWh">free?</span>`);
  if (r.changed) out.push(`<span class="badge warn" title="Your watched site's price is different from when you last looked">price changed since your last visit: ${fmtP(r.changed.from)} → ${fmtP(r.changed.to)}</span>`);
  const bad = r.groups.reduce((n, g) => n + (g.bad || 0), 0), all = r.groups.reduce((n, g) => n + g.n, 0);
  if (bad) out.push(`<span class="badge bad" title="Reported faulty at last data build">${bad}/${all} faulty</span>`);
  const rel = r.groups.some((g) => (g.kw || 0) >= 50) ? reliabilityFor(r.site) : null; // the figure covers rapid (50 kW+) chargers
  if (rel) out.push(`<span class="badge" title="${esc(rel.name)}'s published reliability for its rapid network (${esc(rel.period)}), checked ${esc(rel.checked_on)}">${esc(String(rel.pct))}% reliable</span>`);
  return out.join("");
}
function connectorSummary(groups) {
  return groups.map((g) => `${g.n}× ${esc(g.s)}${g.kw ? ` ${g.kw} kW` : ""}`).join(" · ");
}

function starBtn(id, i) {
  const on = !!state.watch[id];
  return `<button type="button" class="star${on ? " on" : ""}" data-star="${i}" data-id="${esc(id)}" aria-pressed="${on}" title="${on ? "Stop watching" : "Watch this charger"}" aria-label="${on ? "Stop watching" : "Watch this charger"}">${on ? "★" : "☆"}</button>`;
}

/** Compare a watched site's current headline price with the one stored at the last visit. */
function watchChange(r, tariffs) {
  const w = state.watch[r.site.i];
  if (!w || w.p == null) return null;
  const now = siteHeadline(r.site, tariffs, state.profile);
  return now != null && Math.abs(now - w.p) >= 0.5 ? { from: w.p, to: now } : null;
}

function renderList() {
  const prof = state.profile;
  $("#results").innerHTML = resultRows(state.results.slice(0, 200), prof);
}
function resultRows(rows, prof) {
  return rows.map((r, i) => `
    <li class="result ${band(r.best?.eff)}${r.site.est ? " est" : ""}" data-i="${i}" tabindex="0">
      <div class="price"><strong>${fmtP(r.best?.eff)}</strong><small>/kWh</small>
        ${r.best ? `<span class="cost">${fmtGBP(r.best.cost)} for ${prof.kwh} kWh<br>~${fmtDur(r.best.minutes)}</span>` : ""}</div>
      <div class="info">
        <h3>${esc(r.site.n)}</h3>
        <p class="meta">${esc(r.site.op)}${r.dist != null ? ` · ${r.dist.toFixed(1)} mi` : ""}${r.site.pc ? ` · ${esc(r.site.pc)}` : ""}</p>
        <p class="cons">${connectorSummary(r.groups)}</p>
        <p class="badges">${badges(r)}</p>
      </div>
      ${starBtn(r.site.i, i)}
    </li>`).join("");
}

function renderMap() {
  if (!state.map || !state.here) return;
  state.layer.clearLayers();
  const colours = { cheap: "#15803d", mid: "#d97706", dear: "#b91c1c", unknown: "#6b7280" };
  const pts = [[state.here.lat, state.here.lon]];
  L.circleMarker([state.here.lat, state.here.lon], { radius: 7, color: "#1d4ed8", fillOpacity: 1 }).addTo(state.layer).bindTooltip("You");
  state.results.forEach((r, i) => {
    const m = L.circleMarker([r.site.la, r.site.lo], r.site.est
      ? { radius: 8, weight: 2, color: colours[band(r.best?.eff)], dashArray: "3 3", fillColor: colours.unknown, fillOpacity: 0.5 }
      : { radius: 8, weight: 1, color: "#fff", fillColor: colours[band(r.best?.eff)], fillOpacity: 0.9 });
    m.bindTooltip(`${fmtP(r.best?.eff)}${r.site.est ? " (estimate)" : ""} · ${esc(r.site.n)}`);
    m.on("click", () => showDetail(i));
    m.addTo(state.layer);
    pts.push([r.site.la, r.site.lo]);
  });
  state.map.fitBounds(pts, { padding: [30, 30], maxZoom: 14 });
}

function bandsTable(p) {
  if (!Array.isArray(p.e)) return "";
  const hhmm = (s) => `${String(Math.floor(s / 2)).padStart(2, "0")}:${s % 2 ? "30" : "00"}`;
  const rows = DAYS.map((d, di) => {
    const runs = [];
    for (let s = 0; s < 48; s++) {
      const v = p.e[di * 48 + s];
      if (runs.length && runs.at(-1).v === v) runs.at(-1).end = s + 1; else runs.push({ v, start: s, end: s + 1 });
    }
    return `<tr><th>${d}</th><td>${runs.map((r) => `${hhmm(r.start)}–${hhmm(r.end % 48)} ${fmtP(r.v)}`).join("<br>")}</td></tr>`;
  });
  return `<table class="bands"><caption>Energy price by time (UK time)</caption>${rows.join("")}</table>`;
}

function feeLines(p) {
  return [
    p.f ? `${fmtGBP(p.f)} per session` : "",
    p.t ? `${fmtGBP(p.t)}/hour while charging` : "",
    ...(p.dur || []).map((d) => d.flat ? `${fmtGBP(d.flat)} if session lasts ${d.after_min}+ min`
      : `${fmtGBP(d.per_hr)}/hour after ${d.after_min} min${d.until_min ? ` (until ${d.until_min} min)` : ""}`),
    ...(p.park || []).map((x) => `parking ${fmtGBP(x.per_hr)}/hour${x.after_min ? ` after ${x.after_min} min` : ""} once charging stops`),
  ].filter(Boolean);
}

async function showDetail(i) { return showSite(state.results[i]); }

async function showSite(r) {
  state.detail = r;
  const site = r.site, tariffs = await tariffsFor(site.f), prof = state.profile;
  const feed = state.manifest.feeds.find((f) => f.id === site.f);
  const start = startMinute(), slot = Math.floor(start.min / 30);
  const groupRows = site.c.map((g) => {
    const p = g.t ? tariffs[g.t] : null;
    const kw = chargeKw(g, prof);
    const parts = p ? [`${fmtP(energyNow(p, slot))}/kWh at ${start.label}`, ...feeLines(p)].join(" · ") : "price not published";
    const fit = kw == null ? ` <span class="badge">not compatible with your car</span>` : "";
    return `<li><strong>${g.n}× ${esc(g.s)}${g.kw ? ` ${g.kw} kW` : ""}</strong>${fit}${g.bad ? ` <span class="badge bad">${g.bad} faulty</span>` : ""}<br>${parts}</li>`;
  }).join("");
  const b = r.best;
  const est = b ? `<div class="estimate"><strong>${fmtGBP(b.cost)}</strong> for ${prof.kwh} kWh on ${esc(b.g.s)} ${b.g.kw ?? ""} kW
      · ~${fmtDur(b.minutes)} at ~${b.kw.toFixed(0)} kW (your car) · starting ${start.label}
      <br><small>energy ${fmtGBP(b.energy)}${b.fees ? ` + fees ${fmtGBP(b.fees)}` : ""}${b.member ? ` · using your ${esc(b.member.network)} price` : ""}</small></div>` : "";
  const nav = `https://www.google.com/maps/dir/?api=1&destination=${site.la},${site.lo}`;
  const card = site.est ? state.cards?.networks.find((n) => n.slug === site.nw) : null;
  const source = site.est
    ? `Location from <a href="https://openchargemap.org/" target="_blank" rel="noopener">Open Charge Map</a> (CC BY 4.0).
      The price is ${esc(card?.name || "this network")}'s typical national price from our price card
      (${card?.verified ? `checked on the operator's site ${esc(card.verified_on)}` : "not yet checked against the operator's site"}), not a live feed.
      ${site.uc ? `Open Charge Map users say: “${esc(site.uc)}”.` : ""}`
    : `Source: ${esc(feed?.name || site.f)} open data, fetched ${feed?.updated ? new Date(feed.updated).toLocaleString("en-GB") : "?"}.`;
  const hist = site.est ? null : latestChange(await historyFor(site.f), site);
  const histLine = hist ? `<p class="history">${hist.note ? esc(hist.note) + ` on ${fmtDate(hist.d)}`
    : `Price changed on ${fmtDate(hist.d)} from ${fmtPrice(hist.from)} to ${fmtPrice(hist.to)}/kWh`}.</p>` : "";
  const report = reportUrl(REPO, {
    id: site.i, name: site.n, operator: site.op, date: today(), source: site.est ? "Open Charge Map + network card" : feed?.name || site.f,
    shown: b ? `${fmtP(b.eff)}/kWh (${fmtGBP(b.cost)} for ${prof.kwh} kWh starting ${start.label})` : "price unknown",
  });
  const also = (site.dup || []).map((id) => feedName(id.split(":")[0]));
  const alsoLine = also.length ? ` Also listed by ${esc([...new Set(also)].join(", "))}.` : "";
  $("#detail-body").innerHTML = `
    <div class="detail-head"><h2>${esc(site.n)}</h2>${starBtn(site.i, "detail")}</div>
    <p class="meta">${esc(site.op)} · ${esc(site.a || "")} ${esc(site.pc || "")}</p>
    ${est}
    <p class="badges">${badges(r)}</p>
    <ul class="groups">${groupRows}</ul>
    ${histLine}
    ${b ? bandsTable(b.p) : ""}
    <p class="row"><a class="btn primary" href="${nav}" target="_blank" rel="noopener">Directions</a>
      <a class="btn" href="${esc(report)}" target="_blank" rel="noopener" title="Opens a pre-filled GitHub issue">Report a wrong price</a></p>
    <p class="small">Prices include VAT and are the operator's published price (contactless/ad-hoc where the feed distinguishes it).
      Time estimates assume a typical charging curve for your car's limits. Overstay fees are included when the estimated session triggers them.
      ${source}${alsoLine}
      Always check the price on the charger before starting.</p>`;
  $("#detail").showModal();
}

function renderNetworks() {
  const c = state.cards;
  if (!c) return;
  const prof = state.profile;
  const rows = c.networks.map((n) => {
    const price = n.adhoc_contactless_p_kwh != null ? `${n.adhoc_contactless_p_kwh}p contactless`
      : (n.app_rates || []).map((r) => `${r.p_kwh}p ${esc(r.label)}`).join(", ") || "price not known";
    const extra = (n.app_rates || []).length && n.adhoc_contactless_p_kwh != null
      ? `<br><small>App: ${n.app_rates.map((r) => `${r.p_kwh}p ${esc(r.label)}${r.start ? ` ${r.start}–${r.end}` : ""}`).join(", ")}</small>` : "";
    const mem = (n.memberships || []).map((m) => `<br><small>${esc(m.name)}: £${m.monthly_fee_gbp}/month → ~${m.typical_p_kwh}p</small>`).join("");
    const mine = membershipFor([n.name, n.slug], prof.memberships);
    const yours = mine ? `<br><span class="badge live">your price ${mine.p_kwh}p (${esc(mine.network)})</span>` : "";
    return `<li class="card"><h3>${esc(n.name)} <span class="badge ${n.verified ? "live" : "warn"}">${n.verified ? `verified ${esc(n.verified_on)}` : "unverified"}</span></h3>
      <p><strong>${price}</strong>${extra}${mem}${yours}</p><p class="small">${esc(n.notes || "")} <a href="${esc(n.source_url)}" target="_blank" rel="noopener">source</a></p></li>`;
  }).join("");
  const b = c._benchmark;
  $("#networks").innerHTML = `
    <p class="small">These networks don't publish usable open data yet. Prices are typical national pay-as-you-go rates. Where Open Charge Map has their locations, they appear in results with a grey “estimate” badge using these prices.
    UK average (Zapmap, ${esc(b.month)}): <strong>${b.avg_adhoc_p_kwh.standard}p</strong> standard, <strong>${b.avg_adhoc_p_kwh.rapid_ultra}p</strong> rapid.</p>
    <ul class="cards">${rows}</ul>`;
}

function renderAbout() {
  const m = state.manifest;
  const rows = m.feeds.map((f) => `<tr><td>${esc(f.name)}</td><td>${f.ok ? "✅" : "⚠️ stale"}</td><td>${f.sites ?? "-"}</td>
    <td>${f.sites_priced ?? "-"}</td><td>${f.updated ? new Date(f.updated).toLocaleDateString("en-GB") : "never"}</td></tr>`).join("");
  $("#about").innerHTML = `
    <p>Data rebuilt ${new Date(m.generated).toLocaleString("en-GB")} · ${m.total_sites.toLocaleString()} sites${m.duplicates_removed ? ` (${m.duplicates_removed.toLocaleString()} duplicates listed by more than one source merged)` : ""}.</p>
    <table class="feeds"><thead><tr><th>Source</th><th>Status</th><th>Sites</th><th>Priced</th><th>Updated</th></tr></thead><tbody>${rows}</tbody></table>
    <p class="small">Operators must publish this data under the Public Charge Point Regulations 2023 (OCPI 2.2.1), licensed under the
    <a href="https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/" target="_blank" rel="noopener">Open Government Licence v3.0</a>.
    Many networks (Tesla, InstaVolt, BP Pulse, Shell, IONITY, GRIDSERVE…) aren't included yet; see “Other networks”.
    Locations marked “estimate” come from <a href="https://openchargemap.org/" target="_blank" rel="noopener">Open Charge Map</a>
    (© Open Charge Map contributors, <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>)
    and are priced from our network price cards.
    Postcode lookup by <a href="https://postcodes.io" target="_blank" rel="noopener">postcodes.io</a>. Map © OpenStreetMap contributors.</p>
    <p class="small">Your car profile and settings are stored only on this device.</p>`;
}

// ------------------------------------------------------------------ home charging (Octopus public API, no key)
/** GET an Octopus API URL, cached in localStorage for `ttlH` hours. */
async function octo(path, ttlH = 3) {
  const url = path.startsWith("http") ? path : OCTO + path;
  const cache = readLS(OCTO_CACHE, {});
  const hit = cache[url];
  if (hit && Date.now() - hit.at < ttlH * 3600e3) return hit.data;
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Octopus API HTTP ${r.status}`);
  const data = await r.json();
  for (const [k, v] of Object.entries(cache)) if (Date.now() - v.at > 24 * 3600e3) delete cache[k]; // prune
  cache[url] = { at: Date.now(), data };
  writeLS(OCTO_CACHE, cache);
  return data;
}
async function octopusRegion(postcode) {
  const pc = postcode.replace(/\s+/g, "").toUpperCase();
  const d = await octo(`industry/grid-supply-points/?postcode=${encodeURIComponent(pc)}`, 24 * 30);
  return d?.results?.[0]?.group_id || null;
}
/** Half-hour home price slots for the next 36 h (Agile publishes tomorrow's rates at ~16:00), from the profile's home tariff. */
async function homeSlots(home) {
  const now = Date.now();
  if (home.kind !== "octopus") return { slots: manualSlots(home, now, 36), label: home.kind === "flat" ? "your home tariff" : "your off-peak tariff" };
  const product = await octo(`products/${encodeURIComponent(home.product)}/`, 24);
  const code = octopusTariffCode(product, home.region);
  if (!code) throw new Error(`no ${home.productName || home.product} tariff for your region`);
  const from = new Date(Math.floor(now / 1800e3) * 1800e3).toISOString(), to = new Date(now + 36 * 3600e3).toISOString();
  const rates = await octo(`products/${encodeURIComponent(home.product)}/electricity-tariffs/${encodeURIComponent(code)}/standard-unit-rates/?period_from=${from}&period_to=${to}&page_size=1500`, 3);
  return { slots: octopusSlots(rates.results, now, 36), label: home.productName || home.product };
}
const fmtClock = (ms) => new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" });
const fmtDay = (ms) => new Date(ms).toLocaleDateString("en-GB", { weekday: "short", timeZone: "Europe/London" });

async function renderHomeCard() {
  const el = $("#home-card"), home = state.profile.home, prof = state.profile;
  if (!home || home.kind === "none" || !home.kind) { el.hidden = true; return; }
  const pub = state.results.filter((r) => r.best).sort((a, b) => a.best.eff - b.best.eff)[0];
  const kw = Math.max(1.4, Math.min(+home.kw || 7, prof.acKw || 7));
  el.hidden = false;
  el.innerHTML = `<h3>🏠 Charge at home instead?</h3><p class="small">Checking home prices…</p>`;
  let html;
  try {
    const { slots, label } = await homeSlots(home);
    const w = cheapestWindow(slots, prof.kwh, kw);
    if (!w) throw new Error("not enough published rates yet");
    const when = `${fmtDay(w.start)} ${fmtClock(w.start)}–${fmtClock(w.end)}`;
    const vs = pub ? (pub.best.cost > w.cost
      ? `<span class="save">Save ${fmtGBP(pub.best.cost - w.cost)}</span> vs the cheapest public charger here (${fmtP(pub.best.eff)}/kWh, ${fmtGBP(pub.best.cost)}).`
      : `The cheapest public charger here is cheaper: ${fmtP(pub.best.eff)}/kWh, ${fmtGBP(pub.best.cost)}.`) : "No priced public chargers in this search to compare.";
    html = `<p><strong>${fmtGBP(w.cost)}</strong> for ${prof.kwh} kWh at home, ${esc(when)} (${fmtP(w.avgP)}/kWh avg on ${esc(label)}, ~${kw} kW).</p>
      <p>${vs}</p><p class="small">Cheapest ${fmtDur(w.minutes)} timer window in the next 36 hours (or as far ahead as rates are published). Excludes your standing charge.</p>`;
  } catch (e) {
    html = `<p class="small">Couldn't work out home prices right now (${esc(e.message)}). Public prices below are unaffected.</p>`;
  }
  el.innerHTML = `<h3>🏠 Charge at home instead?</h3>${html}`;
}

async function fillOctopusProducts(selected) {
  const sel = $("#profile-form").homeProduct;
  try {
    const d = await octo("products/?brand=OCTOPUS_ENERGY&is_business=false&page_size=100", 24);
    const list = octopusProducts(d.results);
    if (!list.length) throw new Error("no products");
    sel.innerHTML = list.map((p) => `<option value="${esc(p.code)}"${p.code === selected ? " selected" : ""}>${esc(p.name)}${p.ev ? "" : " (standard)"}</option>`).join("");
    if (selected && !list.some((p) => p.code === selected)) sel.insertAdjacentHTML("afterbegin", `<option value="${esc(selected)}" selected>${esc(state.profile.home?.productName || selected)} (no longer sold)</option>`);
  } catch {
    sel.innerHTML = selected ? `<option value="${esc(selected)}">${esc(state.profile.home?.productName || selected)}</option>`
      : `<option value="">Couldn't load Octopus tariffs – try again later</option>`;
  }
}
function showHomeKind() {
  const f = $("#profile-form"), kind = f.homeKind.value;
  f.querySelectorAll(".home-opt").forEach((d) => (d.hidden = d.dataset.kind !== kind));
  f.querySelector(".home-kw").hidden = kind === "none";
  if (kind === "octopus" && !state.octoFilled) { state.octoFilled = true; fillOctopusProducts(state.profile.home?.product); }
}

// ------------------------------------------------------------------ reliability (data/reliability.json, optional)
function reliabilityFor(site) {
  const ops = state.reliability?.operators;
  if (!ops?.length || !site) return null;
  const hay = `${site.op || ""} ${feedName(site.f)}`.toLowerCase();
  return ops.find((o) => o.pct != null && (o.match || [o.name]).some((m) => hay.includes(m.toLowerCase()))) || null;
}

// ------------------------------------------------------------------ watchlist
async function toggleWatch(r) {
  const id = r.site.i;
  if (state.watch[id]) delete state.watch[id];
  else {
    const site = r.site;
    state.watch[id] = { n: site.n, op: site.op, f: site.f, la: site.la, lo: site.lo,
      p: siteHeadline(site, await tariffsFor(site.f), state.profile), seen: today() };
  }
  writeLS(WATCH_KEY, state.watch);
  document.querySelectorAll(`.star[data-id="${CSS.escape(id)}"]`).forEach((b) => b.replaceWith(starEl(id, b.dataset.star)));
  renderWatchCount();
}
function starEl(id, i) {
  const t = document.createElement("template");
  t.innerHTML = starBtn(id, i).trim();
  t.content.firstChild.dataset.id = id;
  return t.content.firstChild;
}
function renderWatchCount() {
  const n = Object.keys(state.watch).length;
  $("#watch-tab").textContent = n ? `★ Watched (${n})` : "★ Watched";
}

/** Watched tab: current price of each starred site, flagging changes since the last visit. */
async function renderWatched() {
  const ids = Object.keys(state.watch);
  if (!ids.length) {
    $("#watched").innerHTML = `<p class="small">Tap ☆ on any charger to watch it. Watched chargers are listed here with their current price,
      and get a “price changed since your last visit” badge when the price moves. Stored only on this device.</p>`;
    return;
  }
  $("#watched").innerHTML = `<p class="small">Loading ${ids.length} watched chargers…</p>`;
  const start = startMinute(), rows = [];
  for (const id of ids) {
    const w = state.watch[id];
    const sites = await tile(`${Math.floor(w.la)}_${Math.floor(w.lo)}`).catch(() => []);
    const site = sites.find((x) => x.i === id);
    if (!site) { rows.push({ site: { i: id, n: w.n, op: w.op, f: w.f, la: w.la, lo: w.lo, c: [] }, groups: [], best: null, gone: true }); continue; }
    const tariffs = await tariffsFor(site.f);
    const groups = site.c.filter((g) => chargeKw(g, state.profile) != null);
    const r = { site, groups, best: priceSite(site, groups, tariffs, start.min),
      dist: state.here ? haversineMi(state.here, { lat: site.la, lon: site.lo }) : null };
    r.changed = watchChange(r, tariffs);
    r.now = siteHeadline(site, tariffs, state.profile);
    rows.push(r);
  }
  state.watchRows = rows;
  $("#watched").innerHTML = `<ol class="results">${resultRows(rows, state.profile)}</ol>
    <p class="small">Prices for your car's ${state.profile.kwh} kWh top-up starting ${start.label}. “Changed since your last visit” compares the cheapest
    energy price with the last time you opened this tab.</p>`;
  $("#watched").querySelectorAll(".result").forEach((li, i) => { if (rows[i].gone) li.querySelector(".badges").innerHTML = `<span class="badge bad">no longer in the data</span>`; });
  // This visit is now "seen": store current prices for next time
  for (const r of rows) if (!r.gone && r.now != null) Object.assign(state.watch[r.site.i], { p: r.now, seen: today() });
  writeLS(WATCH_KEY, state.watch);
}

// ------------------------------------------------------------------ saved places
function renderPlaces() {
  const chips = state.places.map((p, i) => `<span class="chip place"><button type="button" class="place-go" data-place="${i}">${esc(p.name)}</button><button type="button" class="place-del" data-place="${i}" aria-label="Remove ${esc(p.name)}">✕</button></span>`).join("");
  const canSave = state.here && !state.places.some((p) => Math.abs(p.lat - state.here.lat) < 1e-4 && Math.abs(p.lon - state.here.lon) < 1e-4);
  $("#places").innerHTML = chips + (canSave ? `<button type="button" id="place-save" class="chip place-add">+ Save this place</button>` : "");
  $("#places").hidden = !chips && !canSave;
}
function savePlace() {
  if (!state.here) return;
  const guess = ["Home", "Work"].find((n) => !state.places.some((p) => p.name === n)) || state.here.label;
  const name = (prompt("Name this place (e.g. Home, Work)", guess) || "").trim().slice(0, 24);
  if (!name) return;
  state.places.push({ name, lat: state.here.lat, lon: state.here.lon, label: state.here.label });
  writeLS(PLACES_KEY, state.places);
  renderPlaces();
  prefetchPlaces();
}
/** Load the tiles and tariffs around saved places so the service worker keeps them for offline use. */
async function prefetchPlaces() {
  if (!state.manifest || !state.places.length) return;
  const keys = new Set(state.places.flatMap((p) => tileKeys(p.lat, p.lon, Math.max(10, state.settings.radius))));
  const feeds = new Set();
  for (const k of keys) (await tile(k).catch(() => [])).forEach((site) => feeds.add(site.f));
  await Promise.all([...feeds].map((f) => tariffsFor(f)));
}

function setStatus(t) { $("#status").textContent = t; }

// ------------------------------------------------------------------ profile dialog
function networkOptions() {
  const names = new Set();
  state.manifest?.feeds.forEach((f) => names.add(f.name.replace(/ \(.*\)$/, "")));
  state.cards?.networks.forEach((n) => names.add(n.name.replace(/ \(.*\)$/, "")));
  return [...names].sort();
}
function membershipRow(m = {}) {
  return `<div class="mrow">
    <input class="m-net" list="networks-list" placeholder="Network, e.g. Tesla" value="${esc(m.network || "")}" aria-label="Network">
    <input class="m-p" type="number" min="0" max="200" step="0.1" placeholder="p/kWh" value="${m.p_kwh ?? ""}" aria-label="Your price p/kWh">
    <input class="m-fee" type="number" min="0" step="0.01" placeholder="£/month" value="${m.fee ?? ""}" aria-label="Monthly fee £">
    <button type="button" class="btn m-del" aria-label="Remove">✕</button></div>`;
}
function openProfile() {
  const p = state.profile, f = $("#profile-form");
  $("#profile-intro").hidden = !state.firstRun;
  f.name.value = p.name; f.acKw.value = p.acKw; f.dcKw.value = p.dcKw; f.kwh.value = p.kwh;
  f.querySelectorAll("input[name=conn]").forEach((i) => (i.checked = p.connectors.includes(i.value)));
  $("#networks-list").innerHTML = networkOptions().map((n) => `<option value="${esc(n)}">`).join("");
  $("#memberships").innerHTML = p.memberships.map(membershipRow).join("");
  const h = p.home || {};
  f.homeKind.value = h.kind || "none"; f.homePostcode.value = h.postcode || ""; f.homeP.value = h.p ?? "";
  f.homeOff.value = h.offpeak ?? ""; f.homePeak.value = h.peak ?? ""; f.homeOffStart.value = h.offStart || "00:30";
  f.homeOffEnd.value = h.offEnd || "05:30"; f.homeKw.value = h.kw ?? "";
  if (h.product && !state.octoFilled) f.homeProduct.innerHTML = `<option value="${esc(h.product)}" selected>${esc(h.productName || h.product)}</option>`;
  showHomeKind();
  $("#profile").showModal();
}
function readProfileForm() {
  const f = $("#profile-form");
  const num = (v, d) => (v === "" || Number.isNaN(+v) ? d : Math.max(0, +v));
  return {
    name: f.name.value.trim().slice(0, 40),
    connectors: [...f.querySelectorAll("input[name=conn]:checked")].map((i) => i.value),
    acKw: num(f.acKw.value, DEFAULT_PROFILE.acKw) || 2.3,
    dcKw: num(f.dcKw.value, DEFAULT_PROFILE.dcKw),
    kwh: Math.min(150, num(f.kwh.value, DEFAULT_PROFILE.kwh) || DEFAULT_PROFILE.kwh),
    memberships: [...document.querySelectorAll("#memberships .mrow")].map((r) => ({
      network: r.querySelector(".m-net").value.trim(),
      p_kwh: r.querySelector(".m-p").value === "" ? null : +r.querySelector(".m-p").value,
      fee: r.querySelector(".m-fee").value === "" ? null : +r.querySelector(".m-fee").value,
    })).filter((m) => m.network && m.p_kwh != null),
    home: readHomeForm(f),
  };
}
function readHomeForm(f) {
  const kind = f.homeKind.value, n = (v) => (v === "" || Number.isNaN(+v) ? null : +v);
  if (kind === "none") return null;
  const old = state.profile.home || {};
  const home = { kind, kw: n(f.homeKw.value) };
  if (kind === "octopus") {
    const opt = f.homeProduct.selectedOptions[0];
    Object.assign(home, { product: f.homeProduct.value, productName: opt ? opt.textContent.replace(/ \(.*\)$/, "") : "",
      postcode: f.homePostcode.value.trim().toUpperCase(),
      region: old.postcode === f.homePostcode.value.trim().toUpperCase() ? old.region : null });
  } else if (kind === "flat") home.p = n(f.homeP.value);
  else Object.assign(home, { offpeak: n(f.homeOff.value), peak: n(f.homePeak.value), offStart: f.homeOffStart.value, offEnd: f.homeOffEnd.value });
  return home;
}
/** Look up the Octopus region for the home postcode if needed. Returns an error message or null. */
async function resolveHome(p) {
  const h = p.home;
  if (!h) return null;
  if (h.kind === "flat" && h.p == null) return "Enter your home price per kWh.";
  if (h.kind === "tou" && (h.peak == null || h.offpeak == null)) return "Enter both peak and off-peak prices.";
  if (h.kind !== "octopus") return null;
  if (!h.product) return "Choose an Octopus tariff.";
  if (!h.postcode) return "Enter your home postcode so we can find your electricity region.";
  if (!h.region) {
    try { h.region = await octopusRegion(h.postcode); } catch { /* handled below */ }
    if (!h.region) return "Couldn't find the electricity region for that postcode (or Octopus is unreachable). Try again later.";
  }
  return null;
}
function applyProfile(p) {
  state.profile = { ...DEFAULT_PROFILE, ...p };
  saveProfile();
  // Connector filter follows the car (DC connectors hidden if the car can't rapid charge)
  state.settings.connectors = state.profile.connectors.filter((c) => state.profile.dcKw || !DC_STANDARDS.includes(c));
  if (!state.settings.connectors.length) state.settings.connectors = [...CONNECTORS];
  saveSettings(); renderConnectorChips(); renderProfileButton(); renderNetworks(); search();
}
function exportProfile() {
  const blob = new Blob([JSON.stringify({ app: "ev-charging-prices", version: 1, profile: readProfileForm() }, null, 2)], { type: "application/json" });
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: "ev-car-profile.json" });
  a.click(); URL.revokeObjectURL(a.href);
}
async function importProfile(file) {
  try {
    const data = JSON.parse(await file.text());
    const p = data.profile || data;
    if (typeof p !== "object" || !("acKw" in p)) throw new Error("not a profile file");
    state.profile = { ...DEFAULT_PROFILE, ...p, memberships: Array.isArray(p.memberships) ? p.memberships : [] };
    openProfile();
  } catch (e) { alert(`Couldn't import: ${e.message}`); }
}

// ------------------------------------------------------------------ location
async function locatePostcode(raw) {
  const pc = raw.trim().toUpperCase();
  if (!pc) return;
  setStatus(`Looking up ${pc}…`);
  const full = await fetch(`https://api.postcodes.io/postcodes/${encodeURIComponent(pc)}`).then((r) => r.json()).catch(() => null);
  let res = full?.status === 200 ? full.result : null;
  if (!res) { // try as an outward code (e.g. "G5")
    const out = await fetch(`https://api.postcodes.io/outcodes/${encodeURIComponent(pc.split(" ")[0])}`).then((r) => r.json()).catch(() => null);
    res = out?.status === 200 ? out.result : null;
  }
  if (!res) return setStatus(`Couldn't find postcode “${pc}”.`);
  state.here = { lat: res.latitude, lon: res.longitude, label: res.postcode || res.outcode };
  saveSettings(); search();
}
function locateGPS() {
  if (!navigator.geolocation) return setStatus("Location isn't available in this browser; enter a postcode.");
  setStatus("Finding your location…");
  navigator.geolocation.getCurrentPosition(
    (p) => { state.here = { lat: p.coords.latitude, lon: p.coords.longitude, label: "your location" }; saveSettings(); search(); },
    (e) => setStatus(`Couldn't get your location (${e.message}). Enter a postcode instead.`),
    { enableHighAccuracy: false, timeout: 15000, maximumAge: 300000 });
}

// ------------------------------------------------------------------ wiring
function switchTab(name) {
  document.querySelectorAll(".tabs button").forEach((b) => b.setAttribute("aria-selected", b.dataset.tab === name));
  document.querySelectorAll(".tab").forEach((t) => (t.hidden = t.id !== `tab-${name}`));
  if (name === "watched") renderWatched();
  if (name === "map") {
    if (!state.map) {
      state.map = L.map("map").setView([54.5, -3], 6);
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap contributors" }).addTo(state.map);
      state.layer = L.layerGroup().addTo(state.map);
    }
    setTimeout(() => { state.map.invalidateSize(); renderMap(); }, 50);
  }
}

function wire() {
  $("#gps").addEventListener("click", locateGPS);
  $("#where").addEventListener("submit", (e) => { e.preventDefault(); locatePostcode($("#postcode").value); });
  for (const id of ["radius", "minkw"]) {
    $(`#${id}`).addEventListener("change", (e) => { state.settings[id] = +e.target.value; saveSettings(); search(); });
  }
  for (const id of ["start", "sort"]) {
    $(`#${id}`).addEventListener("change", (e) => { state.settings[id] = e.target.value; saveSettings(); search(); });
  }
  $("#unknown").addEventListener("change", (e) => { state.settings.unknown = e.target.checked; saveSettings(); search(); });
  $("#connectors").addEventListener("change", () => {
    state.settings.connectors = [...document.querySelectorAll("#connectors input:checked")].map((i) => i.value);
    saveSettings(); search();
  });
  document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => switchTab(b.dataset.tab)));
  $("#results").addEventListener("click", (e) => {
    const star = e.target.closest(".star");
    if (star) { e.stopPropagation(); toggleWatch(state.results[+star.dataset.star]); return; }
    const li = e.target.closest(".result"); if (li) showDetail(+li.dataset.i);
  });
  $("#watched").addEventListener("click", (e) => {
    const star = e.target.closest(".star");
    if (star) { e.stopPropagation(); toggleWatch(state.watchRows[+star.dataset.star]).then(renderWatched); return; }
    const li = e.target.closest(".result"); if (li && !state.watchRows[+li.dataset.i].gone) showSite(state.watchRows[+li.dataset.i]);
  });
  $("#detail-body").addEventListener("click", (e) => {
    if (e.target.closest(".star") && state.detail) toggleWatch(state.detail).then(() => { if (!$("#tab-watched").hidden) renderWatched(); });
  });
  $("#places").addEventListener("click", (e) => {
    const go = e.target.closest(".place-go"), del = e.target.closest(".place-del");
    if (go) { const p = state.places[+go.dataset.place]; state.here = { lat: p.lat, lon: p.lon, label: p.name }; saveSettings(); renderPlaces(); search(); }
    else if (del) { state.places.splice(+del.dataset.place, 1); writeLS(PLACES_KEY, state.places); renderPlaces(); }
    else if (e.target.id === "place-save") savePlace();
  });
  $("#results").addEventListener("keydown", (e) => { if (e.key === "Enter") { const li = e.target.closest(".result"); if (li) showDetail(+li.dataset.i); } });

  // profile dialog
  $("#profile-btn").addEventListener("click", openProfile);
  $("#add-membership").addEventListener("click", () => $("#memberships").insertAdjacentHTML("beforeend", membershipRow()));
  $("#memberships").addEventListener("click", (e) => { if (e.target.classList.contains("m-del")) e.target.closest(".mrow").remove(); });
  $("#profile-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const p = readProfileForm(), err = await resolveHome(p);
    if (err) { alert(err); return; }
    applyProfile(p); $("#profile").close();
  });
  $("#profile-form").homeKind.addEventListener("change", showHomeKind);
  $("#profile-cancel").addEventListener("click", () => {
    if (state.firstRun) applyProfile(state.profile); // "use defaults" on first run
    $("#profile").close();
  });
  $("#profile-export").addEventListener("click", exportProfile);
  $("#profile-import").addEventListener("change", (e) => { if (e.target.files[0]) importProfile(e.target.files[0]); e.target.value = ""; });
}

async function init() {
  loadSettings(); wire();
  try {
    [state.manifest, state.cards] = await Promise.all([getJSON("manifest.json"), getJSON("cards.json")]);
    state.reliability = await fetch("data/reliability.json").then((r) => (r.ok ? r.json() : null)).catch(() => null);
  } catch (e) {
    return setStatus(`Couldn't load charger data (${e.message}).`);
  }
  renderNetworks(); renderAbout(); renderWatchCount(); renderPlaces();
  setTimeout(prefetchPlaces, 4000);
  if (state.firstRun) openProfile();
  const pc = new URLSearchParams(location.search).get("pc"); // shareable link: ?pc=G5+8DU
  if (pc) { $("#postcode").value = pc; locatePostcode(pc); }
  else if (state.here) search();
  else setStatus("Tap “Near me” or enter a postcode to find the cheapest chargers.");
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
}
init();
