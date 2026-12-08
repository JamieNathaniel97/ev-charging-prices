import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

from ocpi_tariff import SLOTS, profile  # noqa: E402

FIX = ROOT / "tests" / "fixtures"


def load(name):
    return json.loads((FIX / name).read_text(encoding="utf-8"))


def slot(day, hh, mm=0):
    return day * SLOTS + (hh * 60 + mm) // 30


class SimpleTariffs(unittest.TestCase):
    def test_flat_plus_energy_with_vat(self):
        # ChargePlace Scotland style: £0.833 + 20% = £1.00 connection, £0.375 + 20% = 45p/kWh
        t = {"currency": "GBP", "elements": [{"price_components": [
            {"type": "FLAT", "price": 0.833, "vat": 20}, {"type": "ENERGY", "price": 0.375, "vat": 20}]}]}
        p = profile(t)
        self.assertEqual(p["e"], 45.0)
        self.assertEqual(p["f"], 100.0)
        self.assertNotIn("flags", p)

    def test_missing_vat_assumes_20_and_flags(self):
        t = {"currency": "GBP", "elements": [{"price_components": [{"type": "ENERGY", "price": 0.525}]}]}
        p = profile(t)
        self.assertEqual(p["e"], 63.0)
        self.assertIn("vat_assumed", p["flags"])

    def test_zero_vat_respected(self):
        t = {"currency": "GBP", "elements": [{"price_components": [{"type": "ENERGY", "price": 0.45, "vat": 0.0}]}]}
        self.assertEqual(profile(t)["e"], 45.0)

    def test_non_gbp_rejected(self):
        t = {"currency": "EUR", "elements": [{"price_components": [{"type": "ENERGY", "price": 0.5}]}]}
        self.assertIsNone(profile(t))

    def test_overstay_time_fee_is_duration_triggered(self):
        t = {"currency": "GBP", "elements": [
            {"price_components": [{"type": "ENERGY", "price": 0.5, "vat": 20}]},
            {"price_components": [{"type": "TIME", "price": 5.0, "vat": 20}], "restrictions": {"min_duration": 2700}},
        ]}
        p = profile(t)
        self.assertEqual(p["e"], 60.0)
        self.assertNotIn("t", p)
        self.assertEqual(p["dur"], [{"after_min": 45, "per_hr": 600.0}])

    def test_cps_flat_overstay_penalty(self):
        # Real CPS tariff: £25 + VAT flat if session lasts 60+ min, 58.3p + VAT per kWh
        t = {"currency": "GBP", "elements": [
            {"price_components": [{"type": "FLAT", "price": 25, "vat": 20}], "restrictions": {"min_duration": 3600}},
            {"price_components": [{"type": "ENERGY", "price": 0.583, "vat": 20}], "restrictions": None}]}
        p = profile(t)
        self.assertEqual(p["e"], 70.0)
        self.assertNotIn("f", p)  # not charged on every session
        self.assertEqual(p["dur"], [{"after_min": 60, "flat": 3000.0}])

    def test_parking_time_kept_separate(self):
        t = load("geniepoint_tariffs.json")[0]
        t = json.loads(json.dumps(t))
        t["elements"][1]["price_components"][0]["price"] = 2.08
        t["elements"][1]["restrictions"]["min_duration"] = 14400
        p = profile(t)
        self.assertEqual(p["park"], [{"after_min": 240, "per_hr": 249.6}])
        self.assertNotIn("dur", p)

    def test_power_restricted_energy_flagged(self):
        t = {"currency": "GBP", "elements": [
            {"price_components": [{"type": "ENERGY", "price": 0.7, "vat": 20}], "restrictions": {"min_power": 50}},
            {"price_components": [{"type": "ENERGY", "price": 0.4, "vat": 20}]},
        ]}
        p = profile(t)
        self.assertEqual(p["e"], 48.0)
        self.assertIn("conditional_energy", p["flags"])


class TimeOfDay(unittest.TestCase):
    def test_chargy_bands(self):
        gbp = next(t for t in load("chargy_tariffs.json") if t["currency"] == "GBP")
        p = profile(gbp)
        e = p["e"]
        self.assertIsInstance(e, list)
        self.assertEqual(len(e), 7 * SLOTS)
        self.assertEqual(e[slot(0, 3)], 44.0)    # Mon 03:00 night
        self.assertEqual(e[slot(0, 10)], 63.0)   # Mon 10:00 day
        self.assertEqual(e[slot(2, 17, 30)], 75.0)  # Wed 17:30 peak
        self.assertEqual(e[slot(4, 23, 30)], 63.0)  # Fri 23:30 evening (19:00-00:00 band)
        self.assertEqual(e[slot(5, 12)], 54.0)   # Sat all day
        self.assertEqual(e[slot(6, 0)], 54.0)    # Sun 00:00
        self.assertIn("vat_assumed", p["flags"])

    def test_wrap_past_midnight(self):
        t = {"currency": "GBP", "elements": [
            {"price_components": [{"type": "ENERGY", "price": 0.25, "vat": 20}],
             "restrictions": {"start_time": "22:00", "end_time": "06:00"}},
            {"price_components": [{"type": "ENERGY", "price": 0.5, "vat": 20}]},
        ]}
        e = profile(t)["e"]
        self.assertEqual(e[slot(1, 23)], 30.0)
        self.assertEqual(e[slot(1, 5, 30)], 30.0)
        self.assertEqual(e[slot(1, 6)], 60.0)


class RealFixtures(unittest.TestCase):
    def test_all_fixture_tariffs_profile_without_error(self):
        for f in FIX.glob("*_tariffs.json"):
            for t in load(f.name):
                p = profile(t)
                if p is not None and p.get("e") is not None and not isinstance(p["e"], list):
                    self.assertGreaterEqual(p["e"], 0, f.name)

    def test_geniepoint_null_restrictions_are_unconditional(self):
        t = load("geniepoint_tariffs.json")[0]
        p = profile(t)
        self.assertEqual(p["e"], 30.0)              # 0.25 + 20%
        self.assertAlmostEqual(p["f"], 50.4, places=1)  # 0.42 + 20%
        self.assertNotIn("conditional_energy", p.get("flags", []))


if __name__ == "__main__":
    unittest.main()
