#!/usr/bin/env python3
"""Render docs/mocks/team-get-started/board.html sections (#b1, #b2, #b3) to PNGs."""
import pathlib
import sys
from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
OUT_DIR = pathlib.Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else HERE
OUT_DIR.mkdir(parents=True, exist_ok=True)

TARGETS = [
    ("#b1", "team-get-started-01-model.png"),
    ("#b2", "team-get-started-02-workspace.png"),
    ("#b3", "team-get-started-03-invite-share.png"),
]

with sync_playwright() as p:
    browser = p.chromium.launch(args=["--allow-file-access-from-files"])
    page = browser.new_page(viewport={"width": 1660, "height": 1200}, device_scale_factor=2)
    page.goto((HERE / "board.html").as_uri(), wait_until="load")
    for selector, filename in TARGETS:
        page.locator(selector).screenshot(path=str(OUT_DIR / filename))
    browser.close()
