#!/usr/bin/env python3
"""Writes board.html: what a sandbox row says its operating system is, on an iPhone-width dark list. Render board.png with headless Chromium at 2x."""
import pathlib
ROWS = [
  ("g", "Find the cause of the flaky link spool test and verify both Windows fixes", "Running · 5h 53m left", "Windows", "win11-dev", "", [("Started","23:51"),("CPU","2 cores"),("Memory","8 GB")]),
  ("g", "Reproduce and verify the OrbitKit and apiserver tests that failed on main 4d384b9710", "Running · 7h 23m left", "Linux", "orbit-sandbox", " @68ecb629791c", [("Started","23:21"),("CPU","4 cores"),("Memory","16 GB"),("Disk","3.5 / 32 GB")]),
  ("g", "Check the sign-in page on a phone", "Running · 48m left", "Android", "api36-phone", "", [("Started","23:12"),("CPU","4 cores"),("Memory","8 GB")]),
  ("o", "Check the migration against Postgres 17", "Stopped: stopped by you · Disk kept until Jan 20, 2027", "Linux", "postgres:17", " @e711be2c7ff6", [("Ran","20:02–20:40"),("CPU","2 cores"),("Memory","8 GB"),("Disk","1.1 / 20 GB")]),
]
def line(mode, facts, os, name, digest):
    new = lambda s: f'<mark>{s}</mark>' if os == "Linux" else s
    if mode == "today": tail = f"{name}{digest}" if os == "Linux" else f"{os} · {name}"
    elif mode == "a": tail = f"{new(os)} · {name}"
    else: tail = f"{new(os)} · {name}{digest}"
    return f"{facts} · {tail}"
def phone(mode):
    out = ""
    for dot, title, facts, os, name, digest, cells in ROWS:
        strip = "".join(f"<span><i>{k}</i> <b>{v}</b></span>" for k, v in cells)
        out += f'<div class="row"><em class="{dot}"></em><div><h4>{title}</h4><p>{line(mode, facts, os, name, digest)}</p><div class="strip">{strip}</div></div></div>'
    return f'<div class="phone"><div class="head">All sandboxes<span>511</span></div>{out}</div>'
cols = [("today","Today","A Linux row names only its image"),
        ("a","A · Linux · orbit-sandbox (recommended)","Same shape as Windows and Android. The digest leaves this line, so it stays on one line while running"),
        ("b","B · Linux · orbit-sandbox @68ecb629791c","Keeps the digest. Running rows wrap to two lines on iPhone")]
body = "".join(f"<section><h2>{t}</h2><p class='lede'>{d}</p>{phone(m)}</section>" for m, t, d in cols)
css = """*{box-sizing:border-box;margin:0}body{width:1330px;padding:32px;background:#e9ebef;color:#1c1f24;font:14px/1.45 Inter,"Noto Sans",sans-serif}
h1{font-size:24px;margin-bottom:6px}.intro{max-width:1100px;margin-bottom:22px}main{display:flex;gap:28px}section{width:402px}h2{font-size:15px}.lede{color:#5b616b;height:44px;font-size:13px}
.phone{background:#2c2c2e;color:#fff;border-radius:26px;padding:0 20px 8px;width:402px}.head{display:flex;justify-content:space-between;font-size:16px;padding:16px 0;border-bottom:1px solid #444}.head span{color:#98989f}
.row{display:flex;gap:9px;padding:15px 0;border-bottom:1px solid #444}.row:last-child{border:0}.row>div{flex:1;min-width:0}em{width:8px;height:8px;border-radius:50%;margin-top:6px;flex:none}.g{background:#62ca62}.o{border:2px solid #98989f}
h4{font-size:15.5px;font-weight:500}p{margin:0}.row p{font-size:13.6px;color:#98989f;margin:2px 0 6px}mark{background:none;color:#fff;font-weight:600;outline:1.5px dashed #ff9f0a;outline-offset:1px;border-radius:3px}
.strip{display:grid;grid-template-columns:1fr 1fr;gap:3px;background:#363638;border:1px solid #444;border-radius:8px;padding:6px 9px;font-size:13.4px}.strip i{font-style:normal;color:#98989f}.strip b{font-weight:600}
ul{margin-top:22px;padding-left:20px}"""
notes = """<ul><li>The same words go to web, macOS, iOS and Android. A dashed box marks what is new; it is not part of the design.</li>
<li>Running and pending, above History, puts the system first, as Windows does today: “Linux · orbit-sandbox · Running · 7h 23m left · for …”.</li>
<li>The Sandboxes list inside a session says it the same way: “Linux · orbit-sandbox · 3.5 GB of 32 GB · 7h 23m left”.</li>
<li>A sandbox with no recorded kind is an older Linux one, so it also says Linux.</li></ul>"""
pathlib.Path(__file__).with_name("board.html").write_text(f"<!doctype html><meta charset=utf-8><title>Sandbox rows name their operating system</title><style>{css}</style><h1>Sandbox rows name their operating system</h1><p class=intro>Windows and Android rows already do. Linux rows show only the image, so nothing on them says Linux.</p><main>{body}</main>{notes}")
