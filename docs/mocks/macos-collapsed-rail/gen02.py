# Generates 02-lights.html: one frame per way of making room for the traffic lights beside the collapsed rail.
import os, re, sys
D = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, D)
import gen  # reuses the 01 board's icons, rail rows and column (regenerates 01-board.html unchanged)
from gen import icon, session_column, mark, AVATARS, T3, T2, BRAND
STYLE = re.search(r'<style>.*?</style>', open(os.path.join(D, '01-board.html')).read(), re.S).group(0)

def lights(xs=(20, 40, 60), ys=(30, 30, 30)):
    cols = ('#ff5f57', '#febc2e', '#28c840')
    return ''.join(f'<div class="tl" style="left:{x-6}px;top:{y-6}px;background:{c}"></div>' for x, y, c in zip(xs, ys, cols))

def rail(width, band=52, toggle_in_band=False):
    items = [] if toggle_in_band else [f'<div class="ri">{icon("toggle", T3)}</div>']
    for n in ('projects', 'tasks', 'scheduled', 'wiki', 'drive'):
        badge = '<span class="badge">165</span>' if n == 'wiki' else ''
        items.append(f'<div class="ri">{icon(n)}{badge}</div>')
    items.append('<div class="div"></div>')
    for i, a in enumerate(AVATARS):
        sel = ' sel' if i == 0 else ''
        dot = '<span class="run"></span>' if i in (0, 13) else ''
        items.append(f'<div class="ri{sel}"><span class="av">{a}</span>{dot}</div>')
    head = f'<div class="ri">{icon("toggle", T3)}</div>' if toggle_in_band else ''
    return f'''<div class="rail" style="width:{width}px"><div class="railband" style="height:{band}px;display:flex;align-items:center;justify-content:center;padding-top:8px;box-sizing:border-box">{head}</div>
      <div class="railitems">{"".join(items)}</div><div class="foot"><span class="me">J</span></div></div>'''

def win(inner, label=''):
    return f'<div class="win">{inner}</div>'

a = win(rail(80) + lights() + f'<div class="card" style="left:80px">{session_column(16)}</div>'
        + '<div class="meas" style="left:66px;top:46px;width:14px"></div><div class="mt" style="left:60px;top:50px">14</div>')
afs = win(rail(56, toggle_in_band=True) + f'<div class="card" style="left:56px">{session_column(16)}</div>')
b = win(rail(56) + lights() + f'<div class="card" style="left:56px;top:52px">{session_column(16)}</div>'
        + '<div class="band44"></div>')
c = win(rail(56, band=72) + lights(xs=(28, 28, 28), ys=(22, 42, 62)) + f'<div class="card" style="left:56px">{session_column(16)}</div>')

extra = '''<style>
.meas{position:absolute;height:0;border-top:1.5px solid #e5484d;z-index:9}
.mt{position:absolute;z-index:9;font-size:10px;font-weight:700;color:#e5484d;width:26px;text-align:center}
.band44{position:absolute;left:56px;right:0;top:8px;height:44px;z-index:8;background:repeating-linear-gradient(135deg,rgba(229,72,77,.10) 0 6px,transparent 6px 12px);border:1px dashed rgba(229,72,77,.6);box-sizing:border-box}
.frame p b{color:#1d2129}
.rec{display:inline-block;margin-left:6px;padding:1px 7px;border-radius:999px;background:#e8efff;color:#3370ff;font-size:11px;font-weight:600}
</style>'''

def frame(title, body, text):
    return f'<div class="frame"><h2>{title}</h2>{body}<p>{text}</p></div>'

html = f'''<!doctype html><meta charset="utf-8"><title>macOS collapsed rail · traffic lights</title>{STYLE}{extra}
<div class="board">
<h1>macOS · collapsed rail and the traffic lights</h1>
<p class="sub">The traffic lights span x 14–66 at y 24–36. With the web's 56pt rail, the panel's corner (x 56, y 8) sits under the third light (board 01, frame ③). Each frame below shows one way out, as the left 400pt of a 1100×720 window.</p>
<div class="frames">
{frame('Ⓐ 80pt rail, windowed <span class="rec">Recommended</span>', a, '<b>The rail is 80pt only while the lights show.</b> The panel starts at x=80, 14pt clear of the green light. The middle light sits at x=40, over the rail\'s icon column, so the lights read as the rail\'s header, as in Finder, Mail and Notes. <b>Cost:</b> 24pt wider than the web\'s rail.')}
{frame('Ⓐ in full screen', afs, '<b>No lights, so it is exactly the web:</b> a 56pt rail, the button in the top strip, then the sections. Entering or leaving full screen glides the rail between 56 and 80.')}
{frame('Ⓑ Panel below the lights', b, '<b>The 56pt rail stays.</b> The panel\'s top drops from y=8 to y=52, leaving a grey strip across the whole window for the lights. <b>Cost:</b> every page loses 44pt of height (hatched), and the header no longer lines up with the expanded sidebar\'s.')}
{frame('Ⓒ Lights stacked in the rail', c, '<b>The 56pt rail stays</b>, and the three buttons move into a column at the rail\'s top (repositioned through AppKit). <b>Cost:</b> no Mac app does this, macOS updates can move them back or break the hit areas, and the rail\'s content starts 20pt lower.')}
</div></div>'''
open(os.path.join(D, '02-lights.html'), 'w').write(html)
