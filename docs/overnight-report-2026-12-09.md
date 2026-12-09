# Overnight report, 9 December 2026

Everything below was pushed straight to `main`, and each item was tested before it was pushed. All my commits carry `[skip ci]`, so none of them started an extra data build.

## What's new in the app (what your friend will see)

- **Duplicates removed.** Some chargers were listed twice. Monta, a platform, re-publishes most Urban Fox posts. These are now merged into one entry, and the copy with prices is kept. Against yesterday's data this removes about 170 duplicates.
- **"Charge at home instead?"** Set a home tariff in 🚗 My car → Home charging. There are two options:
  - an **Octopus** tariff (Agile, Go, Intelligent Octopus Go, Flux, Cosy and the rest, read live from Octopus's public price list, with the region found from the home postcode);
  - a price typed in by hand, either one flat price or peak/off-peak with times.

  A card at the top of the results then shows the cost of charging at home in the cheapest time window over the next 36 hours, next to the cheapest public charger nearby.
- **Watchlist.** Tap ☆ on any charger to watch it. The new **★ Watched** tab shows the current prices. A charger gets a "price changed since your last visit" badge when its price has moved since you last looked.
- **Price history.** From tonight, the nightly build records price changes. Site details will then show lines like "Price changed on 12 Dec 2026 from 44p to 49p". Nothing shows until a price actually changes.
- **Report a wrong price.** This button in the site details opens a pre-filled GitHub issue. The reporter needs a GitHub account.
- **Saved places.** "+ Save this place" adds quick buttons such as Home or Work. The chargers around saved places are kept on the phone, so they work offline.
- **Estimated prices (ready, waiting for a key).** Once an Open Charge Map key is added, Tesla, InstaVolt, Mer, Be.EV, MFG, Applegreen, Pod, Connected Kerb and E.ON sites will appear on the map and in the list. They will have a grey, striped **estimate** badge, priced from our price cards. They are never labelled "live feed".
- **Reliability badge (ready, empty).** Rapid chargers can show "NN% reliable" when an operator's published figure has been verified. No figure could be verified tonight (see below), so no badges show yet.

## Behind the scenes

- **Feed failure alerts.** After each nightly build, a failing feed opens a GitHub issue labelled `feed-failure` with the error and a link to the run. If the feed keeps failing, the same issue gets a comment instead of a duplicate. The issue closes itself when the feed recovers.
  - GeniePoint worked in the last Actions run (8 Dec, 23:30), so I didn't change anything for it.
- **Keyed operator feeds are ready for when keys arrive.** I added handling for each one's documented quirks:
  - GRIDSERVE: the whole network in one request, and never more than one request every 30 seconds, including retries;
  - Osprey: its unusual single-file format; its tariffs are used if they turn out to be OCPI-like and skipped otherwise;
  - Eco-Movement: the trailing slash in its URL.

  None of these could be tested against real data, because the keys don't exist yet. They are tested with hand-made sample files.
- **Open Charge Map adapter** (`tools/ocm.py`). Built from OCM's API documentation and tested with sample files, but **not tested against the live service** (no key yet).

## Price cards: what I could and couldn't check

The rule was to mark a card as verified only when the operator's own website states the price. **I couldn't load any operator website from the overnight machine:** their domains are blocked by its network rules. A web search restricted to each operator's own site did work, so I updated the notes and source links from that. **Every card except InstaVolt stays "unverified".** InstaVolt was already verified yesterday, and the search results still match it (92p contactless, 55p off-peak by app).

What the operators' own sites seem to say, according to the search results only:

| Network | What the operator's site seems to say |
|---|---|
| MFG EV Power | 79p contactless; 59p in their free app since 1 Oct 2026 |
| Mer | fast 56p, rapid 78p for guests (a bit less if registered). Mer UK now belongs to Be.EV. |
| PoGo | about 56p AC / 65p DC, varying by site |
| Be.EV | ranges by site: 59–89p ultra-rapid, 59–79p rapid; members 49p overnight |
| Connected Kerb | about 54p day / 44p night, varying by location |
| Tesla, Pod, Applegreen, E.ON Drive | no national price stated (it's per site, or only in their app) |

**Please could you or your friend spot-check these on a normal browser?** If a card is right, set `"verified": true` and `"verified_on"` in `data/network_cards.json`.

Reliability figures were not verified either, for the same reason. The search results suggest the following, all for 2025, but please check them on the pages before adding them to `data/reliability.json`:
- bp pulse: 96% (bppulse.com, Public Charge Point Regulations page);
- Shell Recharge: 97% (shell.co.uk, Public Charge Point Regulations page).

## Things that need you

1. **Open Charge Map key** (free) from https://openchargemap.org/site/develop/api. Add it as the repository secret `KEY_OCM` under Settings → Secrets and variables → Actions. After that, the next nightly build fills in the estimated networks. Please glance at the result: this code has never seen real OCM data.
2. **Operator keys** (IONITY, BP Pulse, Shell, GRIDSERVE, Fastned, Osprey…), as before (`docs/key-requests.md`). Before any keyed feed is made public, check its terms.
3. **Check the price cards** listed above.
4. **Your decisions / accounts for later:**
   - live charger availability (needs a Cloudflare account for a small proxy);
   - route mode ("cheapest on my way to X");
   - phone push notifications (needs a small server).

   All three are listed in PLAN.md as future work.
5. **Octopus on a real phone.** The Octopus price service was blocked from the overnight machine, so the home comparison was tested with simulated Octopus answers. It should work in a browser, but please try it once with a real tariff. If Octopus can't be reached, the card says so and the rest of the app carries on.

## How things were tested

- Python tests (48) and JavaScript pricing tests (15) were run before every push, plus syntax checks on all JavaScript files.
- The app was loaded in headless Chromium at phone width (400 px). I checked the list, site details, Watched tab, saved places, home-tariff card and Data tab. The only console errors were the map library failing to download, which is blocked on the overnight machine and is not an app problem.
- I never ran a full data build and never fetched char.gy. Local test output was thrown away.

## The 03:17 nightly build

**The scheduled 03:17 build did not run tonight.** At 04:20 UTC GitHub showed no scheduled run for this workflow at all, and nothing was queued. GitHub often delays or skips scheduled jobs, especially on new workflows. The last build was the one at 23:30 on 8 December, so my work never overlapped with a build.

What this means:
- None of tonight's build changes have run on GitHub yet: duplicate removal, failure issues, price history, and the Open Charge Map hook. They pass all local tests.
- The app works with the existing data, and was tested against it.
- The new features show up after the next build. That is either tomorrow's 03:17 run (if GitHub runs it) or a manual run: **Actions tab → "Build charger data" → Run workflow**.
- If that first run fails, the new failure-alert step should open an issue. Otherwise, check the run's log.

## Risks and follow-ups

- Duplicate matching is deliberately cautious: within 30 m, plus the same operator or a similar name/postcode. A few genuine duplicates may remain, and two different chargers right next to each other with near-identical names could be merged. Merged entries name the other source in their site details ("Also listed by …").
- The history files start tonight. The first run only records a baseline, so change lines appear from the second night onwards.
- Network cards with no single price (Mer, Tesla) are priced in estimates at their dearest listed rate, to avoid looking too cheap.
