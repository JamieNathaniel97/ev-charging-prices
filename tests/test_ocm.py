"""Open Charge Map adapter against hand-written fixtures shaped like the documented v3 API (no key yet)."""
import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import ocm  # noqa: E402
from build_data import dedupe, in_gb  # noqa: E402

FIX = ROOT / "tests" / "fixtures"
CARDS = json.loads((ROOT / "data" / "network_cards.json").read_text())["networks"]


def fake_get(url):
    if "referencedata" in url:
        return json.loads((FIX / "ocm_referencedata_handmade.json").read_text())
    pois = json.loads((FIX / "ocm_poi_handmade.json").read_text())
    ids = {int(x) for x in url.split("operatorid=")[1].split("&")[0].split(",")}
    return [p for p in pois if p["OperatorID"] in ids]


class OpenChargeMap(unittest.TestCase):
    def setUp(self):
        self.res = ocm.build({}, CARDS, fake_get, in_gb, pause=0)
        self.sites = {s["i"]: s for s in self.res["sites"]}

    def test_operators_matched_to_cards(self):
        m = ocm.match_operators(json.loads((FIX / "ocm_referencedata_handmade.json").read_text())["Operators"],
                                {c["slug"] for c in CARDS})
        self.assertEqual(m, {23: "tesla", 3534: "tesla", 3296: "instavolt", 3: "pod", 5: "mer"})

    def test_sites_are_estimates_priced_from_the_card(self):
        s = self.sites["ocm:1001"]
        self.assertEqual(s["est"], 1)
        self.assertEqual(s["nw"], "instavolt")
        self.assertEqual(s["op"], "InstaVolt")
        self.assertEqual(s["c"][0], {"s": "CCS", "kw": 160.0, "n": 4, "t": "card:instavolt"})
        self.assertEqual(s["c"][1]["bad"], 1)
        p = self.res["tariffs"]["card:instavolt"]
        self.assertEqual(p["e"], 92.0)
        self.assertIn("estimate", p["flags"])

    def test_rapid_card_skips_slow_connectors(self):
        self.assertEqual([g["s"] for g in self.sites["ocm:1002"]["c"]], ["CCS"])  # 11 kW Type 2 dropped
        self.assertNotIn("ocm:1003", self.sites)  # Tesla destination-only site

    def test_removed_and_out_of_area_dropped(self):
        self.assertNotIn("ocm:1004", self.sites)  # decommissioned
        self.assertNotIn("ocm:1006", self.sites)  # Northern Ireland

    def test_unpriced_card_gives_unpriced_site(self):
        self.assertIsNone(self.sites["ocm:1005"]["c"][0]["t"])  # Pod: no flat national price
        self.assertNotIn("card:pod", self.res["tariffs"])

    def test_tesla_card_uses_dearest_app_rate(self):
        self.assertEqual(ocm.card_profile({"adhoc_contactless_p_kwh": None,
                                           "app_rates": [{"p_kwh": 50}, {"p_kwh": 63}]})["e"], 63.0)

    def test_feed_record_beats_ocm_estimate_in_dedupe(self):
        est = self.sites["ocm:1001"]
        live = {"i": "x:1", "f": "x", "n": "InstaVolt Leeds", "la": est["la"], "lo": est["lo"], "op": "InstaVolt",
                "c": [{"s": "CCS", "kw": 160, "n": 1, "t": "T"}]}
        kept, dropped = dedupe([est, live])
        self.assertEqual((dropped, kept[0]["i"]), (1, "x:1"))


if __name__ == "__main__":
    unittest.main()
