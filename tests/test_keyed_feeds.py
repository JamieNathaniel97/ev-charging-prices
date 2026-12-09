"""Keyed-feed quirks, tested against hand-written fixtures (no keys exist yet, so these shapes are
from the operators' documentation and the community register, not live responses)."""
import json
import os
import sys
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import build_data  # noqa: E402

FIX = ROOT / "tests" / "fixtures"
REG = {f["id"]: f for f in build_data.tomllib.loads((ROOT / "feeds" / "registry.toml").read_text())["feed"]}


def ok(body, headers=None):
    return {"status": 200, "body": body, "headers": headers or {}, "error": None}


class KeyedFeeds(unittest.TestCase):
    def test_no_keyed_feed_is_public(self):
        for f in REG.values():
            if f.get("key_env") and f.get("platform") != "ocm":  # OCM is CC BY 4.0, not an operator feed
                self.assertFalse(f.get("public_ok"), f["id"])

    def test_eco_movement_tariffs_url_has_trailing_slash(self):
        for f in REG.values():
            if f.get("platform") == "eco-movement":
                self.assertTrue(f["tariffs_url"].endswith("/tariffs/"), f["id"])
                u = build_data.with_params(f["tariffs_url"], limit=100, offset=0)
                self.assertIn("/tariffs/?", u)

    def test_gridserve_bare_array_single_request(self):
        feed = REG["gridserve"]
        self.assertEqual(feed["paging"], "none")
        self.assertGreaterEqual(feed["min_interval"], 30)
        body = json.loads((FIX / "gridserve_locations_handmade.json").read_text())
        calls = []
        with mock.patch.object(build_data, "http_get", side_effect=lambda u, f: calls.append(u) or ok(body)):
            locs = build_data.fetch_all(feed["locations_url"], feed, "locations")
        self.assertEqual(len(calls), 1)  # whole network in one call; no paging params
        self.assertEqual(calls[0], feed["locations_url"])
        sites = build_data.normalise(feed, locs, {})
        self.assertEqual([s["i"] for s in sites], ["gridserve:GS1", "gridserve:GS2"])  # France dropped
        self.assertEqual(sites[0]["c"][0]["kw"], 350.0)

    def test_retry_respects_min_interval(self):
        feed = {**REG["gridserve"]}
        waits = []
        responses = iter([{"status": 429, "body": None, "headers": {}, "error": "HTTP 429"}, ok([])])
        with mock.patch.object(build_data, "http_get", side_effect=lambda u, f: next(responses)), \
                mock.patch.object(build_data.time, "sleep", side_effect=waits.append):
            build_data.http_get_retry("x", feed)
        self.assertEqual(waits, [30])

    def test_osprey_bundle_with_camelcase_tariffs(self):
        feed = REG["osprey"]
        self.assertEqual(feed["paging"], "bundle")
        body = json.loads((FIX / "osprey_opendata_handmade.json").read_text())
        with mock.patch.object(build_data, "http_get", return_value=ok(body)), \
                mock.patch.dict(os.environ, {"KEY_OSPREY": "u:p"}):
            res = build_data.build_feed(feed)
        self.assertEqual(res["stats"]["sites"], 1)
        self.assertEqual(res["stats"]["tariffs_skipped"], 1)  # the unknown-format one
        g = res["sites"][0]["c"][0]
        self.assertEqual(g["t"], "OSP-79")
        self.assertEqual(res["tariffs"]["OSP-79"]["e"], 79.0)

    def test_unknown_tariff_shapes_never_fatal(self):
        tariffs, skipped = build_data.parse_tariffs([{"id": "a"}, "junk", {"id": "b", "elements": "x"}, None])
        self.assertEqual((tariffs, skipped), ({}, 4))

    def test_camel_to_snake(self):
        self.assertEqual(build_data.camel_to_snake({"priceComponents": [{"stepSize": 1}], "dayOfWeek": ["MONDAY"]}),
                         {"price_components": [{"step_size": 1}], "day_of_week": ["MONDAY"]})


if __name__ == "__main__":
    unittest.main()
