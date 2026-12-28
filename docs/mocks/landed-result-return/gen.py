# Writes board.html: python3 gen.py, then node render.mjs "$PWD/board.html" "$PWD/board.png".
# Base styles come from ../project-page-agent-first/board.html. The example is the Projects Brief landing
# ab35488558; brief-*.png are crops of ../projects-brief/board.png. Frame E is invented.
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
.big{position:absolute;left:34px;right:34px;top:34px;z-index:6;background:#fff;border-radius:12px;padding:14px;box-shadow:0 12px 40px #0004}
.big .nav{display:flex;justify-content:space-between;margin-top:9px;font-size:13px;color:#555}
.chk{font-size:13px;line-height:1.7;margin-bottom:10px}.chk span{color:#1e7b34;font-weight:700;margin-right:7px}
.row{display:flex;gap:12px;align-items:center;border-top:1px solid #ececf0;padding:11px 0;font-size:13px}
.row .shot{width:92px;height:58px;padding:5px;font-size:5px;flex:none}.row .shot b{font-size:6px;margin-bottom:2px}.row .shot .ln{padding:1px 0}
.row .none{width:92px;height:58px;border-radius:8px;background:#f3f3f6;color:#777;font-size:11px;display:flex;align-items:center;justify-content:center;flex:none}
.row strong{display:block;font-size:13.5px}.row small{color:#666;font-size:12.5px}
.phone .shots{display:flex;overflow:hidden;margin-right:-14px}.phone .shots>div{flex:0 0 205px}
.im{display:block;width:100%;height:120px;object-fit:cover;object-position:top left;border-radius:8px;border:1px solid #d8d8de;background:#202023}
.big .im{height:auto}.origin{font-size:12.5px;color:#666;margin-bottom:10px}
.gal{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:6px}.gal .im,.hold{height:170px}
.hold{border:1px dashed #c4c4ca;border-radius:8px;background:#f6f7fb;color:#777;font-size:12.5px;display:flex;align-items:center;justify-content:center}
.miss0{border:2px dashed #d93025;border-radius:10px;color:#b4372c;padding:15px;font-size:13px;margin-bottom:14px}
'''
def img(name, alt, h=None):
    return f'<img class="im" src="{name}" alt="{alt}"{f" style=height:{h}px" if h else ""}>'
PROJECT = 'Projects Brief: a decision-first default'
def head():
    return f'<div class="title">{PROJECT}</div><div class="hrow"><span class="sp"></span><span class="hbtn">Share</span><span class="more">⋯</span></div><div class="calm"><span class="ck">✓</span>Nothing needs you.</div>'
CHANGES = ('Search keeps the Brief\'s totals and closing line right', 'A kind filter says when only that kind has no match')
SHOTS = (('brief-desktop.png','The Brief on desktop'), ('brief-phone.png','The Brief on a phone'), ('brief-refresh-failed.png','When a refresh fails'))
shots = '<div class="shots">' + ''.join(f'<div>{img(f,c)}<div class="cap2">{c}</div></div>' for f,c in SHOTS) + '</div>'
def result(mid, items, sha, day, foot, origin=''):
    return f'<div class="res"><div class="k">Latest landing · {day}</div><div class="t">{len(items)} change{"s are" if len(items)>1 else " is"} on main</div><ul>{"".join(f"<li>{i}</li>" for i in items)}</ul>{mid}{origin}<div class="foot"><span>✓ {foot}</span><span>{sha}</span><a>Details</a></div></div>'
det = '<div class="details"><span>Tasks</span><span><b>Landings</b></span><span>How it runs</span><span>Instructions</span></div>'
crit = '<div class="sec"><span class="lbl">Done means</span><div class="crit"><span class="st met"></span><div class="c">Projects opens on the Brief, and All projects is one press away</div></div></div>'
origin = '<div class="origin">From an earlier check of this landing (4e5f329). The pictured web files have not changed since.</div>'
def frame(t, cap, inner, cls='page'):
    return f'<div class="col"><h3>{t}</h3><div class="cap">{cap}</div><div class="{cls}">{inner}</div></div>'
B = result(shots, CHANGES, 'ab35488', 'Dec 25', 'Visual check passed', origin)
E_ = result('<div class="chk"><div><span>✓</span>Unit tests</div><div><span>✓</span>Database migration on a copy</div></div>', ('Sync retries after a dropped connection',), '41d07be', 'Dec 24', '2 of 2 checks passed')
big = f'<div class="scrim"></div><div class="big">{img("brief-desktop.png","The Brief on desktop")}<div class="cap2" style="font-size:14px">The Brief on desktop</div><div class="nav"><span>‹ Previous</span><span>1 of 3</span><span>Next ›</span></div></div>'
hold = lambda t: f'<div class="hold">{t}</div>'
gal = f"""<div class="title">Landing details</div><div class="s2" style="margin-bottom:12px">Landed Dec 25 · ab35488</div>
<div class="chk"><div><span>✓</span><b>Web screenshots compared with the design board, search included</b></div>
<div style="color:#555">Passed. Four page states and six search cases match; seven small differences, none material.</div></div>
{origin}<span class="lbl" style="margin-top:12px">Images from this check</span>
<div class="gal"><div>{img("brief-desktop.png","Desktop states")}<div class="cap2">Desktop states</div></div><div>{img("brief-phone.png","Phone states")}<div class="cap2">Phone states</div></div>
<div>{hold("No stand-in picture")}<div class="cap2">Search on desktop</div></div><div>{hold("No stand-in picture")}<div class="cap2">Search on a phone</div></div></div>"""
html = f"""<!doctype html><html><head><meta charset="utf-8"><title>Coming back after a landing</title><style>{CSS}</style></head><body><div class="board">
<h1>Coming back after a landing <span class="tag new">revision 2</span></h1><div class="sub">You left while the agents were working. The landing finished without you. When you open the project again, the page shows what is now on main and what it looks like. The example is a real landing: the Projects Brief's search fixes, Dec 25.</div>
<div class="sub"><b>Pictures:</b> cropped from the Brief's design board (docs/mocks/projects-brief), standing in for the verifier's own screenshots. Its report found the real page matched that board. The change lines are shortened from the commits; the Done means line and frame E are examples.</div>
<div class="cols" style="margin-top:26px">
{frame('A · Today <span class="tag today">current web</span>', 'The landing card leaves the page as soon as it lands, and its images go with it.', head()+'<div class="miss0">Nothing here says what landed or shows its images.</div>'+crit)}
{frame('B · You come back <span class="tag new">proposed</span>', 'What changed, up to three pictures the verifier chose, and where they came from.', head()+B+crit+det)}
{frame('C · Press an image', 'It enlarges in place. Previous and Next move through the three.', head()+B+crit+big)}
{frame('D · Details', 'The check in its own words, and every image it kept, the folder opened.', gal)}
{frame('E · Nothing visual changed', 'No empty image boxes and no pictures of logs: the checks are named instead.', head().replace(PROJECT,'Sync reliability')+E_+det)}
{frame('F · On a phone', 'The same block; the images scroll sideways.', head()+B, 'phone')}
</div>
<h2>Rules</h2><table class="rules"><tr><th>What</th><th>Rule</th></tr>
<tr><td>Which landing</td><td>The newest one that reached main. It stays until a newer one lands, also after the project is done. A landing in progress is drawn above it.</td></tr>
<tr><td>Which images</td><td>Up to three, chosen by the verifier. The rest are in Details.</td></tr>
<tr><td>Folders</td><td>When the verifier uploads a folder, its image files are shown. Today only single image files are drawn.</td></tr>
<tr><td>Images from an earlier attempt</td><td>Used only if that check passed and the pictured files are the same in what landed. The block says so. Otherwise no images are shown.</td></tr>
<tr><td>Captions</td><td>The label the verifier gave the file; without one, the check's summary.</td></tr>
<tr><td>Where images come from</td><td>For a change people can see, the Policy Agent plans a visual check that must attach screenshots.</td></tr>
</table></div></body></html>"""
(here / 'board.html').write_text(html)
