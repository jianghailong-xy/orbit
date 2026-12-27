"""Draws board.html from the real evidence of one task. Usage: python3 build.py > board.html"""
from html import escape as h
P1 = "Replaces revision 2; adds the isolation proof, the full record of the exit-1 failure and the module tests."
CAUSE = "Cause: on some restores Virtualization unplugs the guest's display for about 6 ms. If WindowServer sees it, the Dock redraws wallpaper and icons (redraw-guest-log.txt)…"
G = ["OPEN: screencapture failed once, with no known cause. Create 11 of the first 20 on the new image, with the older filter (bgj_57b43118ada0): 'the guest's screencapture exited 125…",
     "About create 11: the Mac's load average was 17.9 at the end of the run, 2.5 minutes later; it was not read at the failure. The host's log shows an ordinary restore with no unplug.",
     "The filter's log does not name 169.254.10.10. The filter answers ARP for 169.254.169.254 alone, so nothing answers for any other address of that range and the guest gives up by itself."]
NEW = "A screenshot taken right after a macOS sandbox is created now shows the whole desktop. Creating a sandbox takes about a second longer than before."
NG = ["One screenshot failed with no known cause. It has not happened again.",
      "Acting in the first 13 seconds without a screenshot can still hit the redraw.",
      "The full runner-go and apiserver test suites were not run."]
def gaps(items, n, more=True):
    lis = ''.join(f'<li><span class="clamp">{h(g)}</span></li>' for g in items)
    return f'<div class="gt">Not proven <i>{n}</i></div><ul class="gaps">{lis}</ul>' + ('<div class="link">Show all 8</div>' if more else '')
def foot(): return '<div class="foot"><div><b>Details</b><small>19 cited runs · 3 files · cffa5f8fd</small></div><span class="chev">›</span></div>'
def phone(body, status, tone, sec, title="macOS sandbox: the desktop is still being redrawn for a few seconds after a restore, so an early screenshot is incomplete"):
    return f'<div class="phone"><div class="bar"><span class="rb">‹</span><span class="rb">•••</span></div><div class="scr"><h3>{h(title)}</h3><span class="pill {tone}">● {status}</span><h4>{sec}</h4>{body}<h4>Done means</h4><div class="card next">Judged by · submitted evidence</div></div></div>'
def card(head, tone, text, rest, extra=''):
    return f'<div class="card"><div class="dec {tone}">{head}</div>{extra}<p class="claim">{h(text)}</p>{rest}</div>'
acc = '<b>✓ Accepted</b> by a reviewing agent · 1m ago'
A = card(acc, 'ok', P1, gaps(G, 8) + foot())
B = card(acc, 'ok', NEW, gaps(NG, 8) + foot())
C = card('<b>Waiting for your decision</b> · 1m ago', 'ask', NEW, gaps(NG, 8) + foot() + '<div class="btns"><span>Send back…</span><span class="pri">Accept</span></div>')
runs = ["bash /mnt/tmp/m35/kit/run.sh", "ssh -o ServerAliveInterval=30 <lab-mac> 'cd ~/orbit-ma…", "ssh -o ServerAliveInterval=30 <lab-mac> 'cd ~/orbit-ma…", "sleep 3; ssh <lab-mac> 'bash ~/orbit-macvm/desktop-35L…"]
D = (f'<h4>What was delivered</h4><div class="card"><p class="claim">{h(P1)}</p><p class="claim">{h(CAUSE)}</p><div class="link">Show more</div></div>'
     f'<h4>Not proven</h4><div class="card row"><span>8 items</span><span class="chev">›</span></div>'
     '<h4>Files</h4><div class="card rows">' + ''.join(f'<div class="row"><span>{x}</span><span class="chev">›</span></div>' for x in ["8 files · 2.1 MB", "10 files · 41 KB", "4 files · 12 KB"]) + '</div>'
     '<h4>Commit</h4><div class="card mono">cffa5f8fd</div>'
     '<h4>Cited runs</h4><div class="card rows">' + ''.join(f'<div class="run mono">{h(r)}</div>' for r in runs) + '<div class="link">Show all 19</div></div>')
Dp = f'<div class="phone"><div class="bar"><span class="rb">‹</span><span class="t">Evidence<small>Revision 3 · accepted 1m ago</small></span><span class="rb">•••</span></div><div class="scr">{D}</div></div>'
css = '''*{box-sizing:border-box}body{margin:0;background:#dfe2e8;font-family:-apple-system,"SF Pro Text",Inter,"Liberation Sans",Arial,sans-serif;color:#000}
.board{width:1780px;padding:36px 40px}h1{font-size:28px;margin:0 0 6px}.sub{font-size:16px;color:#444;margin:0 0 26px;max-width:1300px;line-height:1.45}
.r{display:flex;gap:32px;align-items:flex-start}.c{width:401px}.cap{font-size:17px;font-weight:700;margin:0 0 4px}.cap+div{font-size:14px;color:#444;line-height:1.4;height:62px}
.phone{width:401px;height:870px;overflow:hidden;background:#f2f2f7;border:4px solid #1c1c1e;border-radius:44px}
.bar{display:flex;justify-content:space-between;align-items:center;padding:20px 16px 6px}.rb{width:40px;height:40px;border-radius:50%;background:#fff;box-shadow:0 0 0 1px #ddd;display:flex;align-items:center;justify-content:center;font-size:13px}.rb:first-child{font-size:26px;padding-bottom:4px}
.t{font-weight:600;font-size:17px;text-align:center}.t small{display:block;font-weight:400;font-size:12px;color:#777}
.scr{padding:4px 16px}h3{font-size:20px;line-height:1.25;margin:8px 4px 8px}h4{font-size:18px;margin:20px 16px 8px}
.pill{font-size:13px;border-radius:12px;padding:3px 10px;margin-left:4px;background:#e4e4ea;color:#555}.pill.ok{background:#dcf3e2;color:#207a3c}.pill.ask{background:#ffecd2;color:#a85a00}
.card{background:#fff;border-radius:24px;padding:16px 18px;font-size:16px;line-height:1.36}.next{color:#666;font-size:15px}
.dec{font-size:14px;color:#6b6b70;margin-bottom:10px}.dec.ok b{color:#207a3c}.dec.ask b{color:#a85a00}.claim{margin:0 0 12px;overflow-wrap:anywhere}
.gt{font-size:14px;font-weight:600;border-top:1px solid #e8e8ec;padding-top:12px}.gt i{font-style:normal;font-weight:400;color:#777;margin-left:3px}
.gaps{margin:6px 0 0;padding-left:17px;font-size:15px;color:#48484c}.gaps li{margin-bottom:6px}.clamp{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.link{color:#2f62e8;font-size:15px;font-weight:600;margin-top:8px}.foot,.row{display:flex;justify-content:space-between;align-items:center}.foot{border-top:1px solid #e8e8ec;margin-top:13px;padding-top:12px}.foot b{font-weight:600}.foot small{display:block;color:#6b6b70;font-size:13px;margin-top:1px}.chev{color:#b5b5ba;font-size:22px;line-height:1}
.btns{display:flex;gap:10px;margin-top:14px}.btns span{flex:1;text-align:center;padding:11px;border-radius:14px;background:#ececf1;font-weight:600}.btns .pri{background:#2f62e8;color:#fff}
.rows{padding:4px 18px 12px}.rows .row,.run{padding:10px 0;border-bottom:1px solid #ececf0}.mono{font-family:ui-monospace,Menlo,"DejaVu Sans Mono",monospace;font-size:13px;overflow-wrap:anywhere}'''
cols = [("1 · Finished task, text as agents write it today", "Real evidence from the task you photographed. The layout is better; the first sentence still tells you nothing.", phone(A, 'Done', 'ok', 'Delivered')),
        ("2 · Same task, with the new writing rule", "Text rewritten from the same evidence as an example. This is the target.", phone(B, 'Done', 'ok', 'Delivered')),
        ("3 · When it waits for you", "The same card with the two buttons. Example: this task was in fact accepted by a reviewing agent.", phone(C, 'In review', 'ask', 'Evidence')),
        ("4 · After tapping Details", "Everything the agent submitted: full text, files, commit and runs.", Dp)]
print(f'<!doctype html><html lang="en"><meta charset="utf-8"><title>Task evidence card</title><style>{css}</style><body><div class="board"><h1>Task evidence card: the result first, the proof one tap away</h1><p class="sub">Proposal, not built. iPhone, light mode. A sent-back task uses the same card, with the reviewer\'s reason directly under the first line.</p><div class="r">' + ''.join(f'<div class="c"><div class="cap">{a}</div><div>{b}</div>{p}</div>' for a, b, p in cols) + '</div></div></body></html>')
