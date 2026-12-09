import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))

import history  # noqa: E402


def site(i, *tids):
    return {"i": i, "c": [{"s": "Type 2", "n": 1, "t": t} for t in tids]}


class History(unittest.TestCase):
    def test_first_run_snapshots_without_changes(self):
        h = history.update(None, "x", [site("x:1", "A")], {"A": {"e": 44}}, "2026-12-09")
        self.assertEqual(h["changes"], [])
        self.assertEqual(h["daily"], [{"d": "2026-12-09", "min": 44, "med": 44, "n": 1}])
        self.assertEqual(h["tariffs"], {"A": 44})

    def test_tariff_change_logged_once_not_per_site(self):
        sites = [site(f"x:{i}", "A") for i in range(50)]
        h = history.update(None, "x", sites, {"A": {"e": 44}}, "2026-12-09")
        h = history.update(h, "x", sites, {"A": {"e": 49}}, "2026-12-10")
        self.assertEqual(h["changes"], [{"d": "2026-12-10", "t": "A", "from": 44, "to": 49}])

    def test_site_switching_tariff_logged(self):
        t = {"A": {"e": 44}, "B": {"e": 60}}
        h = history.update(None, "x", [site("x:1", "A")], t, "2026-12-09")
        h = history.update(h, "x", [site("x:1", "B")], t, "2026-12-10")
        self.assertEqual(h["changes"], [{"d": "2026-12-10", "s": "x:1", "from": 44, "to": 60}])

    def test_unchanged_day_adds_nothing_but_daily(self):
        t = {"A": {"e": 44}}
        h = history.update(None, "x", [site("x:1", "A")], t, "2026-12-09")
        h = history.update(h, "x", [site("x:1", "A")], t, "2026-12-10")
        h = history.update(h, "x", [site("x:1", "A")], t, "2026-12-10")  # same-day rerun replaces
        self.assertEqual(h["changes"], [])
        self.assertEqual([d["d"] for d in h["daily"]], ["2026-12-09", "2026-12-10"])

    def test_time_of_day_price_is_a_range(self):
        grid = [40] * 14 + [60] * 322
        self.assertEqual(history.price_of({"e": grid}), [40, 60])
        self.assertEqual(history.price_of({"e": None}), None)

    def test_mass_change_summarised(self):
        n = history.MAX_SITE_CHANGES + 5
        t = {"A": {"e": 44}, "B": {"e": 50}}
        h = history.update(None, "x", [site(f"x:{i}", "A") for i in range(n)], t, "2026-12-09")
        h = history.update(h, "x", [site(f"x:{i}", "B") for i in range(n)], t, "2026-12-10")
        self.assertEqual(h["changes"], [{"d": "2026-12-10", "note": f"{n} sites changed price"}])

    def test_write_and_reread(self):
        with tempfile.TemporaryDirectory() as d:
            history.write(Path(d), "x", [site("x:1", "A")], {"A": {"e": 44}}, "2026-12-09")
            h = history.write(Path(d), "x", [site("x:1", "A")], {"A": {"e": 45}}, "2026-12-10")
            self.assertEqual(len(h["changes"]), 1)


if __name__ == "__main__":
    unittest.main()
