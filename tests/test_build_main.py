"""End-to-end run of build_data.main() with the network mocked out, into a temp folder."""
import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import build_data  # noqa: E402


def fake_build(feed):
    if feed["id"] == "cps":
        raise RuntimeError("HTTP 403")
    sites = [{"i": f"{feed['id']}:1", "f": feed["id"], "n": "A", "la": 51.5, "lo": -0.1, "op": "Urban Fox",
              "c": [{"s": "Type 2", "kw": 7, "n": 1, "t": "T"}]}]
    return {"sites": sites, "tariffs": {"T": {"e": 45.0}}, "stats": {"sites": 1}}


class BuildMain(unittest.TestCase):
    def test_main_writes_tiles_history_and_keeps_failed_feed(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            out, cache = d / "build", d / "build" / "_feeds"
            cache.mkdir(parents=True)
            (cache / "cps.json").write_text(json.dumps({"sites": [{"i": "cps:9", "f": "cps", "n": "Old", "la": 55.8,
                                                                    "lo": -4.2, "c": [{"s": "Type 2", "n": 1, "t": None}]}],
                                                         "tariffs": {}}))
            with mock.patch.multiple(build_data, OUT=out, CACHE=cache, HISTORY=d / "history", build_feed=fake_build), \
                    mock.patch.object(build_data.shutil, "copyfile"):
                rc = build_data.main(["urbanfox", "cps"])
            self.assertEqual(rc, 1)  # cps failed
            m = json.loads((out / "manifest.json").read_text())
            feeds = {f["id"]: f for f in m["feeds"]}
            self.assertTrue(feeds["urbanfox"]["ok"])
            self.assertFalse(feeds["cps"]["ok"])
            self.assertEqual(m["total_sites"], 2)  # cps last good data kept
            self.assertTrue((d / "history" / "urbanfox.json").exists())
            self.assertFalse((d / "history" / "cps.json").exists())


if __name__ == "__main__":
    unittest.main()
