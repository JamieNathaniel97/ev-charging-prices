"""Open / update / close one GitHub issue per failing feed, from data/build/manifest.json.

Run by .github/workflows/build-data.yml after each build (needs GH_TOKEN, GITHUB_REPOSITORY, and the
gh CLI, which GitHub's runners have). Only feeds checked in this run are considered:
  failed    -> open an issue labelled "feed-failure" (or comment on the open one)
  recovered -> comment and close the open issue
Usage: python tools/feed_alerts.py [--dry-run]
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LABEL = "feed-failure"


def marker(feed_id: str) -> str:
    return f"<!-- feed-failure:{feed_id} -->"


def gh(args: list[str], payload: dict | None = None):
    """Call `gh api`; returns parsed JSON (or None)."""
    cmd = ["gh", "api", *args]
    if payload is not None:
        cmd += ["--input", "-"]
    res = subprocess.run(cmd, input=json.dumps(payload) if payload is not None else None,
                         capture_output=True, text=True, check=True)
    return json.loads(res.stdout) if res.stdout.strip() else None


def plan(manifest: dict, open_issues: list[dict]) -> list[tuple]:
    """Work out the actions: ("open", feed, title, body) / ("comment", number, body) / ("close", number, body)."""
    now = manifest.get("generated")
    by_feed = {}
    for issue in open_issues:
        for f in manifest.get("feeds", []):
            if marker(f["id"]) in (issue.get("body") or ""):
                by_feed[f["id"]] = issue["number"]
    run = os.environ.get("RUN_URL", "")
    actions = []
    for f in manifest.get("feeds", []):
        if f.get("checked") != now:
            continue  # not part of this run
        number = by_feed.get(f["id"])
        if not f.get("ok"):
            last = f.get("updated") or "never"
            text = (f"**{f['name']}** (`{f['id']}`) failed in the data build at {now}.\n\n"
                    f"```\n{(f.get('error') or 'unknown error')[:1000]}\n```\n\n"
                    f"Last good data: {last} (still shown in the app).\n" + (f"Run: {run}\n" if run else ""))
            if number:
                actions.append(("comment", number, f"Still failing.\n\n{text}"))
            else:
                body = (f"{marker(f['id'])}\n{text}\nThis issue was opened automatically by the "
                        "'Build charger data' workflow and closes itself when the feed recovers.")
                actions.append(("open", f["id"], f"Feed failing: {f['name']}", body))
        elif number:
            actions.append(("close", number, f"Recovered in the data build at {now} "
                            f"({f.get('sites', '?')} sites).\n" + (f"Run: {run}\n" if run else "")))
    return actions


def main(argv: list[str]) -> int:
    dry = "--dry-run" in argv
    repo = os.environ.get("GITHUB_REPOSITORY", "")
    manifest = json.loads((ROOT / "data" / "build" / "manifest.json").read_text(encoding="utf-8"))
    if dry:
        issues = []
    else:
        try:
            gh([f"repos/{repo}/labels", "-f", f"name={LABEL}", "-f", "color=d73a4a",
                "-f", "description=A charger data feed failed in the nightly build"])
        except subprocess.CalledProcessError:
            pass  # label already exists
        issues = gh([f"repos/{repo}/issues?labels={LABEL}&state=open&per_page=100"]) or []
    for act in plan(manifest, issues):
        print(act[0], act[1])
        if dry:
            continue
        if act[0] == "open":
            gh([f"repos/{repo}/issues"], {"title": act[2], "body": act[3], "labels": [LABEL]})
        else:
            gh([f"repos/{repo}/issues/{act[1]}/comments"], {"body": act[2]})
            if act[0] == "close":
                gh([f"repos/{repo}/issues/{act[1]}", "-X", "PATCH"], {"state": "closed", "state_reason": "completed"})
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
