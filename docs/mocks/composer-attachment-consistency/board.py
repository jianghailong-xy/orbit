"""Writes board.html beside this file: how the composer draws attachments of different kinds together."""
import pathlib
def x(): return '<b class="x"><svg viewBox="0 0 10 10"><path d="M2.4 2.4l5.2 5.2M7.6 2.4l-5.2 5.2"/></svg></b>'
SP='<i class="sp"></i>'
def pic(kind,busy=False,rm=True):
    mid = f'<i class="dim">{SP}</i>' if busy else ('<i class="play"><svg viewBox="0 0 10 10"><path d="M2.5 1.2v7.6L9 5z"/></svg></i>' if kind=='vid' else '')
    return f'<span class="tile {kind}">{mid}{x() if rm else ""}</span>'
def doc(ext,col): return f'<span class="doc" style="--c:{col}"><em>{ext}</em></span>'
ZIP=('ZIP','#a9824c'); PDF=('PDF','#e5483d'); LOG=('LOG','#8e8e93')
def card(lead,name,line,busy=False):
    l=f'{SP}<span>{line}</span>' if busy else f'<span>{line}</span>'
    return f'<span class="card">{lead}<span class="tx"><strong>{name}</strong><small>{l}</small></span>{x()}</span>'
def pill(name,size): return f'<span class="pill"><svg class="clip" viewBox="0 0 16 16"><path d="M13 7.2l-5.4 5.4a3.2 3.2 0 0 1-4.5-4.5l5.7-5.7a2.1 2.1 0 0 1 3 3L6.200 11a1 1 0 0 1-1.500-1.500L9.800 4.500"/></svg>{name}<u>{size}</u><b class="px"><svg viewBox="0 0 10 10"><path d="M3 3l4 4M7 3l-4 4"/></svg></b></span>'
def box(items,text='What is wrong in this recording?',theme='dark'):
    t=f'<p>{text}</p>' if text else '<p class="ph">Reply…</p>'
    return f'<div class="stage {theme}"><div class="box"><div class="atts">{"".join(items)}</div>{t}<div class="bar"><span class="plus">+</span><span class="auto">Auto</span><span class="sp1"></span><span><strong>Opus 5</strong> <span class="auto">Default</span></span><span class="send">↑</span></div></div></div>'
def vcard(name,line,busy=False): return card(pic('vid',busy,False),name,line,busy)
zipA=card(doc(*ZIP),'build-logs.zip','41.9 MB · Drive')
A=[pic('vid'),zipA]
B=[vcard('wechat-video.mp4','33.6 MB · Drive'),zipA]
def fig(cap,body): return f'<figure><figcaption>{cap}</figcaption>{body}</figure>'
html=f'''<!doctype html><meta charset="utf-8"><title>Composer attachments: one style</title><style>
*{{box-sizing:border-box}}body{{margin:0;background:#f3f3f6;color:#1c1c1f;font:15px/1.5 Inter,-apple-system,"Helvetica Neue",Arial,sans-serif;width:1480px;padding:44px 48px}}
h1{{font-size:30px;margin:0 0 6px;letter-spacing:-.02em}}.lede{{color:#5b5b63;margin:0 0 30px;max-width:1080px}}
.cols{{display:grid;grid-template-columns:repeat(3,1fr);gap:26px}}h2{{font-size:19px;margin:0 0 2px}}.tag{{font-size:12px;font-weight:600;padding:2px 8px;border-radius:6px;margin-left:8px;vertical-align:2px;background:#e3e3e9;color:#55555c}}.tag.g{{background:#d8f0dd;color:#1b7a34}}
.why{{color:#5b5b63;margin:0 0 14px;min-height:46px}}figure{{margin:0 0 16px}}figcaption{{font-size:13px;color:#6b6b73;margin-bottom:6px}}
.stage{{padding:16px;border-radius:12px}}.dark{{background:#202022;color:#f2f2f4;--box:#2c2c2e;--line:rgba(255,255,255,.09);--fill:#38383a;--card:#38383a;--mut:#a0a0a6;--send:#5b87ff}}.light{{background:#fff;color:#111;--box:#fff;--line:rgba(0,0,0,.11);--fill:#f0f0f1;--card:#fff;--mut:#77777e;--send:#3b6cff;box-shadow:0 0 0 1px #e2e2e7}}
.box{{background:var(--box);border:1px solid var(--line);border-radius:24px;padding:12px 14px 8px 22px}}.atts{{display:flex;flex-wrap:wrap;gap:8px;align-items:flex-start}}
.box p{{margin:10px 0 6px;font-size:15px}}.ph{{color:var(--mut)}}.bar{{display:flex;align-items:center;gap:14px;font-size:13px}}.plus{{font-size:22px;font-weight:300;line-height:1}}.auto{{color:var(--mut)}}.sp1{{flex:1}}.send{{width:32px;height:32px;border-radius:50%;background:var(--send);color:#fff;display:grid;place-items:center;font-size:18px}}
.tile{{position:relative;width:48px;height:48px;border-radius:8px;flex:none;overflow:hidden;display:block;box-shadow:inset 0 0 0 1px var(--line)}}
.vid{{background:radial-gradient(circle at 70% 30%,#f5cf6b 0 8px,transparent 8.500px),linear-gradient(#5795d0 66%,#69ae7b 66%)}}.img{{background:linear-gradient(135deg,#c7d3ee,#8fa5dc)}}
.play,.dim{{position:absolute;inset:0;display:grid;place-items:center}}.play svg{{width:21px;height:21px;padding:5.500px;border-radius:50%;background:rgba(0,0,0,.5);fill:#fff}}.dim{{background:rgba(0,0,0,.42)}}
.x{{position:absolute;right:3px;top:3px;width:14px;height:14px;border-radius:50%;background:rgba(0,0,0,.6);display:grid;place-items:center}}.x svg{{width:10px;stroke:#fff;stroke-width:1.200;fill:none;stroke-linecap:round}}
.card{{position:relative;display:flex;align-items:center;gap:9px;height:48px;max-width:200px;padding:0 24px 0 8px;border-radius:8px;background:var(--card);box-shadow:inset 0 0 0 1px var(--line)}}.card>.tile{{margin-left:-8px;border-radius:8px 0 0 8px}}
.tx{{min-width:0;display:block;line-height:1.300}}.tx strong{{display:block;font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}}.tx small{{display:flex;align-items:center;gap:5px;font-size:12px;color:var(--mut);white-space:nowrap}}
.doc{{position:relative;width:26px;height:32px;border-radius:4px;background:var(--c);flex:none;clip-path:polygon(0 0,70% 0,100% 24%,100% 100%,0 100%)}}.doc em{{position:absolute;left:0;right:0;bottom:4px;text-align:center;font:700 8.500px/1 Inter,Arial;color:#fff}}
.sp{{width:11px;height:11px;border-radius:50%;border:1.600px solid currentColor;border-top-color:transparent;opacity:.9;flex:none;display:block}}.dim .sp{{width:17px;height:17px;border-width:2px;color:#fff}}
.pill{{display:flex;align-items:center;gap:6px;width:220px;height:24px;border-radius:8px;background:var(--fill);padding:0 8px;font-size:13px}}.pill u{{text-decoration:none;color:var(--mut)}}.clip{{width:13px;stroke:var(--mut);fill:none;stroke-width:1.300}}.px{{width:13px;height:13px;border-radius:50%;background:var(--mut);display:grid;place-items:center}}.px svg{{width:10px;stroke:var(--fill);stroke-width:1.200}}
ul{{margin:4px 0 0;padding-left:18px;color:#3d3d44;font-size:14px}}
</style>
<h1>Composer attachments: one style for every kind</h1>
<p class="lede">Today a video is a 48 pt tile and a zip is a 24 pt grey pill, so they differ in height, border and ✕. Both options give every attachment one height, corner, border and ✕, reuse the file icon from sent messages, and say when a file goes to Drive.</p>
<div class="cols">
<section><h2>Today</h2><p class="why">Two heights, two kinds of ✕, and empty grey after the zip's ✕.</p>
{fig('Uploaded, dark',box([pic('vid'),pill('build-logs.zip','41.9 MB')]))}{fig('Uploaded, light',box([pic('vid'),pill('build-logs.zip','41.9 MB')],theme='light'))}</section>
<section><h2>A · Tile + file card<span class="tag g">recommended</span></h2><p class="why">Pictures and videos stay as tiles. Other files become a card of the same height.</p>
{fig('Uploaded, dark',box(A))}{fig('Uploaded, light',box(A,theme='light'))}
{fig('Uploading',box([pic('vid',True),card(doc(*ZIP),'build-logs.zip','Uploading to Drive…',True)],''))}
{fig('Mixed kinds, long name, wrapping',box([pic('img'),pic('vid'),card(doc(*PDF),'Q4 invoice.pdf','212 KB'),card(doc(*LOG),'runner-crash-report-final.log','1.4 MB'),zipA],''))}
<ul><li>Compact: several pictures still fit on one row</li><li>A video tile has no room for “Drive”; it shows in the tooltip</li></ul></section>
<section><h2>B · A card for everything but pictures<span class="tag">most uniform</span></h2><p class="why">A video gets a card too, with its first frame where the file icon goes.</p>
{fig('Uploaded, dark',box(B))}{fig('Uploaded, light',box(B,theme='light'))}
{fig('Uploading',box([vcard('wechat-video.mp4','Uploading to Drive…',True),card(doc(*ZIP),'build-logs.zip','Uploading to Drive…',True)],''))}
{fig('Mixed kinds, long name, wrapping',box([pic('img'),vcard('wechat-video.mp4','33.6 MB · Drive'),card(doc(*PDF),'Q4 invoice.pdf','212 KB'),card(doc(*LOG),'runner-crash-report-final.log','1.4 MB'),zipA],''))}
<ul><li>Video name, size and “Drive” are always visible</li><li>Wider, so rows wrap sooner, mostly on a phone</li></ul></section>
</div>'''
pathlib.Path(__file__).with_name('board.html').write_text(html)
