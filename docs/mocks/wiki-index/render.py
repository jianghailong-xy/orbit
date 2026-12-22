#!/usr/bin/env python3
"""Render design boards' .board element to retina PNGs using Playwright."""
import os
import sys
from playwright.sync_api import sync_playwright


def main() -> None:
    if len(sys.argv) < 3 or len(sys.argv) % 2 != 1:
        print("Usage: render.py <html1> <png1> [<html2> <png2> ...]", file=sys.stderr)
        sys.exit(2)
    pairs = list(zip(sys.argv[1::2], sys.argv[2::2]))
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 1800, "height": 1400}, device_scale_factor=2)
        for html_path, png_path in pairs:
            abs_html = os.path.abspath(html_path)
            abs_png = os.path.abspath(png_path)
            page.goto(f"file://{abs_html}", wait_until="networkidle")
            page.evaluate("() => document.fonts.ready")
            page.locator(".board").screenshot(path=abs_png)
            print(f"Rendered {abs_png}")
        browser.close()


if __name__ == "__main__":
    main()
