#!/usr/bin/env python3
"""Render a design board's .board element to a retina PNG using Playwright.

Usage:
    python3 render.py <html_path> <png_path>
"""
import os
import sys
from playwright.sync_api import sync_playwright


def main() -> None:
    if len(sys.argv) != 3:
        print("Usage: render.py <html_path> <png_path>", file=sys.stderr)
        sys.exit(2)
    html_path = os.path.abspath(sys.argv[1])
    png_path = os.path.abspath(sys.argv[2])
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 2400, "height": 1800}, device_scale_factor=2)
        page.goto(f"file://{html_path}", wait_until="networkidle")
        page.evaluate("() => document.fonts.ready")
        page.locator(".board").screenshot(path=png_path)
        browser.close()


if __name__ == "__main__":
    main()
