#!/usr/bin/env python3
"""Render each section.part of the board to its own 2x PNG."""
import pathlib
from playwright.sync_api import sync_playwright

here = pathlib.Path(__file__).resolve().parent
with sync_playwright() as p:
    browser = p.chromium.launch()
    page = browser.new_page(viewport={"width": 1440, "height": 1000}, device_scale_factor=2)
    page.goto((here / "01-wiki-page-search.html").as_uri())
    for n, part in enumerate(page.locator("section.part").all(), 1):
        part.screenshot(path=here / f"01-wiki-page-search-{n}.png")
    browser.close()
