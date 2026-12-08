// EV Charging Prices — client. Data is built daily by tools/build_data.py into data/build/.
import { energyNow, haversineMi, sessionCost, slotIndex } from "./pricing.js";

const DATA = "data/build/";
const CONNECTORS = ["Type 2", "CCS", "CHAdeMO", "3-pin"];
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const SETTINGS_KEY = "evp.settings.v1";

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const state = {
  manifest: null, cards: null, tiles: new Map(), tariffs: new Map(),
  here: null, // {lat, lon, label}
  settings: { radius: 5, minkw: 0, kwh: 30, sort: "price", unknown: false, connectors: [...CONNECTORS], here: null },
  results: [], map: null, layer: null,
};

// ------------------------------------------------------------------ settings
function loadSettings() {
  try { Object.assign(state.settings, JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}")); } catch { /* ignore */ }
  const s = state.settings;
  $("#radius").value = s.radius; $("#minkw").value = s.minkw; $("#kwh").value = s.kwh;
  $("#sort").value = s.sort; $("#unknown").checked = s.unknown;
  $("#connectors").innerHTML = CONNECTORS.map((c) =>
    `<label class="chip"><input type="checkbox" value="${c}" ${s.connectors.includes(c) ? "checked" : ""}> ${c}</label>`).join("");
  state.here = s.here;
}
function saveSettings() { localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...state.settings, here: state.here })); }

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

// ------------------------------------------------------------------ search
async function search() {
  if (!state.here || !state.manifest) return;
  const s = state.settings, here = state.here;
  const dLat = s.radius / 69, dLon = s.radius / (69 * Math.cos(here.lat * Math.PI / 180));
  const keys = [];
  for (let la = Math.floor(here.lat - dLat); la <= Math.floor(here.lat + dLat); la++)
    for (let lo = Math.floor(here.lon - dLon); lo <= Math.floor(here.lon + dLon); lo++) keys.push(`${la}_${lo}`);
  setStatus(`Searching within ${s.radius} miles of ${here.label}…`);
  const sites = (await Promise.all(keys.map(tile))).flat();
  const slot = slotIndex();
  const out = [];
  for (const site of sites) {
    const dist = haversineMi(here, { lat: site.la, lon: site.lo });
    if (dist > s.radius) continue;
    const groups = site.c.filter((g) => (g.kw || 0) >= s.minkw && (s.connectors.includes(g.s) || !CONNECTORS.includes(g.s) && s.connectors.length === CONNECTORS.length));
    if (!groups.length) continue;
    const tariffs = await tariffsFor(site.f);
    let best = null;
    for (const g of groups) {
      const p = g.t ? tariffs[g.t] : null;
      if (!p) continue;
      const cost = sessionCost(p, g.kw, s.kwh, slot);
      if (cost == null) continue;
      const eff = cost / s.kwh;
      if (!best || eff < best.eff) best = { eff, cost, now: energyNow(p, slot), g, p };
    }
    if (!best && !s.unknown) continue;
    out.push({ site, dist, best, groups });
  }
  out.sort(s.sort === "dist" ? (a, b) => a.dist - b.dist
    : (a, b) => (a.best?.eff ?? 1e9) - (b.best?.eff ?? 1e9) || a.dist - b.dist);
  state.results = out;
  const priced = out.filter((r) => r.best).length;
  setStatus(out.length ? `${out.length} chargers within ${s.radius} mi of ${here.label} · ${priced} with live prices`
    : `No matching chargers within ${s.radius} mi of ${here.label}. Try a bigger radius, or see “Other networks”.`);
  renderList(); renderMap();
}

// ------------------------------------------------------------------ rendering
const fmtP = (p) => (p == null ? "?" : p < 10 ? p.toFixed(1) : Math.round(p)) + "p";
const fmtGBP = (pence) => "£" + (pence / 100).toFixed(2);
const band = (eff) => (eff == null ? "unknown" : eff < 45 ? "cheap" : eff < 65 ? "mid" : "dear");

function badges(r) {
  const out = [];
  const flags = r.best?.p.flags || [];
  if (r.best) out.push(`<span class="badge live" title="From the operator's statutory open-data feed">live feed</span>`);
  else out.push(`<span class="badge unk">price unknown</span>`);
  if (flags.includes("vat_assumed")) out.push(`<span class="badge warn" title="Feed omits VAT; 20% added">VAT assumed</span>`);
  if (flags.includes("suspect_price")) out.push(`<span class="badge warn" title="Price outside the normal range – check on site">check price</span>`);
  if (flags.includes("free")) out.push(`<span class="badge" title="Feed lists 0p/kWh">free?</span>`);
  const bad = r.groups.reduce((n, g) => n + (g.bad || 0), 0), all = r.groups.reduce((n, g) => n + g.n, 0);
  if (bad) out.push(`<span class="badge bad" title="Reported faulty at last data build">${bad}/${all} faulty</span>`);
  return out.join("");
}
function connectorSummary(groups) {
  return groups.map((g) => `${g.n}× ${esc(g.s)}${g.kw ? ` ${g.kw} kW` : ""}`).join(" · ");
}

function renderList() {
  const s = state.settings;
  $("#results").innerHTML = state.results.slice(0, 200).map((r, i) => `
    <li class="result ${band(r.best?.eff)}" data-i="${i}" tabindex="0">
      <div class="price"><strong>${fmtP(r.best?.eff)}</strong><small>/kWh</small>
        ${r.best ? `<span class="cost">${fmtGBP(r.best.cost)} for ${s.kwh} kWh</span>` : ""}</div>
      <div class="info">
        <h3>${esc(r.site.n)}</h3>
        <p class="meta">${esc(r.site.op)} · ${r.dist.toFixed(1)} mi${r.site.pc ? ` · ${esc(r.site.pc)}` : ""}</p>
        <p class="cons">${connectorSummary(r.groups)}</p>
        <p class="badges">${badges(r)}</p>
      </div>
    </li>`).join("");
}

function renderMap() {
  if (!state.map || !state.here) return;
  state.layer.clearLayers();
  const colours = { cheap: "#15803d", mid: "#d97706", dear: "#b91c1c", unknown: "#6b7280" };
  const pts = [[state.here.lat, state.here.lon]];
  L.circleMarker([state.here.lat, state.here.lon], { radius: 7, color: "#1d4ed8", fillOpacity: 1 }).addTo(state.layer).bindTooltip("You");
  state.results.forEach((r, i) => {
    const m = L.circleMarker([r.site.la, r.site.lo], { radius: 8, weight: 1, color: "#fff", fillColor: colours[band(r.best?.eff)], fillOpacity: 0.9 });
    m.bindTooltip(`${fmtP(r.best?.eff)} · ${esc(r.site.n)}`);
    m.on("click", () => showDetail(i));
    m.addTo(state.layer);
    pts.push([r.site.la, r.site.lo]);
  });
  state.map.fitBounds(pts, { padding: [30, 30], maxZoom: 14 });
}

function bandsTable(p) {
  if (!Array.isArray(p.e)) return "";
  // Collapse each day's 48 slots into runs of equal price
  const rows = DAYS.map((d, di) => {
    const runs = [];
    for (let s = 0; s < 48; s++) {
      const v = p.e[di * 48 + s];
      if (runs.length && runs.at(-1).v === v) runs.at(-1).end = s + 1; else runs.push({ v, start: s, end: s + 1 });
    }
    const hhmm = (s) => `${String(Math.floor(s / 2)).padStart(2, "0")}:${s % 2 ? "30" : "00"}`;
    return `<tr><th>${d}</th><td>${runs.map((r) => `${hhmm(r.start)}–${hhmm(r.end % 48)} ${fmtP(r.v)}`).join("<br>")}</td></tr>`;
  });
  return `<table class="bands"><caption>Energy price by time (UK time)</caption>${rows.join("")}</table>`;
}

async function showDetail(i) {
  const r = state.results[i];
  const site = r.site, tariffs = await tariffsFor(site.f);
  const feed = state.manifest.feeds.find((f) => f.id === site.f);
  const slot = slotIndex();
  const groupRows = site.c.map((g) => {
    const p = g.t ? tariffs[g.t] : null;
    const parts = p ? [
      `${fmtP(energyNow(p, slot))}/kWh now`,
      p.f ? `${fmtGBP(p.f)} per session` : "",
      p.t ? `${fmtGBP(p.t)}/hour` : "",
      ...(p.idle || []).map((x) => `${fmtGBP(x.p_per_hr)}/hr after ${x.after_min} min`),
    ].filter(Boolean).join(" · ") : "price not published";
    return `<li><strong>${g.n}× ${esc(g.s)}${g.kw ? ` ${g.kw} kW` : ""}</strong>${g.bad ? ` <span class="badge bad">${g.bad} faulty</span>` : ""}<br>${parts}</li>`;
  }).join("");
  const nav = `https://www.google.com/maps/dir/?api=1&destination=${site.la},${site.lo}`;
  $("#detail-body").innerHTML = `
    <h2>${esc(site.n)}</h2>
    <p class="meta">${esc(site.op)} · ${esc(site.a || "")} ${esc(site.pc || "")}</p>
    <p class="badges">${badges(r)}</p>
    <ul class="groups">${groupRows}</ul>
    ${r.best ? bandsTable(r.best.p) : ""}
    <p><a class="btn primary" href="${nav}" target="_blank" rel="noopener">Directions</a></p>
    <p class="small">Prices include VAT and are the operator's published price (contactless/ad-hoc where the feed distinguishes it).
      Session estimate assumes ~80% of connector power and the price at the start time.
      Source: ${esc(feed?.name || site.f)} open data, fetched ${feed?.updated ? new Date(feed.updated).toLocaleString("en-GB") : "?"}.
      Always check the price on the charger before starting.</p>`;
  $("#detail").showModal();
}

function renderNetworks() {
  const c = state.cards;
  if (!c) return;
  const rows = c.networks.map((n) => {
    const price = n.adhoc_contactless_p_kwh != null ? `${n.adhoc_contactless_p_kwh}p contactless`
      : (n.app_rates || []).map((r) => `${r.p_kwh}p ${esc(r.label)}`).join(", ") || "price not known";
    const extra = (n.app_rates || []).length && n.adhoc_contactless_p_kwh != null
      ? `<br><small>App: ${n.app_rates.map((r) => `${r.p_kwh}p ${esc(r.label)}${r.start ? ` ${r.start}–${r.end}` : ""}`).join(", ")}</small>` : "";
    const mem = (n.memberships || []).map((m) => `<br><small>${esc(m.name)}: £${m.monthly_fee_gbp}/month → ~${m.typical_p_kwh}p</small>`).join("");
    return `<li class="card"><h3>${esc(n.name)} <span class="badge ${n.verified ? "live" : "warn"}">${n.verified ? `verified ${esc(n.verified_on)}` : "unverified"}</span></h3>
      <p><strong>${price}</strong>${extra}${mem}</p><p class="small">${esc(n.notes || "")} <a href="${esc(n.source_url)}" target="_blank" rel="noopener">source</a></p></li>`;
  }).join("");
  const b = c._benchmark;
  $("#networks").innerHTML = `
    <p class="small">These networks don't publish usable open data yet, so their chargers aren't on the map. Prices are typical national pay-as-you-go rates.
    UK average (Zapmap, ${esc(b.month)}): <strong>${b.avg_adhoc_p_kwh.standard}p</strong> standard, <strong>${b.avg_adhoc_p_kwh.rapid_ultra}p</strong> rapid.</p>
    <ul class="cards">${rows}</ul>`;
}

function renderAbout() {
  const m = state.manifest;
  const rows = m.feeds.map((f) => `<tr><td>${esc(f.name)}</td><td>${f.ok ? "✅" : "⚠️ stale"}</td><td>${f.sites ?? "-"}</td>
    <td>${f.sites_priced ?? "-"}</td><td>${f.updated ? new Date(f.updated).toLocaleDateString("en-GB") : "never"}</td></tr>`).join("");
  $("#about").innerHTML = `
    <p>Data rebuilt ${new Date(m.generated).toLocaleString("en-GB")} · ${m.total_sites.toLocaleString()} sites.</p>
    <table class="feeds"><thead><tr><th>Source</th><th>Status</th><th>Sites</th><th>Priced</th><th>Updated</th></tr></thead><tbody>${rows}</tbody></table>
    <p class="small">Operators must publish this data under the Public Charge Point Regulations 2023 (OCPI 2.2.1), licensed under the
    <a href="https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/" target="_blank" rel="noopener">Open Government Licence v3.0</a>.
    Many networks (Tesla, InstaVolt, BP Pulse, Shell, IONITY, GRIDSERVE…) aren't included yet; see “Other networks”.
    Postcode lookup by <a href="https://postcodes.io" target="_blank" rel="noopener">postcodes.io</a>. Map © OpenStreetMap contributors.</p>
    <p class="small">Settings are stored only on this device.</p>`;
}

function setStatus(t) { $("#status").textContent = t; }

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
  for (const id of ["radius", "minkw", "kwh", "sort"]) {
    $(`#${id}`).addEventListener("change", (e) => { state.settings[id] = id === "sort" ? e.target.value : +e.target.value; saveSettings(); search(); });
  }
  $("#unknown").addEventListener("change", (e) => { state.settings.unknown = e.target.checked; saveSettings(); search(); });
  $("#connectors").addEventListener("change", () => {
    state.settings.connectors = [...document.querySelectorAll("#connectors input:checked")].map((i) => i.value);
    saveSettings(); search();
  });
  document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => switchTab(b.dataset.tab)));
  $("#results").addEventListener("click", (e) => { const li = e.target.closest(".result"); if (li) showDetail(+li.dataset.i); });
  $("#results").addEventListener("keydown", (e) => { if (e.key === "Enter") { const li = e.target.closest(".result"); if (li) showDetail(+li.dataset.i); } });
}

async function init() {
  loadSettings(); wire();
  try {
    [state.manifest, state.cards] = await Promise.all([getJSON("manifest.json"), getJSON("cards.json")]);
  } catch (e) {
    return setStatus(`Couldn't load charger data (${e.message}).`);
  }
  renderNetworks(); renderAbout();
  if (state.here) search(); else setStatus("Tap “Near me” or enter a postcode to find the cheapest chargers.");
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
}
init();
