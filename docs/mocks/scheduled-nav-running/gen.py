"""Board: Scheduled's running mark in the nav on every client.
Web frames are the real sidebar (TasksSidePanel rendered by vitest, dumped to dump.json) under the real index.css;
the native frames are drawn. Usage: python3 gen.py <dump.json> <index.css> > 01-board.html"""
import json, sys, html
dump = json.load(open(sys.argv[1])); css = sys.argv[2]

CAL = '<svg viewBox="0 0 24 24" width="{s}" height="{s}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>'
GRID = '<svg viewBox="0 0 24 24" width="{s}" height="{s}" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/></svg>'
TASK = '<svg viewBox="0 0 24 24" width="{s}" height="{s}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M4 7l2 2 3-3M11 7.5h9M5 16.5h3M11 16.5h9"/></svg>'
BOOK = '<svg viewBox="0 0 24 24" width="{s}" height="{s}" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M5 4.5h11a3 3 0 013 3v12H8a3 3 0 01-3-3z"/><path d="M5 16.5a3 3 0 013-3h11"/></svg>'

def web(key, collapsed=False):
    h = dump[key].replace('Ctrl P', '\u2318P')  # jsdom is not a Mac; the owner's browser shows \u2318
    if collapsed: h = h.replace('class="app-nav"', 'class="app-nav collapsed"', 1).replace('width: 280px', 'width: 56px', 1)
    return f'<div class="app-shell bd-web{" bd-web-rail" if collapsed else ""}">{h}</div>'

def mac_row(icon, label, sel=False, count=0, dot=False):
    d = '<i class="mac-dot"></i>' if dot else ''
    c = f'<b class="mac-count">{count}</b>' if count else ''
    return f'<div class="mac-row{" sel" if sel else ""}"><span class="mac-ico">{icon.format(s=17)}{d}</span><span>{label}</span>{c}</div>'

def mac(dot, count=2):
    return f'''<div class="mac"><div class="mac-brand"><span class="mac-lights"><i></i><i></i><i></i></span></div>
    {mac_row(GRID,"Projects")}{mac_row(TASK,"Tasks")}{mac_row(CAL,"Scheduled",count=count,dot=dot)}{mac_row(BOOK,"Wiki",count=173)}</div>'''

def mac_rail(dot, count=2):
    def it(icon, c=0, d=False):
        return f'<div class="rail-it">{icon.format(s=17)}{f"<b class=rail-badge>{c}</b>" if c else ""}{"<i class=rail-dot></i>" if d else ""}</div>'
    return f'<div class="rail">{it(GRID)}{it(TASK)}{it(CAL,count,dot)}{it(BOOK,173)}</div>'

def ios(dot, count=2):
    def row(icon, label, c=0, d=False, cap='red'):
        cc = f'<b class="ios-cap {cap}">{c}</b>' if c else ''
        return f'<div class="ios-row"><span class="ios-ico">{icon.format(s=22)}{"<i class=ios-dot></i>" if d else ""}</span><span>{label}</span>{cc}</div>'
    return f'<div class="phone ios">{row(GRID,"Projects")}{row(TASK,"Tasks")}{row(CAL,"Scheduled",count,dot)}{row(BOOK,"Wiki",173,cap="amber")}</div>'

def android(dot, count=2):
    def row(icon, label, c=0, d=False):
        cc = f'<b class="and-count">{c}</b>' if c else ''
        return f'<div class="and-row"><span class="and-ico">{icon.format(s=24)}{"<i class=and-dot></i>" if d else ""}</span><span>{label}</span>{cc}</div>'
    return f'<div class="phone and">{row(GRID,"Projects")}{row(TASK,"Tasks")}{row(CAL,"Scheduled",count,dot)}{row(BOOK,"Wiki",173)}</div>'

def frame(title, body, note=''):
    return f'<div class="bd-frame"><div class="bd-ft">{title}</div>{body}<div class="bd-fn">{note}</div></div>'

def strip(n, name, frames, who):
    return f'<section class="bd-strip"><h2><span class="bd-n">{n}</span>{name} <small>{who}</small></h2><div class="bd-row">{"".join(frames)}</div></section>'

print(f'''<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="file://{css}"><style>
body{{margin:0;background:#f2f2f5}}
.board{{width:1880px;padding:44px;font-family:Inter,-apple-system,sans-serif;color:#1d1d1f;background:#f2f2f5}}
.board h1{{font-size:30px;margin:0 0 8px}} .bd-lead{{font-size:15px;color:#555;line-height:1.55;max-width:1700px;margin:0 0 26px}}
.bd-strip{{background:#fff;border-radius:18px;padding:22px 26px;margin-bottom:20px}}
.bd-strip h2{{font-size:19px;margin:0 0 14px;display:flex;align-items:center;gap:10px}} .bd-strip h2 small{{font-weight:400;color:#777;font-size:14px}}
.bd-n{{display:inline-grid;place-items:center;width:26px;height:26px;border:2px solid #1d1d1f;border-radius:50%;font-size:14px}}
.bd-row{{display:flex;gap:28px;align-items:flex-start}}
.bd-frame{{display:flex;flex-direction:column;gap:8px}} .bd-ft{{font-size:14px;font-weight:600}} .bd-fn{{font-size:12.5px;color:#666;max-width:330px;line-height:1.45}}
.anticon svg{{width:1em;height:1em;fill:currentColor}}
.bd-web{{height:300px;overflow:hidden;border:1px solid #ddd;border-radius:12px;display:block!important;min-height:0!important;width:280px}}
.bd-web .app-nav{{height:300px!important;position:static!important}}
.bd-web-rail{{width:56px}} .bd-web .tp-user, .bd-web [class*=tp-user]{{visibility:hidden}}
.mac{{width:250px;background:#f6f6f7;border:1px solid #ddd;border-radius:12px;padding:0 8px 10px;font:13px Inter,sans-serif}}
.mac-brand{{height:44px;display:flex;align-items:center}} .mac-lights i{{display:inline-block;width:12px;height:12px;border-radius:50%;margin-right:8px;background:#ff5f57}} .mac-lights i:nth-child(2){{background:#febc2e}} .mac-lights i:nth-child(3){{background:#28c840}}
.mac-row{{height:36px;display:flex;align-items:center;gap:10px;padding:0 10px;border-radius:8px;color:#1d1d1f}}
.mac-ico{{position:relative;display:flex;color:#6b6b70}} .mac-count{{margin-left:auto;color:#c8780a;font-size:12px}}
.mac-dot{{position:absolute;right:-3px;bottom:-2px;width:6px;height:6px;border-radius:50%;background:#3370ff;box-shadow:0 0 0 1.5px #f6f6f7}}
.rail{{width:56px;background:#f6f6f7;border:1px solid #ddd;border-radius:12px;padding:10px 0;display:flex;flex-direction:column;align-items:center;gap:4px}}
.rail-it{{position:relative;width:40px;height:40px;display:grid;place-items:center;color:#6b6b70}}
.rail-badge{{position:absolute;top:1px;right:1px;min-width:16px;height:16px;padding:0 4px;box-sizing:border-box;border-radius:99px;background:#e8900c;color:#fff;font-size:10.5px;line-height:16px;text-align:center}}
.rail-dot{{position:absolute;right:4px;bottom:4px;width:6px;height:6px;border-radius:50%;background:#3370ff;box-shadow:0 0 0 1.5px #f6f6f7}}
.phone{{width:330px;background:#fff;border:1px solid #ddd;border-radius:22px;padding:12px 10px}}
.ios-row{{height:50px;display:flex;align-items:center;gap:12px;padding:0 12px;font-size:17px}}
.ios-ico{{position:relative;width:24px;display:flex;justify-content:center}}
.ios-dot{{position:absolute;right:-3px;bottom:-3px;width:10px;height:10px;border-radius:50%;background:#007aff;box-shadow:0 0 0 2px #fff}}
.ios-cap{{margin-left:auto;min-width:18px;height:18px;border-radius:9px;color:#fff;font-size:12px;display:grid;place-items:center;padding:0 5px}} .ios-cap.red{{background:#ff3b30}} .ios-cap.amber{{background:#ff9500}}
.and{{font-family:Roboto,Inter,sans-serif}}
.and-row{{height:52px;display:flex;align-items:center;gap:12px;padding:0 14px;font-size:16px}}
.and-ico{{position:relative;display:flex;color:#1b1b1f}}
.and-dot{{position:absolute;right:-3px;bottom:-3px;width:10px;height:10px;border-radius:50%;background:#3d5afe;box-shadow:0 0 0 2px #fff}}
.and-count{{margin-left:auto;color:#ff9500;font-size:12px}}
.bd-rules{{display:grid;grid-template-columns:1fr 1fr;gap:20px}} .bd-rules .bd-strip{{margin:0}}
.bd-rules table{{border-collapse:collapse;width:100%;font-size:14px}} .bd-rules td,.bd-rules th{{text-align:left;padding:7px 8px;border-bottom:1px solid #eee}}
.bd-rules li{{font-size:14px;line-height:1.6}} code{{font-family:'JetBrains Mono',monospace;font-size:12.5px;background:#f1f1f4;padding:1px 4px;border-radius:4px}}
</style></head><body><div class="board">
<h1>Scheduled in the nav: show when a run is running</h1>
<p class="bd-lead">Your ruling on <code>docs/mocks/ios-folder-row-trailing</code> (option A, 2026-12-12): running is a blue dot on the icon's corner, never a trailing spinner or a count. Scheduled follows it on every client. The amber or red number (schedules failing or held) stays where it is. The dot appears only while a run is <b>RUNNING</b>: a run queued for a free slot, or one waiting for your approval, does not light it. Web frames are the real sidebar (component markup under the app's CSS); the Mac, iPhone and Android frames are drawn to match.</p>
{strip(1,"Web",[frame("Before: nothing running",web("before")),frame("After: a run is running, 2 need you",web("running"),"Dot on the calendar's corner; the count stays."),frame("After: running, nothing needs you",web("runningOnly")),frame("Collapsed",web("running",True),"The rail's dot, bottom-right.")],"real component render")}
{strip(2,"Mac",[frame("Before",mac(False)),frame("After: sidebar",mac(True),"6pt brand dot on the icon, as the web."),frame("Before: collapsed rail",mac_rail(False)),frame("After: collapsed rail",mac_rail(True),"Count top-right, dot bottom-right, as a workspace avatar.")],"drawn")}
{strip(3,"iPhone drawer",[frame("Before",ios(False)),frame("After",ios(True),"10pt dot on the icon (the folder rows' size); red count stays.")],"drawn")}
{strip(4,"Android drawer",[frame("Before",android(False)),frame("After",android(True),"10dp dot in DrawerRow's icon badge slot; orange count stays.")],"drawn")}
<div class="bd-rules"><section class="bd-strip"><h2>Rules</h2><table>
<tr><th>Runs of any schedule</th><th>Dot</th><th>Count</th></tr>
<tr><td>One is RUNNING</td><td>Yes</td><td>unchanged</td></tr>
<tr><td>Only QUEUED (waiting for a slot)</td><td>No</td><td>unchanged</td></tr>
<tr><td>Only AWAITING_APPROVAL</td><td>No</td><td>unchanged</td></tr>
<tr><td>None, or all ended</td><td>No</td><td>unchanged</td></tr></table></section>
<section class="bd-strip"><h2>Files</h2><ul>
<li>Rule: <code>scheduleRunning</code> (shared), <code>ScheduleDisplay.running</code> (Swift, Kotlin)</li>
<li>Web: <code>TasksSidePanel.tsx</code>, <code>index.css</code></li>
<li>Mac: <code>MainView.swift</code>, <code>CollapsedSidebarRail.swift</code>; iPhone: <code>CompactShell.swift</code></li>
<li>Android: <code>MainActivity.kt</code>, <code>ScheduledPage.kt</code></li></ul></section></div>
</div></body></html>''')
