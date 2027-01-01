"""Render board.html's three boards to 01-03.png. Needs Inter, Noto Sans SC and JetBrains Mono installed."""
import pathlib
from playwright.sync_api import sync_playwright
here = pathlib.Path(__file__).resolve().parent
with sync_playwright() as p:
    b = p.chromium.launch()
    page = b.new_page(viewport={"width": 1840, "height": 1200}, device_scale_factor=1.5)
    page.goto((here / "board.html").as_uri())
    page.evaluate("document.fonts.ready")
    for i in (1, 2, 3):
        page.locator(f"#b{i}").screenshot(path=here / f"0{i}.png")
    b.close()
