#!/usr/bin/env python3
"""Render docs/mocks/android-tool-rows/01-board.html to 01-board.png via Playwright."""
import sys
from pathlib import Path
from playwright.sync_api import sync_playwright

here = Path(__file__).resolve().parent
html = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else here / "01-board.html"
out = Path(sys.argv[2]).resolve() if len(sys.argv) > 2 else html.with_suffix(".png")

with sync_playwright() as p:
    browser = p.chromium.launch(args=["--allow-file-access-from-files"])
    page = browser.new_page(viewport={"width": 1760, "height": 1800}, device_scale_factor=2)
    page.goto(html.as_uri(), wait_until="networkidle")
    page.locator(".board").screenshot(path=str(out))
    browser.close()
print(f"Rendered {out}")
