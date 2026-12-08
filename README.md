# EV Charging Finder (working title)

A personal PWA that finds the cheapest public EV charging nearby anywhere in Great Britain. Prices come from operators' statutory open-data feeds (Public Charge Point Regulations 2023, OCPI 2.2.1), with fallbacks for networks that don't publish.

**Status:** Phase 0 (data access verification). See [PLAN.md](PLAN.md).

## Layout

| Path | What |
|---|---|
| `feeds/registry.toml` | Every known operator feed: endpoint, auth, paging, whether it may be republished |
| `tools/probe_feeds.py` | Probes all feeds and writes `docs/feeds.md` + `data/probe/report.json` (stdlib only) |
| `tests/fixtures/` | Trimmed real samples from each working feed, for parser tests |
| `data/network_cards.json` | Flat national prices for networks without a usable feed |
| `docs/key-requests.md` | Which operators need an API key, and where to ask |

## Running the probe

```sh
python tools/probe_feeds.py            # all feeds
python tools/probe_feeds.py cps pogo   # just some
```

Keyed feeds are skipped unless their key is set in the environment, e.g. `KEY_IONITY=... python tools/probe_feeds.py ionity`.

## Data licence

Feed data is published by operators under the [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/). Operator data may only be republished here where its feed's `public_ok` flag is true.
