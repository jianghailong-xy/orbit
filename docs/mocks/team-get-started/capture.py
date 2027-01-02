#!/usr/bin/env python3
"""Render docs/mocks/team-get-started HTML boards to PNGs."""
import pathlib
import sys
from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
OUT_DIR = pathlib.Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else HERE
OUT_DIR.mkdir(parents=True, exist_ok=True)

JOBS = [
    ("board.html", [
        ("#b1", "team-get-started-01-model.png"),
        ("#b2", "team-get-started-02-workspace.png"),
        ("#b3", "team-get-started-03-invite-share.png"),
    ]),
    ("compare-invite.html", [
        ("#optA", "team-get-started-option-a.png"),
        ("#optB", "team-get-started-option-b.png"),
    ]),
    ("compare-guide-chat.html", [
        ("#opt1", "guide-chat-option-1-context.png"),
        ("#opt2", "guide-chat-option-2-interactive.png"),
    ]),
    ("final-guide-chat.html", [
        ("#final", "guide-chat-final.png"),
    ]),
]

with sync_playwright() as p:
    browser = p.chromium.launch(args=["--allow-file-access-from-files"])
    page = browser.new_page(viewport={"width": 1660, "height": 1200}, device_scale_factor=2)
    for html_name, targets in JOBS:
        html_path = HERE / html_name
        if not html_path.exists():
            continue
        page.goto(html_path.as_uri(), wait_until="load")
        for selector, filename in targets:
            page.locator(selector).screenshot(path=str(OUT_DIR / filename))
    browser.close()
