#!/usr/bin/env python3
"""Render docs/mocks/dingtalk-live-status/board.html into three high-DPI PNG boards."""
import pathlib
import sys
from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
OUT_DIR = pathlib.Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else HERE
OUT_DIR.mkdir(parents=True, exist_ok=True)

TARGETS = [
    ("#b1", "01-option-a-lifecycle.png"),
    ("#b2", "02-options-comparison.png"),
    ("#b3", "03-privacy-and-settings.png"),
]

with sync_playwright() as p:
    browser = p.chromium.launch(args=["--allow-file-access-from-files"])
    page = browser.new_page(viewport={"width": 1840, "height": 1200}, device_scale_factor=2)
    page.goto((HERE / "board.html").as_uri(), wait_until="load")
    page.evaluate("document.fonts.ready")
    for selector, filename in TARGETS:
        page.locator(selector).screenshot(path=str(OUT_DIR / filename))
    browser.close()
