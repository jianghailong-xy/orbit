# Generates 01-board.html: web reference, Mac today, Mac proposal (collapsed sidebar).
import os
D = os.path.dirname(os.path.abspath(__file__))
BRAND = '#3370ff'; CANVAS = '#f2f3f5'; BORDER = '#e5e6eb'; T2 = '#4e5969'; T3 = '#86909c'; AMBER = '#f59e0b'

ICONS = {  # simple stroked glyphs standing in for the SF Symbols the rail uses
 'toggle': '<rect x="3" y="4" width="14" height="12" rx="2"/><line x1="8" y1="4" x2="8" y2="16"/>',
 'projects': '<rect x="3" y="3" width="6" height="6" rx="1.5"/><rect x="11" y="3" width="6" height="6" rx="1.5"/><rect x="3" y="11" width="6" height="6" rx="1.5"/><rect x="11" y="11" width="6" height="6" rx="1.5"/>',
 'tasks': '<path d="M3 5l1.5 1.5L7 4"/><line x1="10" y1="5.5" x2="17" y2="5.5"/><circle cx="5" cy="13" r="1.8"/><line x1="10" y1="13" x2="17" y2="13"/>',
 'scheduled': '<rect x="3" y="4.5" width="14" height="12" rx="2"/><line x1="3" y1="8.5" x2="17" y2="8.5"/><line x1="7" y1="3" x2="7" y2="6"/><line x1="13" y1="3" x2="13" y2="6"/>',
 'wiki': '<path d="M5 3h10v14H5.5A1.5 1.5 0 0 1 4 15.5v-11A1.5 1.5 0 0 1 5.5 3z"/><line x1="4" y1="14" x2="15" y2="14"/>',
 'drive': '<path d="M3 6a1.5 1.5 0 0 1 1.5-1.5H8l1.5 2h6A1.5 1.5 0 0 1 17 8v7a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 15z"/>',
 'search': '<circle cx="9" cy="9" r="5"/><line x1="13" y1="13" x2="17" y2="17"/>',
}
def icon(name, color=T2, size=20):
    return f'<svg width="{size}" height="{size}" viewBox="0 0 20 20" fill="none" stroke="{color}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">{ICONS[name]}</svg>'

def lights():
    return ''.join(f'<div class="tl" style="left:{cx-6}px;top:24px;background:{c}"></div>' for cx, c in ((20,'#ff5f57'),(40,'#febc2e'),(60,'#28c840')))

FOLDERS = ['Orbit Android','Orbit Cloud','Orbit Drive','Orbit Infrastructure','Orbit iOS','Orbit Lark','Orbit Link Gateway','Orbit Product &amp; Brand','Orbit Project','Orbit Runner','Orbit SubAgent','Orbit Task']
def session_column(left):
    rows = ''.join(f'<div class="row">{icon("drive", BRAND, 18)}<span>{f}</span></div>' for f in FOLDERS)
    return f'''<div class="col" style="padding-left:{left}px">
      <div class="hdr"><span class="dot"></span><b>orbit-ws01</b></div>
      <div class="newbtn">＋ New session</div>
      <div class="search">{icon("search", T3, 16)}<span>Search sessions</span></div>
      {rows}</div>'''

AVATARS = 'OOOOOOWKWWHMWPOK'
def rail():
    items = [f'<div class="ri" title="Show Sidebar">{icon("toggle", T3)}</div>']
    for n in ('projects','tasks','scheduled','wiki','drive'):
        badge = '<span class="badge">165</span>' if n == 'wiki' else ''
        items.append(f'<div class="ri">{icon(n)}{badge}</div>')
    items.append('<div class="div"></div>')
    for i, a in enumerate(AVATARS):
        sel = ' sel' if i == 0 else ''
        mark = '<span class="run"></span>' if i in (0, 13) else ''
        items.append(f'<div class="ri{sel}"><span class="av">{a}</span>{mark}</div>')
    return f'''<div class="rail"><div class="railband"></div><div class="railitems">{"".join(items)}</div>
      <div class="foot"><span class="me">J</span></div></div>'''

def mark(n, x, y):
    return f'<div class="mk" style="left:{x}px;top:{y}px">{n}</div>'

today = f'''<div class="win">{lights()}
  <div class="tog" style="left:78px;top:16px">{icon("toggle", T3)}</div>
  <div class="card" style="left:8px">{session_column(106)}</div>
  {mark(1, 110, 4)}</div>'''

prop = f'''<div class="win">{rail()}{lights()}
  <div class="card" style="left:56px">{session_column(16)}</div>
  {mark(1, 2, 62)}{mark(2, 2, 110)}{mark(3, 2, 360)}{mark(4, 70, 4)}{mark(5, 2, 690)}</div>'''

web = '<div class="win web"><img src="web-collapsed.png"></div>'

html = f'''<!doctype html><meta charset="utf-8"><title>macOS collapsed sidebar rail</title>
<style>
body{{margin:0;background:#e9eaee;font-family:-apple-system,BlinkMacSystemFont,Inter,'Noto Sans SC',sans-serif;color:#1d2129}}
.board{{display:inline-block;padding:32px 36px;background:#fff}}
h1{{font-size:22px;margin:0 0 4px}} .sub{{color:{T2};font-size:13px;margin:0 0 22px;max-width:1300px;line-height:1.5}}
.frames{{display:flex;gap:28px;align-items:flex-start}}
.frame h2{{font-size:14px;margin:0 0 8px}} .frame p{{font-size:12px;color:{T2};margin:8px 0 0;width:400px;line-height:1.5}}
.win{{position:relative;width:400px;height:720px;background:{CANVAS};border:1px solid #d0d3d9;border-radius:10px;overflow:hidden}}
.web img{{width:288px;display:block}} .web{{width:288px}}
.tl{{position:absolute;width:12px;height:12px;border-radius:50%;z-index:5;box-shadow:inset 0 0 0 .5px rgba(0,0,0,.15)}}
.tog{{position:absolute;width:28px;height:28px;display:flex;align-items:center;justify-content:center;z-index:4}}
.card{{position:absolute;top:8px;right:-20px;bottom:8px;background:#fff;border-radius:12px;box-shadow:0 0 0 1px {BORDER}}}
.col{{padding-right:16px}}
.hdr{{height:44px;display:flex;align-items:center;gap:8px;font-size:16px}} .dot{{width:9px;height:9px;border-radius:50%;background:#22c55e}}
.newbtn{{height:34px;border:1px solid #c9d8ff;background:#eef3ff;color:{BRAND};border-radius:8px;display:flex;align-items:center;padding-left:12px;font-size:14px;margin:4px 0 8px}}
.search{{height:32px;background:#f5f6f8;border:1px solid {BORDER};border-radius:8px;display:flex;align-items:center;gap:8px;padding-left:10px;color:{T3};font-size:13px;margin-bottom:6px}}
.row{{height:40px;display:flex;align-items:center;gap:12px;border-bottom:1px solid #f0f1f3;font-size:14px}}
.rail{{position:absolute;left:0;top:0;bottom:0;width:56px;display:flex;flex-direction:column}}
.railband{{height:52px;flex:none}}
.railitems{{flex:1;overflow:hidden;display:flex;flex-direction:column;align-items:center;gap:4px;padding:8px 0}}
.ri{{position:relative;width:40px;height:40px;border-radius:8px;display:flex;align-items:center;justify-content:center;flex:none}}
.ri.sel{{background:#e8efff}}
.av{{width:28px;height:28px;border-radius:50%;background:#e5e6eb;color:{T2};font-size:12px;font-weight:600;display:flex;align-items:center;justify-content:center}}
.sel .av{{background:{BRAND};color:#fff}}
.run{{position:absolute;right:4px;bottom:4px;width:6px;height:6px;border-radius:50%;background:{BRAND};box-shadow:0 0 0 1.5px {CANVAS}}}
.badge{{position:absolute;top:1px;right:1px;min-width:16px;height:16px;padding:0 4px;box-sizing:border-box;border-radius:999px;background:{AMBER};color:#fff;font-size:11px;line-height:16px;font-weight:600;transform:translate(6px,0)}}
.div{{width:24px;height:1px;background:{BORDER};margin:4px 0;flex:none}}
.foot{{height:56px;border-top:1px solid {BORDER};display:flex;align-items:center;justify-content:center;flex:none}}
.me{{width:28px;height:28px;border-radius:50%;background:#c08457;color:#fff;font-size:12px;font-weight:600;display:flex;align-items:center;justify-content:center}}
.mk{{position:absolute;z-index:9;width:18px;height:18px;border-radius:50%;background:#e5484d;color:#fff;font-size:11px;font-weight:700;display:flex;align-items:center;justify-content:center;box-shadow:0 0 0 2px #fff}}
.notes{{margin-top:26px;display:grid;grid-template-columns:1fr 1fr;gap:24px;max-width:1300px}}
.notes h3{{font-size:14px;margin:0 0 8px}}
table{{border-collapse:collapse;font-size:12px;width:100%}} td,th{{border:1px solid {BORDER};padding:6px 8px;text-align:left;vertical-align:top}} th{{background:#f7f8fa}}
.n{{display:inline-block;width:16px;height:16px;border-radius:50%;background:#e5484d;color:#fff;font-size:10px;font-weight:700;text-align:center;line-height:16px}}
code{{font-family:'JetBrains Mono',monospace;font-size:11px}}
.ask{{background:#fff8e6;border:1px solid #f5d48a;border-radius:8px;padding:10px 12px;font-size:12px;line-height:1.6}}
</style>
<div class="board">
<h1>macOS · collapsed sidebar becomes the web's 56pt icon rail</h1>
<p class="sub">Collapsing the sidebar on the web leaves a 56px rail with the section icons, the workspace avatars and the account. The Mac collapses to 0pt instead (since <code>acf679d4b2</code>, 12-09), so workspaces and sections are out of reach until you reopen it. Proposal: the Mac shows the same rail, with the Show Sidebar button as the rail's first icon (your pick). Frames show the left 400pt of a 1100×720 window.</p>
<div class="frames">
 <div class="frame"><h2>① Web, collapsed (reference, your screenshot)</h2>{web}<p>The collapse button sits at the top of the rail. Then Projects, Tasks, Scheduled, Wiki (165), Drive; a divider; the workspace avatars; the account at the foot.</p></div>
 <div class="frame"><h2>② Mac today, collapsed</h2>{today}<p><span class="n">1</span> No rail. The panel fills the window from x=8, the Show Sidebar button sits beside the traffic lights at x=78, and the column's first row starts at x=114 to clear them. A hover strip on the left edge pops the full sidebar out over the page.</p></div>
 <div class="frame"><h2>③ Mac proposal, collapsed</h2>{prop}<p>The rail sits on the grey canvas at the window's left edge, and the white panel starts at x=56, as on the web.</p></div>
</div>
<div class="notes">
 <div><h3>What changes in ③</h3><table>
 <tr><th>#</th><th>Element</th><th>Rule</th></tr>
 <tr><td><span class="n">1</span></td><td>Show Sidebar</td><td>The first 40×40 rail item, just below the 52pt titlebar strip (y=60). It uses the same icon, tooltip and ⌥⌘S as the button it replaces. The button beside the traffic lights goes away.</td></tr>
 <tr><td><span class="n">2</span></td><td>Sections</td><td>Projects, Tasks, Scheduled, Wiki, Drive in sidebar order. 40×40 items with a 4pt gap, brand tint when selected, and the amber needs-you pill at the top right.</td></tr>
 <tr><td><span class="n">3</span></td><td>Workspaces</td><td>A 24pt divider, then 28pt monogram avatars. The open one is brand blue, a running one gets a 6pt blue dot, and right-click opens the workspace menu. The list scrolls on its own.</td></tr>
 <tr><td><span class="n">4</span></td><td>Traffic lights</td><td>They stay at x=20/40/60. The third one overlaps the panel's top-left corner by about 10pt. The first row moves back to the normal 16pt gutter (x=72), which keeps it 6pt clear of the lights. The 106pt clearance and the +64pt wider session column used while collapsed are dropped.</td></tr>
 <tr><td><span class="n">5</span></td><td>Account</td><td>Your avatar is pinned to the foot above a 1px line, opening the same menu.</td></tr>
 <tr><td>–</td><td>Edge peek</td><td>Removed: the rail sits on that edge, and the web has no peek. The full sidebar comes back only through the button or ⌥⌘S.</td></tr>
 <tr><td>–</td><td>Settings</td><td>Unchanged in this change: Settings keeps its own sidebar and its 0pt collapse.</td></tr>
 </table></div>
 <div><h3>Files</h3><table>
 <tr><td><code>Views/MainView.swift</code></td><td>The collapsed container is 56pt and holds <code>CollapsedSidebarRail</code>. Remove the floating toggle and the edge peek, and update the collapsed clearance in <code>MacChromeLayout</code>.</td></tr>
 <tr><td><code>Views/CollapsedSidebarRail.swift</code></td><td>Already built (unused since 12-09). Add the Show Sidebar item at the top.</td></tr>
 <tr><td>Column headers (Agents, Projects, Tasks, Scheduled, Wiki, Drive)</td><td>Collapsed leading clearance: 106 → the normal gutter while the rail is shown.</td></tr>
 <tr><td>Tests</td><td><code>MacChromeLayoutTests</code>, <code>SidebarLogicTests</code> wiring, <code>CollapsedSidebarRailShotsTests</code>; run on orbit-ws05.</td></tr>
 </table>
 <h3 style="margin-top:16px">For you to decide</h3>
 <div class="ask"><b>Full screen</b> (no traffic lights): recommend moving the button up into the empty 52pt strip at the rail's top, exactly where the web has it, so the icons start 48pt higher. The alternative is to keep it in the same spot as windowed.<br><b>Edge peek</b>: recommend removing it, as described above. Say if you want to keep it.</div></div>
</div></div>'''
open(os.path.join(D, '01-board.html'), 'w').write(html)
