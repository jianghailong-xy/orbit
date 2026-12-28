# Writes board.html: python3 gen.py, then node render.mjs "$PWD/board.html" "$PWD/board.png".
# Base styles come from ../project-page-agent-first/board.html. All example data is invented.
import pathlib, re
here = pathlib.Path(__file__).parent
base = re.search(r'(?s)<style>(.*?)</style>', (here / '../project-page-agent-first/board.html').read_text()).group(1)
CSS = base + '''
.col{min-width:0}
.res{border:1.5px solid #9ccfa5;background:#fbfefb;border-radius:11px;padding:13px 14px;margin-bottom:14px}
.res .k{color:#1e7b34}.res .t{font-weight:650;font-size:16px;margin:3px 0 7px}
.res ul{margin:0 0 11px;padding-left:18px;font-size:13.5px;line-height:1.55}
.res .foot{display:flex;gap:10px;font-size:12.5px;color:#666;border-top:1px solid #e3efe5;padding-top:9px;align-items:center}
.res .foot a,.row a{color:#3b6cf6;margin-left:auto}
.shots{display:grid;grid-template-columns:repeat(3,1fr);gap:9px;margin-bottom:11px}
.cap2{font-size:12px;color:#444;line-height:1.35;margin-top:5px}
.shot{border:1px solid #d8d8de;border-radius:8px;height:112px;background:#fff;overflow:hidden;padding:9px;font-size:9px;color:#333;position:relative}
.shot.dark{background:#1c1d22;color:#ddd;border-color:#1c1d22}
.shot b{display:block;font-size:10px;margin-bottom:6px}
.ln{display:flex;align-items:center;gap:5px;padding:4px 0;border-top:1px solid #8883}
.ln i{width:6px;height:6px;border-radius:50%;background:#2e7d32}.ln em{margin-left:auto;font-style:normal;background:#3b6cf6;color:#fff;border-radius:8px;padding:0 5px}
.big .shot{height:330px;font-size:19px;padding:24px}.big .shot b{font-size:22px;margin-bottom:12px}.big .ln{padding:11px 0;gap:11px}.big .ln i{width:12px;height:12px}.big .ln em{border-radius:14px;padding:0 11px}
.big{position:absolute;left:34px;right:34px;top:120px;z-index:6;background:#fff;border-radius:12px;padding:14px;box-shadow:0 12px 40px #0004}
.big .nav{display:flex;justify-content:space-between;margin-top:9px;font-size:13px;color:#555}
.chk{font-size:13px;line-height:1.7;margin-bottom:10px}.chk span{color:#1e7b34;font-weight:700;margin-right:7px}
.row{display:flex;gap:12px;align-items:center;border-top:1px solid #ececf0;padding:11px 0;font-size:13px}
.row .shot{width:92px;height:58px;padding:5px;font-size:5px;flex:none}.row .shot b{font-size:6px;margin-bottom:2px}.row .shot .ln{padding:1px 0}
.row .none{width:92px;height:58px;border-radius:8px;background:#f3f3f6;color:#777;font-size:11px;display:flex;align-items:center;justify-content:center;flex:none}
.row strong{display:block;font-size:13.5px}.row small{color:#666;font-size:12.5px}
.phone .shots{display:flex;overflow:hidden;margin-right:-14px}.phone .shots>div{flex:0 0 205px}
.miss0{border:2px dashed #d93025;border-radius:10px;color:#b4372c;padding:15px;font-size:13px;margin-bottom:14px}
'''
def shot(kind='list', dark=False):
    body = {'list': '<b>Sessions</b><div class="ln"><i></i>Release notes<em>3</em></div><div class="ln"><i></i>Fix login<em>1</em></div><div class="ln"><i></i>Weekly report</div>',
            'set': '<b>Settings · Sync</b><div class="ln">Show unread badge<em>On</em></div><div class="ln">Count muted sessions<em>Off</em></div>'}[kind]
    return f'<div class="shot{" dark" if dark else ""}">{body}</div>'
def head(pill='<span class="pill p-run">Running</span>'):
    return f'<div class="title">Sync badge polish</div><div class="hrow">{pill}<span class="sp"></span><span class="hbtn">Share</span><span class="more">⋯</span></div><div class="status"><span class="dot" style="background:#3b6cf6"></span><div><div class="s1">7 tasks: 5 done · 2 waiting</div><div class="s2">2 of 4 criteria met</div></div></div><div class="calm"><span class="ck">✓</span>Nothing needs you.</div>'
crit = '<div class="sec"><span class="lbl">Done means</span><div class="crit"><span class="st met"></span><div class="c">The badge count is right after a resume</div></div><div class="crit"><span class="st prog"></span><div class="c">Widgets refresh within a minute</div></div></div>'
det = '<div class="details"><span>Tasks</span><span><b>Landings · 3</b></span><span>Instructions</span></div>'
shots = f'<div class="shots"><div>{shot()}<div class="cap2">Counts after resuming a session</div></div><div>{shot("set")}<div class="cap2">New setting for muted sessions</div></div><div>{shot("list",True)}<div class="cap2">The same list in dark mode</div></div></div>'
def result(mid, title='3 tasks are on main', items=('Badge counts stay right after a resume','Muted sessions can be left out of the count','Shared sync model cleaned up'), sha='9f3c2ab', n='7 of 7'):
    return f'<div class="res"><div class="k">Latest landing · today 14:41</div><div class="t">{title}</div><ul>{"".join(f"<li>{i}</li>" for i in items)}</ul>{mid}<div class="foot"><span>✓ {n} checks passed</span><span>{sha}</span><a>Details</a></div></div>'
def frame(t, cap, inner, cls='page'):
    return f'<div class="col"><h3>{t}</h3><div class="cap">{cap}</div><div class="{cls}">{inner}</div></div>'
B = result(shots)
D = result('<div class="chk"><div><span>✓</span>Unit tests</div><div><span>✓</span>Database migration on a copy</div><div><span>✓</span>Retry after a dropped connection</div></div>', '1 task is on main', ('Sync retries after a dropped connection',), '41d07be', '3 of 3')
rows = f'''<div class="title">Landings</div><div class="s2" style="margin-bottom:10px">Sync badge polish · newest first</div>
<div class="row">{shot()}<div><strong>3 tasks are on main</strong><small>Today 14:41 · 9f3c2ab · 3 images</small></div><a>Details</a></div>
<div class="row"><div class="none">No images</div><div><strong>1 task is on main</strong><small>Yesterday 18:05 · 41d07be · 3 checks passed</small></div><a>Details</a></div>
<div class="row">{shot("set")}<div><strong>1 task is on main</strong><small>Dec 24 · c80e51f · 1 image</small></div><a>Details</a></div>'''
big = f'<div class="scrim"></div><div class="big">{shot()}<div class="cap2" style="font-size:14px">Counts after resuming a session</div><div class="nav"><span>‹ Previous</span><span>1 of 3</span><span>Next ›</span></div></div>'
html = f'''<!doctype html><html><head><meta charset="utf-8"><title>Coming back after a landing</title><style>{CSS}</style></head><body><div class="board">
<h1>Coming back after a landing <span class="tag new">proposed</span></h1><div class="sub">You left while the agents were working. The landing finished without you. When you open the project again, the page shows what is now on main and what it looks like. Example data and screenshots are invented.</div>
<div class="cols" style="margin-top:26px">
{frame('A · Today <span class="tag today">current web</span>', 'The landing card leaves the page as soon as it lands, and its images go with it.', head()+'<div class="miss0">Nothing here says what landed or shows its images.</div>'+crit+'<div class="details"><span>Tasks</span><span>How it runs</span><span>Instructions</span></div>')}
{frame('B · You come back <span class="tag new">proposed</span>', 'The latest landing stays: the tasks, the images with their captions, and the check result.', head()+B+crit+det)}
{frame('C · Press an image', 'It enlarges in place, with its caption. Previous and Next move through this landing.', head()+B+crit+big)}
{frame('D · Nothing visual changed', 'No empty image boxes and no pictures of logs: the checks are named instead.', head()+D+crit+det)}
{frame('E · Landings · 3', 'Earlier landings, opened from the button at the bottom of the page.', rows)}
{frame('F · On a phone', 'The same block; the images scroll sideways.', head()+B, 'phone')}
</div>
<h2>Rules</h2><table class="rules"><tr><th>What</th><th>Rule</th></tr>
<tr><td>Which landing</td><td>The newest one that reached main. It stays until a newer one lands, also after the project is done.</td></tr>
<tr><td>While another is running</td><td>The running landing card comes first; the latest result stays below it.</td></tr>
<tr><td>What it says</td><td>Task titles, the check count, the commit and the time, all from the landing's record. No new summary is written.</td></tr>
<tr><td>Images</td><td>Those the verifier attached to this landing. The caption is the check's own summary, so images from one check share it. Three show; the rest open from the last one as “+N”.</td></tr>
<tr><td>Where images come from</td><td>For a change people can see, the Policy Agent plans a visual check that must attach screenshots.</td></tr>
</table></div></body></html>'''
(here / 'board.html').write_text(html)
