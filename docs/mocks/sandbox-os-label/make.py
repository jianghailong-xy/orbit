#!/usr/bin/env python3
"""Writes board.html: how the Sandboxes page shows that Orbit runs several kinds of sandbox. Render board.png with headless Chromium at 2x."""
import pathlib, re, html
HERE = pathlib.Path(__file__).resolve().parent
RES = HERE.parents[2] / "src/android/app/src/main/res/drawable"
def mark(name):  # the marks the apps already ship for machines
    d = re.search(r'pathData="([^"]+)"', (RES / f"ic_os_{name}.xml").read_text()).group(1)
    return f'<svg viewBox="64 64 896 896"><path fill="currentColor" fill-rule="evenodd" d="{d}"/></svg>'
ANDROID = '<svg viewBox="0 0 24 24"><path fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" d="M3 17a9 9 0 0 1 18 0zM7.2 9.4 5.3 6M16.8 9.4 18.700 6"/><circle cx="8.500" cy="13.500" r="1.100" fill="currentColor"/><circle cx="15.500" cy="13.500" r="1.100" fill="currentColor"/></svg>'
ICON = {"Linux": mark("linux"), "Windows": mark("windows"), "Android": ANDROID}
TYPES = [("Linux", "Any container image"), ("Windows", "Installers and apps"), ("Android", "Phone or tablet")]
ROWS = [
  ("g", "Find the cause of the flaky link spool test and verify both Windows fixes", "Running · 5h 53m left", "Windows", "win11-dev", "", [("Started","23:51"),("CPU","2 cores"),("Memory","8 GB")]),
  ("g", "Reproduce and verify the OrbitKit and apiserver tests that failed on main 4d384b9710", "Running · 7h 23m left", "Linux", "orbit-sandbox", " @68ecb629791c", [("Started","23:21"),("CPU","4 cores"),("Memory","16 GB"),("Disk","3.5 / 32 GB")]),
  ("g", "Check the sign-in page on a phone", "Running · 48m left", "Android", "api36-phone", "", [("Started","23:12"),("CPU","4 cores"),("Memory","8 GB")]),
]
def row(mode, dot, title, facts, os, name, digest, cells):
    strip = "".join(f"<span><i>{k}</i> <b>{v}</b></span>" for k, v in cells)
    if mode == "today":
        lead, line = f'<em class="{dot}"></em>', f"{facts} · " + (f"{name}{digest}" if os == "Linux" else f"{os} · {name}")
    else:
        lead, line = f'<div class="os">{ICON[os]}<em class="{dot}"></em></div>', f"<b>{os}</b> · {name} · {facts}"
    return f'<div class="row">{lead}<div class="t"><h4>{html.escape(title)}</h4><p>{line}</p><div class="strip">{strip}</div></div></div>'
def phone(mode):
    top = ""
    if mode == "b":
        top = '<div class="cap">Sandbox types</div><div class="types">' + "".join(f'<div>{ICON[n]}<b>{n}</b><span>{d}</span></div>' for n, d in TYPES) + "</div>"
    return f'<div class="phone"><div class="bar">Sandboxes</div>{top}<div class="cap">History</div><div class="card"><div class="head">All sandboxes<span>511</span></div>{"".join(row(mode, *r) for r in ROWS)}</div></div>'
cols = [("today","Today","The type is grey text on some rows and missing on Linux"),
        ("a","A · An icon on every row","The icon replaces the dot and carries the state on its corner. The system name leads the line"),
        ("b","B · A, plus the types at the top (recommended)","The top of the page names every type, even to someone who has only used Linux")]
body = "".join(f"<section><h2>{t}</h2><p class='lede'>{d}</p>{phone(m)}</section>" for m, t, d in cols)
css = """*{box-sizing:border-box;margin:0}body{width:1390px;padding:32px;background:#e9ebef;color:#1c1f24;font:14px/1.45 Inter,"Noto Sans",sans-serif}
h1{font-size:24px;margin-bottom:6px}.intro{margin-bottom:22px}main{display:flex;gap:28px}section{width:424px}h2{font-size:15px}.lede{color:#5b616b;height:44px;font-size:13px}
.phone{background:#1c1c1e;color:#fff;border-radius:30px;padding:0 14px 18px}.bar{text-align:center;font-weight:600;font-size:16px;padding:16px 0 6px}.cap{color:#98989f;font-weight:600;font-size:14px;padding:12px 18px 7px}
.card{background:#2c2c2e;border-radius:24px;padding:0 18px 4px}.head{display:flex;justify-content:space-between;font-size:16px;padding:14px 0;border-bottom:1px solid #444}.head span{color:#98989f}
.types{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}.types div{background:#2c2c2e;border-radius:18px;padding:13px 6px;display:flex;flex-direction:column;align-items:center;text-align:center}.types svg{width:28px;height:28px;color:#6b93ff;margin-bottom:6px}.types b{font-size:15px;font-weight:600}.types span{font-size:11.5px;color:#98989f}
.row{display:flex;gap:10px;padding:15px 0;border-bottom:1px solid #444}.row:last-child{border:0}.t{flex:1;min-width:0}em{width:8px;height:8px;border-radius:50%;margin-top:7px;flex:none}.g{background:#62ca62}
.os{position:relative;width:34px;height:34px;border-radius:9px;background:#3a3a3d;display:grid;place-items:center;flex:none;margin-top:2px}.os svg{width:20px;height:20px}.os em{position:absolute;right:-3px;bottom:-3px;width:11px;height:11px;margin:0;border:2px solid #2c2c2e}
h4{font-size:15.5px;font-weight:500;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}.row p{font-size:13.4px;color:#98989f;margin:2px 0 6px}.row p b{color:#fff;font-weight:600}
.strip{display:grid;grid-template-columns:1fr 1fr;gap:3px;background:#363638;border:1px solid #444;border-radius:8px;padding:6px 9px;font-size:13px}.strip i{font-style:normal;color:#98989f}.strip b{font-weight:600}
ul{margin-top:22px;padding-left:20px}"""
notes = """<ul><li>Not drawn: the Enable switch, Usage, and Running and pending, which stay between the types and History.</li>
<li>Running and pending, and the Sandboxes list inside a session, get the same icon and name. Web, macOS, iOS and Android all match.</li>
<li>The types at the top are only those this Orbit server has turned on. macOS joins when macOS sandboxes ship.</li>
<li>The types are information, not buttons: agents create sandboxes, not this page.</li>
<li>The image's version code (@68ecb629791c) leaves the row. A sandbox with no recorded type is an older Linux one and shows as Linux.</li></ul>"""
(HERE / "board.html").write_text(f"<!doctype html><meta charset=utf-8><title>Sandboxes: show the types we support</title><style>{css}</style><h1>Sandboxes: show the types we support</h1><p class=intro>Orbit runs Linux, Windows and Android sandboxes. The page should make that plain at a glance.</p><main>{body}</main>{notes}")
