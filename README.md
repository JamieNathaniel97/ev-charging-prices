# EV Charging Finder (working title)

A personal PWA that finds the cheapest public EV charging nearby anywhere in Great Britain. Prices come from operators' statutory open-data feeds (Public Charge Point Regulations 2023, OCPI 2.2.1), with fallbacks for networks that don't publish.

**Status:** Phases 1–2 done, most of Phases 3–4 done (home tariff, price history, watchlist, saved places). See [PLAN.md](PLAN.md).

## Layout

| Path | What |
|---|---|
| `index.html`, `app.js`, `pricing.js`, `styles.css`, `sw.js` | The PWA (served by GitHub Pages from the repo root) |
| `tools/build_data.py` | Fetches all public feeds, writes `data/build/` (run daily by `.github/workflows/build-data.yml`) |
| `tools/ocpi_tariff.py` | OCPI tariff → VAT-inclusive price profile |
| `tools/ocm.py` | Open Charge Map locations for networks with no feed, priced from the network cards (needs `KEY_OCM`) |
| `tools/history.py` | Price change log per feed → `data/history/` (written by the workflow only) |
| `tools/feed_alerts.py` | Opens/closes a `feed-failure` GitHub issue per failing feed after each build |
| `data/build/` | Generated: `manifest.json`, `tiles/<lat>_<lon>.json`, `tariffs/<feed>.json`, `cards.json` |
| `feeds/registry.toml` | Every known operator feed: endpoint, auth, paging, whether it may be republished |
| `tools/probe_feeds.py` | Probes all feeds and writes `docs/feeds.md` + `data/probe/report.json` (stdlib only) |
| `tests/fixtures/` | Trimmed real samples from each working feed, for parser tests |
| `data/network_cards.json` | Flat national prices for networks without a usable feed |
| `data/reliability.json` | Operators' published 99% reliability figures (verified on their own sites) |
| `docs/key-requests.md` | Which operators need an API key, and where to ask |

## Building and running locally

```sh
python tools/build_data.py             # all public feeds (~10 min; char.gy is slow by design)
python tools/build_data.py cps evolt   # just some
python -m http.server 8000             # then open http://localhost:8000
python -m unittest discover -s tests   # Python tests
node --test tests/pricing.test.mjs     # JS tests
```

When app shell files change, bump `CACHE` in `sw.js`.

## Running the probe

```sh
python tools/probe_feeds.py            # all feeds
python tools/probe_feeds.py cps pogo   # just some
```

Keyed feeds are skipped unless their key is set in the environment, e.g. `KEY_IONITY=... python tools/probe_feeds.py ionity`.

## Data licence

Feed data is published by operators under the [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/). Operator data may only be republished here where its feed's `public_ok` flag is true.
