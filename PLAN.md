# UK EV Charging Price Finder — Plan

*Drafted 2026-12-08. Data-landscape facts verified against sources listed at the end; the operator-feed picture changes month to month, so Phase 0 re-verifies it before any build.*

## 1. Goal

A personal PWA that answers: **"Where is the cheapest place to charge near me (or on this route), right now, for my car and the ways I'm willing to pay?"**, with honest labels on how fresh and trustworthy each price is.

Non-goals (for now): payment, booking, route planning with battery modelling, a public product.

---

## 2. The UK data landscape (what makes this possible, and what limits it)

### 2.1 The law: Public Charge Point Regulations 2023 (SI 2023/1168)

| Rule | What it means for us |
|---|---|
| **Open data** (from 24 Nov 2024) applies to **every public charge point**. No power threshold, but 3-pin-type points only owe reference data. | In principle, every public charger's location, connectors, **tariffs** and live status must be published. |
| Format: **OCPI 2.2.1** Location / EVSE / Connector / **Tariff** objects, machine-readable | One parser family should cover most feeds. |
| Licence: **Open Government Licence v3**, free, with no T&Cs on *use of the data* (T&Cs on *means of access*, such as API keys, are allowed) | Data may be cached and republished. Operators can still make us register for a key. |
| Tariff `price` is **excl. VAT**, with a separate VAT % | Public charging VAT is 20%; we must add it ourselves. |
| Live status must update **within 30 s** of a change | Availability is feasible for feeds that publish status. |
| **Price transparency (Reg 11):** max price shown in **p/kWh, including all fixed/connection/transaction fees**, viewable without a contract | The **ad-hoc p/kWh price** is a legally anchored, comparable number. This is our primary metric. |
| **Contactless:** required on new ≥8 kW and existing ≥50 kW points | "Contactless, no account" is a realistic default pay mode. |
| 99% reliability across each operator's ≥50 kW network, published on their website | Optional "reliability" badge per operator. |

**There is no central government feed.** The National Chargepoint Registry closed in Nov 2024 and nothing free replaced it. Zapmap is the de-facto aggregator, but it is commercial and has no public developer API. **We aggregate operator feeds ourselves.**

### 2.2 Reality check: who actually publishes (community register, Oct 2026)

Of the ~65 UK networks/platforms surveyed: **9 open & working, ~20 need a key, ~32 no feed found.** Compliance is patchy and many big names have no feed.

**Tier A: keyless, tariffs present (start here)**
| Network | Endpoint | Notes |
|---|---|---|
| char.gy | `https://char.gy/open-ocpi/` | ~6k locations, numeric kWh tariffs. Page-size bug noted. |
| ChargePlace Scotland | `info.smartcharging.uk/public_feed/locations/2463` | Partial Scotland only (4 councils moved to EZO). |
| Evolt (SWARCO) | `info.smartcharging.uk/public_feed/locations/3666` | Same platform as CPS. |
| PoGo Charge | `info.smartcharging.uk/public_feed/locations/4009` | Same platform. |
| Urban Fox | `https://api.urbanfox.network/api/opendata/` | Has an OpenAPI spec. |
| Arnold Clark | `api.fuuse.io/opendata/<tenant-id>/` | Fuuse platform. Tariffs patchy. |
| 3ti | `api.fuuse.io/opendata/` | Was failing Oct 2026. |
| GeniePoint | `https://opendata.geniepoint.co.uk/` | Tariff refs only. Was failing Oct 2026. |
| Monta (platform) | `public-api.monta.com/api/v1/open-data/` | Tariff refs only. Overlaps other CPOs. |

**Tier B: free key on request, mostly via the Eco-Movement gateway**
`https://open-chargepoints.com/api/ocpi/cpo/2.2.1/` is one gateway with one token per operator (header `Authorization: Token <key>`):
- **IONITY, EVYVE, Source EV**: numeric GBP tariffs with explicit VAT confirmed.
- **BP Pulse, Shell Recharge, ubitricity, Allego, Blink, ChargePoint CMS**: tokens issued to others, but tariffs not yet verified.

Other key-based feeds:
- **GRIDSERVE**: `api.gridserve.com/ocpi/v1/` returns the whole network as one ~2 MB array, with a limit of 1 req per 30 s.
- **Fastned**: `uk-public.api.fastned.nl/...`. Its fair-use terms require attribution.
- **Osprey**: Basic auth, one ~1.8 MB object. Its tariffs are non-OCPI.
- **Evology**: tiny network.

**Tier C: impractical or pending**
- **InstaVolt**: signed agreement, OCPI 2.1.1, 96 calls/day. No credentials issued as of Oct.
- **Believ**: 100 calls/day, single-EVSE lookup only, so it can't list the network.
- **Weev**: no network listing.
- **Wenea**: bulk ZIP.
- **Clenergy / EV Dot**: published but large.
- **MFG EV Power**: timing out.

**Tier D: no feed found (biggest gap)**
**Tesla Superchargers, Pod, Mer, Connected Kerb, Be.EV, E.ON Drive, Applegreen, ESB, EZO, JOLT, Sainsbury's (on request), TotalEnergies/Source London, SureCharge, Trojan** and others.

➡ **Consequence:** live-feed coverage is good for some rapid networks (IONITY, GRIDSERVE, Fastned, Osprey, BP, Shell) and for some on-street networks (char.gy, Urban Fox, ubitricity), but **we need a fallback for the rest.**

### 2.3 Fallback and complementary sources

| Source | Use | Cost |
|---|---|---|
| **Open Charge Map API** (free key) | Locations and connectors for networks with no feed. Price text is free-form and often stale, so treat it as "unverified". | Free |
| **Curated "network price card"** (our own JSON) | Many networks use **flat national ad-hoc pricing** (e.g. InstaVolt, Tesla non-member, Pod rapid). One hand-maintained row per network, with `source_url` and `verified_on`, covers thousands of chargers. | Free; ~15 min/month |
| **Octopus Energy API** (public products endpoint, no key) | Half-hourly Agile / Intelligent Go / Go rates to compare against **home charging** (5% VAT). | Free |
| Zapmap / TomTom EV API | Only if we ever want completeness and are willing to pay. | Paid, not planned |

---

## 3. Product design

### 3.1 Core question model
"Cheapest" = **lowest effective p/kWh inc. VAT** for a session defined by:
- **Location**: GPS, postcode, or saved places (home, work, parents').
- **Radius**: e.g. 5 / 10 / 25 miles.
- **Car profile**: connector (CCS2 / Type 2 / CHAdeMO), max AC kW, max DC kW, typical session kWh (e.g. 40 kWh).
- **Pay modes I accept**: contactless ad-hoc (default), plus memberships I hold (e.g. IONITY Passport, Tesla membership, Osprey app, BP Pulse subscription).
- **Time**: now, or a planned time (tariffs can vary by time of day).
- **Speed filter**: any / ≥7 kW / ≥50 kW / ≥150 kW.

### 3.2 Screens
1. **Nearby list (default):** sorted by effective p/kWh. Each row shows network, distance, max kW, live status (if known), a **price confidence badge**, and estimated £ for my typical session.
2. **Map:** Leaflet + OSM tiles, with pins colour-coded by price band.
3. **Site detail:** all connectors, the full tariff breakdown (energy / time / flat / idle fees), the source and age of the data, and links to the operator and to Google/Apple Maps navigation.
4. **Home vs public:** "Charging at home tonight 23:30–05:30 ≈ 7p/kWh vs cheapest nearby rapid 59p/kWh".
5. **Settings:** car profile, memberships, saved places, home tariff.
6. **Watchlist and alerts (later):** price-drop alerts on favourite sites, e.g. "rapid under 50p within 10 mi".

### 3.3 Price confidence (shown on every price)
| Badge | Meaning |
|---|---|
| 🟢 Live feed | From a statutory OCPI tariff, fetched within the last 24 h |
| 🟡 Network card | From our curated flat network price, verified on a given date |
| 🟠 Community | Open Charge Map free text, or our own note |
| ⚪ Unknown | Location known, price not known |

---

## 4. Architecture

Same proven pattern as Claude_Mountains / Conference_Finder: **static PWA on GitHub Pages + scheduled GitHub Action that builds data files.** No server, no running cost.

```
GitHub Action (cron)
  ├─ fetchers/ (one adapter per feed or platform: OCPI generic, smartcharging, fuuse, eco-movement, gridserve, osprey…)
  ├─ normalise → common schema
  ├─ dedupe (same operator + <30 m, or OCM↔feed match)
  ├─ tariff engine → precomputed "effective p/kWh" per pay-mode × time band
  ├─ merge network price cards + OCM fallback
  └─ write data/ as gzip-friendly tiles + manifest + run report
                ↓ commit / Pages deploy
PWA (index.html, app.js, sw.js)
  ├─ loads only the tiles near the user (lazy)
  ├─ re-ranks client-side for user profile/time
  └─ Octopus API called client-side for home rates
```

### 4.1 Key decisions
- **Language for the fetchers: Python** (httpx + pydantic), with a `tests/fixtures/` folder of saved feed samples.
- **Secrets:** operator API keys go in GitHub Actions secrets, never in the repo. Feeds that need a key are skipped cleanly if the key is missing.
- **Refresh cadence:** tariffs and locations **daily** (prices change rarely, and daily respects InstaVolt/GRIDSERVE-style limits). Live status is **not** in v1, because GitHub cron can't do 30 s freshness. If wanted later, add a tiny Cloudflare Worker that proxies a keyless feed's status for a single site on demand.
- **Repo visibility:** a public repo is fine. All data is OGL, and Fastned's attribution goes in the About page. **Check each key's T&Cs before republishing that operator's data publicly.** If a feed forbids redistribution, keep its output in a private repo or skip it.
- **Data size:** ~70k+ GB connectors in total. Split into geographic tiles (e.g. 0.25° grid) so the phone downloads only nearby tiles.

### 4.2 Common schema (sketch)
```json
{
  "id": "gridserve:GB*GSV*E123",
  "operator": "GRIDSERVE", "network_slug": "gridserve",
  "name": "Braintree Electric Forecourt", "lat": 51.87, "lon": 0.58,
  "postcode": "CM77 8YH", "access": "24/7",
  "evses": [{ "connectors": [{ "std": "CCS2", "kw": 350, "tariff_ids": ["T1"] }], "status": "AVAILABLE", "status_at": "…" }],
  "tariffs": { "T1": { "elements": [ … OCPI tariff elements … ], "currency": "GBP" } },
  "price": { "adhoc_p_kwh_inc_vat": 79.0, "min_p_kwh": 59.0, "fees": ["idle 50p/min after 45 min"] },
  "source": "feed", "fetched_at": "2026-12-08T03:00Z", "confidence": "live"
}
```

### 4.3 Tariff engine (the hardest piece of logic)
OCPI tariffs have elements made of `ENERGY` (per kWh), `TIME` (per hour charging), `PARKING_TIME` (idle), and `FLAT` (per session). Each element can carry restrictions: time of day, day of week, date range, min/max kWh, min/max power, min/max duration, and reservation.

- Implement `session_cost(tariff, kwh, avg_kw, start_time) → £ inc VAT`, then `effective_p_kwh = cost / kwh`.
- Default scenario: the user's typical kWh at min(charger kW, car kW) × 0.7 average, starting now.
- Unit-test against the worked examples in the OCPI 2.2.1 spec, plus real tariffs captured from IONITY / EVYVE / char.gy.
- Membership tariffs: OCPI has no standard "member" flag, so ad-hoc vs member pricing is usually in separate tariff objects or tariff `type` values (`AD_HOC_PAYMENT`, `PROFILE_*`, `REGULAR`). Map these per operator and fall back to network cards for subscriptions.

---

## 5. Phased delivery

### Phase 0: Verify data access (≈1–2 evenings, partly waiting on emails)
- [x] Probe every Tier A endpoint, save one fixture each, and record which return numeric tariffs today. Done 2026-12-08 (`tools/probe_feeds.py`, `docs/feeds.md`).
- [ ] Request keys (see `docs/key-requests.md`). **You submit these forms**, since they need your name and email.
- [ ] Check the T&Cs of each key for redistribution and attribution.
- [ ] Get a free Open Charge Map key.
- [~] Draft the network price cards (`data/network_cards.json`). InstaVolt is verified from the operator page. The others are indicative third-party figures still to verify against operator sites.
- [x] Output: `docs/feeds.md`, our own generated register.

**Phase 0 probe results (2026-12-08):**

| Feed | Result | Quirks to handle in adapters |
|---|---|---|
| char.gy (6,201 locations) | ✅ usable | Tariffs carry **no VAT field**, so whether prices include VAT is unconfirmed. Time-of-day bands. Stray EUR/USD tariffs (UK sites link to the GBP one). Non-OCPI status `WORKING`. No kW, so derive it from V×A. |
| ChargePlace Scotland (1,477) | ✅ usable | Tariffs at `/locations/{id}/tariffs`. Broken `Link` header, so page by offset. VAT 20 given. FLAT + TIME components common. |
| Evolt (723) | ✅ usable | Same platform as CPS. Many `UNKNOWN` statuses. |
| PoGo (163) | ⚠️ prices unlinkable | Connector `tariff_ids` don't match any published tariff (tariff list last updated Nov 2024). Use a price card. |
| Urban Fox (138) | ✅ usable | VAT declared **0.0**, likely meaning VAT-inclusive prices. Verify against their site. No kW, so derive it. |
| GeniePoint (281) | ✅ usable | Rich tariffs: AD_HOC_PAYMENT vs REGULAR types, every restriction key present, ENERGY+TIME+FLAT+PARKING_TIME. Best test case for the tariff engine. |
| Monta (platform) | ⚠️ locations only | No tariffs endpoint. Page 1 mostly `REMOVED` EVSEs and some non-GB sites, so filter both. |
| Arnold Clark (Fuuse) | ❌ | Path 404, then Cloudflare rate-limit. Retry with the correct path later. |

Coverage today, without keys: ~9k locations, mostly on-street/destination AC plus GeniePoint rapids. **Rapid coverage depends on the Tier B keys and the price cards.**
Sanity benchmark: Zapmap Nov 2026 average PAYG is 54p (standard) and 83p (rapid/ultra), so flag feed prices far outside 10–120p.

### Phase 1: MVP, nearby & cheapest (≈ a weekend)
- [x] Generic OCPI 2.2.1 fetcher (offset / cursor / whole-network paging, retry with backoff) and normaliser: `tools/build_data.py`.
- [x] Tariff → price profile engine, tested (`tools/ocpi_tariff.py`). Output is VAT-inclusive pence: a flat p/kWh, or a 7×48 half-hour grid for time-of-day tariffs, plus flat, time and idle/overstay fees. Ad-hoc tariffs are preferred when a connector lists several.
- [x] Network price cards shown in an "Other networks" tab. OCM fallback locations are deferred until there's a key.
- [x] Daily Action (`.github/workflows/build-data.yml`, 03:17 UTC) builds 1° tiles plus per-feed tariff files and commits them. A failing feed keeps its last good data.
- [x] PWA: GPS/postcode (postcodes.io) → list sorted by effective p/kWh for an N-kWh session starting now; map (Leaflet/OSM, price-coloured); connector, speed and radius filters; badges (live feed, VAT assumed, check price, faulty); detail view with time-band table, fees and directions; data-status tab.
- [ ] Deploy to GitHub Pages and test on your phone.
- [ ] char.gy (6,201 sites, mostly London/South) missing from the first build: rate-limited during local development. Pause set to 5 s; the Action should fill it in.

First build (2026-12-08, without char.gy): 5,182 GB sites; 2,242 priced (CPS 1,199, Evolt 626, GeniePoint 279, Urban Fox 138); Monta 2,603 location-only; PoGo 159 unpriced.
Known MVP simplifications: the session estimate uses the price at the start time and ~80% of connector power; kWh/power-restricted energy prices are skipped (flag `conditional_energy`); dates on restrictions are ignored; no dedupe yet (Monta overlaps).

### Phase 2: Full tariffs & key-based feeds (≈ a week of evenings)
**Done 2026-12-08:**
- [x] In-app car profile (stored on device, export/import, first-run setup): connectors, max AC kW, max DC kW, typical top-up kWh, memberships (network + p/kWh + monthly fee).
- [x] Session simulator (`pricing.js`, tested): 5-minute steps at the car's real speed (DC ×0.75 taper, AC ×0.95), price per step so sessions crossing time bands are right, chosen start time.
- [x] Duration-triggered fees modelled. CPS/Evolt publish overstay penalties (e.g. £30 if 60+ min, £60/h after 1 h) that Phase 1 ignored. Parking (PARKING_TIME) is kept separate as a note.
- [x] Memberships override the energy price where cheaper; shown on the "Other networks" cards too.
- [x] Shareable search link `?pc=POSTCODE`. Headless Edge used for UI checks (`msedge --headless=new --screenshot/--dump-dom`).
- Power/kWh-conditional energy prices: none in current data, deferred until the keyed feeds arrive.

**Done 2026-12-09 (overnight run, see `docs/overnight-report-2026-12-09.md`):**
- [x] Dedupe across feeds (`dedupe()` in `build_data.py`, tests in `tests/test_dedupe.py`): same operator, or similar name/same postcode, within 30 m; never within one feed; no chaining. Keeps the priced, then richer, record; dropped ids go in an optional `dup` field. Against the 2026-12-08 data it removes ~173 duplicates (mostly Monta re-publishing Urban Fox). Feed records always beat OCM estimates.
- [x] Failure alerts: `tools/feed_alerts.py` runs after each build and opens one `feed-failure` issue per failing feed (comments if already open, closes on recovery). GeniePoint was OK in the 2026-12-08 23:30 Actions run, so no header changes were needed.
- [x] Keyed-feed quirks: GRIDSERVE single request with a 30 s floor on retries (`min_interval`); Osprey `paging = "bundle"` reads `locations[]` and tries `tariffs[]` as camelCase OCPI, skipping unknown shapes; Eco-Movement tariffs URL keeps its trailing slash. **Untested live** (no keys): hand-written fixtures in `tests/fixtures/*_handmade.json`.
- [x] Open Charge Map adapter (`tools/ocm.py`, feed id `ocm`, secret `KEY_OCM`): GB locations for networks with no feed, priced from the network cards and shown as grey hatched "estimate" sites. **Untested against the live API** (no key yet); built to the documented v3 shape.

**Remaining:**
- [ ] Full tariff engine with restrictions (kWh/power-conditional prices, dates).
- [ ] Get the keys (owner), then check the keyed adapters against real responses and each key's T&Cs before setting `public_ok`.

### Phase 3: Home vs public, history, alerts
- [x] Home tariff in the car profile (2026-12-09): Octopus product picker (public API, region from postcode via grid-supply-points, rates cached 3 h in localStorage) or manual flat / peak-off-peak. "Charge at home instead?" card compares the cheapest timer window in the next 36 h with the cheapest public charger. Octopus calls were tested against mocked responses only (the API is blocked from the dev sandbox), so check it on a phone.
- [x] Price history (2026-12-09): `tools/history.py` writes `data/history/<feed>.json` (tariff/site price changes with dates, plus a daily min/median per feed) and a snapshot in `data/history/_state/`. Only the workflow writes these. Site detail shows "Price changed on <date> from X to Y". No sparkline yet.
- [x] Watchlist (2026-12-09): star chargers, "Watched" tab, "price changed since your last visit" badges (localStorage).
- [ ] Future: Web Push alerts for watched sites. Needs a server (a VAPID key plus a small Worker), so it needs the owner. In-app badges cover v1.
- [ ] Future (needs the owner): route mode ("cheapest ≥150 kW within 3 mi of my route to X") using OSRM / OpenRouteService.

### Phase 4: Nice-to-haves
- [x] "Report a wrong price" button in site detail: opens a prefilled GitHub new-issue page (site id, name, shown price, date, source). No backend.
- [x] Saved places (Home, Work…) as quick chips; their tiles and tariffs are prefetched into a separate service-worker data cache (`evp-data-v1`) for offline use.
- [~] Operator reliability badge from `data/reliability.json` (only figures verified on operators' own sites; see that file).
- [ ] Needs the owner: live availability on demand via a Cloudflare Worker proxy (needs a Cloudflare account).
- [ ] Needs the owner: route mode and push notifications (see Phase 3).

---

## 6. Risks & mitigations

| Risk | Mitigation |
|---|---|
| Big networks (Tesla, InstaVolt, Pod…) have no usable feed | Network price cards with a verified-on date, plus a monthly reminder to re-check |
| Feeds break, change shape or time out (3ti, GeniePoint, MFG did in Oct) | Per-feed isolation; keep the last good data with a "stale" badge; failure issue raised automatically |
| Tariff data is present but wrong or incomplete (references only, no VAT) | Confidence badges; validation rules (e.g. flag p/kWh outside 5–120p); fall back to the card |
| Key T&Cs restrict redistribution | Per-feed `public_ok` flag; private build for restricted feeds |
| Ad-hoc vs member price ambiguity | Default to ad-hoc contactless (the legally displayed max price); memberships are opt-in |
| Duplicate sites across platforms and OCM | Operator + 30 m proximity matching; prefer feed > card > OCM |
| GitHub Pages size or Action minutes | Tiled, minified JSON; daily runs only (well within free limits) |

---

## 7. Decisions (2026-12-08)
1. **Coverage: all of Great Britain.** Northern Ireland is excluded for now. Geographic tiles keep downloads small.
2. **Charger type: chosen by the user** in settings (connector type and min/max kW filters), not hard-coded to one car.
3. **Memberships: entered by the user.** Settings has a checklist of known memberships and subscriptions, plus custom entries ("network + p/kWh + monthly fee"). Only the pay-as-you-go price is shown when none are ticked.
4. **Home tariff: entered by the user.** Options: an Octopus product picker (Agile / Go / Intelligent Go / Flux, region from postcode, live rates), or a manual flat rate or peak/off-peak window for other suppliers.
5. **Repo: public.** Free GitHub Pages needs it, OGL data allows it, and API keys stay in Actions secrets. Each feed gets a `public_ok` flag. A feed whose key terms forbid redistribution is excluded from the published data until its terms are checked.
6. **Notifications: optional and off by default.** v1 uses in-app "price changed since last visit" badges on watched sites. Opt-in Web Push follows in Phase 3.
7. **Name:** TBD (working title "Charge Cheap UK").
8. **Settings storage:** all personal settings (car, memberships, home tariff, saved places, watchlist) stay on the device (localStorage), with export/import. Nothing personal goes in the public repo.

---

## 8. Sources
- GOV.UK, *Public Charge Point Regulations 2023 guidance* (updated 21 Oct 2024): https://www.gov.uk/government/publications/the-public-charge-point-regulations-2023-guidance/public-charge-point-regulations-2023-guidance
- SI 2023/1168 guidance PDF: https://www.legislation.gov.uk/uksi/2023/1168/pdfs/uksiod_20231168_en_001.pdf
- Community register of UK CPO open-data feeds (Oct 2026): https://github.com/osholt/tailendcharlie/blob/main/docs/ev-charging-open-data-feeds.md (PR https://github.com/osholt/tailendcharlie/pull/974)
- NCR decommissioning: https://www.zapmap.com/for-business/ncr-decommission and https://electricalreview.co.uk/2024/11/07/uk-government-to-replace-national-chargepoint-registry-with-new-ev-data-platform/
- Zapmap API status (no public developer portal): https://providers.apievangelist.com/providers/zapmap/
