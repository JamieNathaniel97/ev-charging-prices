import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))

from feed_alerts import marker, plan  # noqa: E402

NOW = "2026-12-09T03:40:00+00:00"


def manifest(*feeds):
    return {"generated": NOW, "feeds": list(feeds)}


class FeedAlerts(unittest.TestCase):
    def test_new_failure_opens_issue(self):
        m = manifest({"id": "geniepoint", "name": "GeniePoint", "ok": False, "checked": NOW, "error": "HTTP 403",
                      "updated": "2026-12-08T23:30:34+00:00"})
        (act,) = plan(m, [])
        self.assertEqual(act[0], "open")
        self.assertIn(marker("geniepoint"), act[3])
        self.assertIn("HTTP 403", act[3])

    def test_repeat_failure_comments(self):
        m = manifest({"id": "geniepoint", "name": "GeniePoint", "ok": False, "checked": NOW, "error": "x"})
        (act,) = plan(m, [{"number": 7, "body": marker("geniepoint") + "\nold"}])
        self.assertEqual(act[:2], ("comment", 7))

    def test_recovery_closes(self):
        m = manifest({"id": "geniepoint", "name": "GeniePoint", "ok": True, "checked": NOW, "sites": 280})
        (act,) = plan(m, [{"number": 7, "body": marker("geniepoint")}])
        self.assertEqual(act[:2], ("close", 7))

    def test_healthy_or_unchecked_feeds_do_nothing(self):
        m = manifest({"id": "cps", "name": "CPS", "ok": True, "checked": NOW},
                     {"id": "pogo", "name": "PoGo", "ok": False, "checked": "2026-12-01T00:00:00+00:00"})
        self.assertEqual(plan(m, [{"number": 3, "body": marker("pogo")}]), [])


if __name__ == "__main__":
    unittest.main()
