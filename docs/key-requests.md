# Operator data-access requests

Under the Public Charge Point Regulations 2023, operators must make their data available free, but many still require you to register for a key. These forms need **your** name and email, so submit them yourself. When a key arrives, add it as a GitHub Actions secret using the name in the table, and update the status column.

Before setting `public_ok = true` for a feed in `feeds/registry.toml`, read the terms that came with its key. Some require attribution or forbid redistribution.

| Network | Where to request | Secret name | Notes | Status |
|---|---|---|---|---|
| IONITY | https://www.ionity.eu/open-data-request | `KEY_IONITY` | Eco-Movement gateway. Tariffs with VAT confirmed by others | not requested |
| BP Pulse | https://www.bppulse.com/en-gb/help-and-support/contact | `KEY_BPPULSE` | Old PCPR page redirects; ask for the open-data (Eco-Movement) token | not requested |
| Shell Recharge + ubitricity | https://www.shell.co.uk/electric-vehicle-charging/shell-recharge-open-data-request.html | `KEY_SHELL`, `KEY_UBITRICITY` | One form, separate tokens | not requested |
| GRIDSERVE | https://www.gridserve.com/open-data/ | `KEY_GRIDSERVE` | Emailed key, 1 request / 30 s | not requested |
| Fastned | https://www.fastnedcharging.com/en-gb/uk-open-data | `KEY_FASTNED` | Fair-use terms (attribution) | not requested |
| Osprey | https://www.ospreycharging.co.uk/post/consumer-charge-point-regulations | `KEY_OSPREY` | HTTP Basic, store as `user:password` | not requested |
| EVYVE | https://evyve.co.uk/ (contact) | `KEY_EVYVE` | Eco-Movement | not requested |
| Source EV | https://source-ev.com/legal/request-compliance-data | `KEY_SOURCEEV` | Signed agreement, attribution | not requested |
| Allego | https://www.allego.eu/charge-point-data/ | `KEY_ALLEGO` | Eco-Movement | not requested |
| Blink | https://blinkcharging.com/en-gb/getintouch/blink-open-data-request | `KEY_BLINK` | Eco-Movement | not requested |
| ChargePoint (+ Lidl, RAW, EVPoint?) | [Google form](https://docs.google.com/forms/d/e/1FAIpQLSeJ9Z3dyMdsBjaQ3pj9F3aOAXE4jstoHFBxwVq3wxs5lU5JLg/viewform) | `KEY_CHARGEPOINT` | Unclear which networks one token covers | not requested |
| InstaVolt | https://instavolt.co.uk/public-charge-point-regulation-data/ | `KEY_INSTAVOLT` | Signed agreement, OCPI 2.1.1, 96 calls/day. Low priority (flat price card covers it) | not requested |
| Open Charge Map | https://openchargemap.org/site/develop/api | `KEY_OCM` | Free; for locations of networks with no feed | not requested |

**Priority order:** IONITY, BP Pulse, Shell/ubitricity, GRIDSERVE, Fastned, Osprey, Open Charge Map. These cover most of the rapid-charging gap.
