import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))

from build_data import dedupe, metres, norm_operator, similar_name  # noqa: E402


def site(i, f, la, lo, n="Site", op="Op", t=None, cons=1, **kw):
    return {"i": f"{f}:{i}", "f": f, "n": n, "la": la, "lo": lo, "op": op,
            "c": [{"s": "Type 2", "kw": 7.0, "n": cons, "t": t}], **kw}


# ~0.00009 deg latitude = 10 m
M10 = 0.00009


class Dedupe(unittest.TestCase):
    def test_metres(self):
        self.assertAlmostEqual(metres({"la": 51.5, "lo": 0}, {"la": 51.5 + M10, "lo": 0}), 10, delta=0.5)

    def test_platform_copy_dropped_priced_record_kept(self):
        a = site(1, "urbanfox", 51.5, -0.1, n="27 St Julian Street", op="Urban Fox", t="T1")
        b = site(2, "monta", 51.5 + M10, -0.1, n="St Julian Street", op="Urban Fox", cons=4)
        out, dropped = dedupe([b, a], {"monta"})
        self.assertEqual(dropped, 1)
        self.assertEqual(len(out), 1)
        self.assertEqual(out[0]["i"], "urbanfox:1")
        self.assertEqual(out[0]["dup"], ["monta:2"])

    def test_richer_record_wins_when_neither_priced(self):
        a = site(1, "pogo", 50.1, -5.5, n="Harbour Car Park", op="PoGo")
        b = site(2, "monta", 50.1, -5.5, n="Harbour Car Park", op="Someone", cons=3)
        out, _ = dedupe([a, b], {"monta"})
        self.assertEqual(out[0]["i"], "monta:2")

    def test_different_operator_needs_similar_name(self):
        a = site(1, "cps", 55.0, -4.0, n="Tesco Extra", op="ChargePlace Scotland", t="T")
        b = site(2, "monta", 55.0 + M10, -4.0, n="Village Hall", op="Monta ApS")
        out, dropped = dedupe([a, b])
        self.assertEqual(dropped, 0)
        b["n"] = "Tesco Extra Car Park"
        out, dropped = dedupe([a, b])
        self.assertEqual(dropped, 1)

    def test_same_postcode_counts_as_similar_name(self):
        a = {"n": "Harbour Long Stay Car Park", "pc": "TR18 2GA"}
        b = {"n": "Penzance Harbour", "pc": "tr182ga"}
        self.assertTrue(similar_name(a, b))

    def test_too_far_apart_kept(self):
        a = site(1, "urbanfox", 51.5, -0.1, op="Urban Fox", t="T")
        b = site(2, "monta", 51.5 + 4 * M10, -0.1, op="Urban Fox")  # ~40 m
        self.assertEqual(dedupe([a, b])[1], 0)

    def test_same_feed_never_merged(self):
        a = site(1, "chargy", 51.5, -0.1, n="1 High St", op="char.gy", t="T")
        b = site(2, "chargy", 51.5 + M10, -0.1, n="3 High St", op="char.gy", t="T")
        self.assertEqual(dedupe([a, b])[1], 0)

    def test_no_chaining_through_a_third_site(self):
        # Two Urban Fox posts 25 m apart, one Monta copy in the middle: only the copy goes.
        a = site(1, "urbanfox", 51.5, -0.1, op="Urban Fox", t="T")
        b = site(2, "urbanfox", 51.5 + 2.5 * M10, -0.1, op="Urban Fox", t="T")
        c = site(3, "monta", 51.5 + 1.2 * M10, -0.1, op="Urban Fox")
        out, dropped = dedupe([a, b, c], {"monta"})
        self.assertEqual(dropped, 1)
        self.assertEqual(sorted(s["i"] for s in out), ["urbanfox:1", "urbanfox:2"])

    def test_operator_normalisation(self):
        self.assertEqual(norm_operator("evyve Charging Network"), norm_operator("EVYVE Ltd"))
        self.assertEqual(norm_operator("Urban Fox"), "urbanfox")

    def test_input_not_mutated(self):
        a = site(1, "urbanfox", 51.5, -0.1, op="Urban Fox", t="T")
        b = site(2, "monta", 51.5, -0.1, op="Urban Fox")
        dedupe([a, b])
        self.assertNotIn("dup", a)


if __name__ == "__main__":
    unittest.main()
