"""Writes 01-board.html: python3 build.py <@ant-design/icons-svg dir>. The frames use the viewer's own stylesheet."""
import pathlib, sys
here = pathlib.Path(__file__).parent
icons = pathlib.Path(sys.argv[1]) / 'inline-svg/outlined'
def ic(n, style=''):
    return f'<i class="ic" style="{style}">' + (icons / f'{n}.svg').read_text().replace('<svg', '<svg width="1em" height="1em" fill="currentColor"', 1) + '</i>'
REPORT = ["Checked the Mac and iOS clients. Core tests, app tests and lint all pass.",
 "The totals (1125 core, 4802 app, 0 failures) are from the evidence text; the log prints none.",
 "Commits: the policy names 73aeca3e3c for Mac and iOS, but the cited logs are for 1b115a8ed3. Git confirms the two differ in the clients only in CollapsedSidebarRail.swift and OrbitTokens.swift, both identical to main 03e8e8376c.",
 "A task comment also records the same result. The six screenshots show the sidebar rail collapsed and expanded, in light and dark.",
 "Nothing in the cited logs contradicts the change. The remaining difference between the two commits does not reach either client."]
FLAT = ' '.join(REPORT)
acts = ''.join(f'<span class="orbit-image-preview-action">{x}</span>' for x in
  [ic('swap','transform:rotate(90deg)'), ic('swap'), ic('rotate-left'), ic('rotate-right'), ic('zoom-out'), ic('zoom-in'), ic('one-to-one')])
def viewer(kind, w, h, img, pct, pic_h):
    if kind == 'today':
        cap = f'<div class="orbit-image-preview-caption today"><div style="margin-top:-29px">{FLAT}</div><b class="thumb"></b></div>'
    else:
        up = kind == 'open'
        cap = (f'<div class="orbit-image-preview-caption new"><div class="name">sidebar-rail-dark.png</div>'
               f'<div class="line"><span>{FLAT}</span><button>{"Show less" if up else "Show more"}{ic("down" if up else "up")}</button></div></div>')
    panel = '' if kind != 'open' else '<div class="panel">' + ''.join(f'<p>{p}</p>' for p in REPORT) + '</div>'
    return f'''<div class="win {'phone' if w < 500 else ''}" style="width:{w}px;height:{h}px"><div class="orbit-image-preview orbit-image-preview-captioned">
<div class="orbit-image-preview-mask"></div><div class="orbit-image-preview-body"><img class="orbit-image-preview-img" src="img/{img}" style="height:{pic_h}px"></div>
<span class="orbit-image-preview-close">{ic('close')}</span><span class="orbit-image-preview-switch orbit-image-preview-switch-prev" aria-disabled="true">{ic('left')}</span><span class="orbit-image-preview-switch orbit-image-preview-switch-next">{ic('right')}</span>
<div class="orbit-image-preview-footer">{panel}<div class="orbit-image-preview-progress">1 / 6</div>{cap}<div class="orbit-image-preview-actions"><span class="orbit-image-preview-scale">{pct}</span>{acts}</div></div></div></div>'''
def sec(tag, title, note, body): return f'<section><h2><b>{tag}</b>{title}</h2><p class="note">{note}</p>{body}</section>'
html = f'''<!doctype html><html lang="zh"><meta charset="utf-8"><link rel="stylesheet" href="../../../src/web/src/components/ui/ImagePreview.css"><style>
*{{box-sizing:border-box}}:root{{--orbit-font-family:Inter,'Noto Sans','Liberation Sans','WenQuanYi Zen Hei',sans-serif;--orbit-font-size:14px}}
body{{margin:0;background:#eceef1;font-family:var(--orbit-font-family);color:#1f2329}}.board{{width:1760px;padding:44px 48px}}
h1{{font-size:28px;margin:0 0 6px}}h2{{font-size:19px;margin:0 0 6px}}h2 b{{background:#1f2329;color:#fff;border-radius:6px;padding:2px 9px;margin-right:10px;font-size:15px}}
.note{{margin:0 0 14px;font-size:15px;line-height:1.6;color:#4e5359}}.grid{{display:grid;grid-template-columns:1080px 1fr;gap:40px 44px;margin-top:30px}}
.win{{position:relative;overflow:hidden;border-radius:12px;background:#fff}}.win .orbit-image-preview{{position:absolute}}.ic{{display:inline-flex}}
.win .orbit-image-preview-img{{max-height:none;border-radius:4px}}
.today{{position:relative;overflow:hidden!important;height:72px;padding-right:20px}}.thumb{{position:absolute;right:0;top:18px;width:8px;height:26px;border-radius:9px;background:#e4e4e7}}
.win .new{{width:440px;max-width:440px;max-height:none;overflow:visible}}.new .name{{color:#fff;font-weight:600}}
.new .line{{display:flex;gap:10px}}.new .line span{{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}}
.new button{{display:inline-flex;align-items:center;gap:4px;border:0;background:none;padding:0;color:#fff;font:600 12.5px/18px var(--orbit-font-family);white-space:nowrap}}.new button .ic{{font-size:10px}}
.panel{{position:absolute;left:50%;transform:translateX(-50%);bottom:calc(100% + 10px);width:640px;max-height:248px;overflow:hidden;padding:16px 20px;border-radius:14px;text-align:left;background:#18181b;border:1px solid rgba(255,255,255,.12);box-shadow:0 8px 32px rgba(0,0,0,.45);color:rgba(255,255,255,.86);font-size:13.5px;line-height:20px;overflow-wrap:anywhere}}
.panel p{{margin:0 0 8px}}.panel p:last-child{{margin:0}}
.phone .orbit-image-preview-scale{{display:none}}.phone .orbit-image-preview-action{{padding:10px}}.phone .orbit-image-preview-close{{top:10px;right:12px;padding:10px}}
.phone .orbit-image-preview-footer{{padding:8px 12px;gap:6px 10px;margin:0 12px 12px;width:369px}}.phone .new{{width:100%;max-width:100%;order:1}}.phone .orbit-image-preview-progress{{order:2}}.phone .orbit-image-preview-actions{{order:3;padding:0;border:0}}
.win .orbit-image-preview-footer{{z-index:3}}.phone .panel{{width:100%;max-height:248px}}
.phone .panel::after{{content:"";position:absolute;inset:auto 0 0;height:44px;background:linear-gradient(transparent,#18181b)}}
</style><div class="board"><h1>图片查看器：落地证据的说明文字</h1><p class="note">网页端。报告内容和图片都是示例。底栏外观、按钮和图片区域沿用现有样式。</p>
<div class="grid">
{sec('现状','报告塞在四行高的框里','文字上下被切掉半行；滚轮和手指都滚不动，只能拖滚动条；看不到图片名。',viewer('today',1080,620,'1-home.jpg','100%',500))}
{sec('手机 · 收起','说明在上，按钮在下','图片名和报告首行各占一行。',viewer('closed',393,620,'1-home.jpg','',440))}
{sec('新 · 收起','图片名一行，报告首行一行','底栏只比按钮略高。报告超出一行时才有 Show more；Drive 和任务证据的短说明不变。',viewer('closed',1080,620,'1-home.jpg','100%',528))}
{sec('手机 · 展开','面板与底栏同宽','手指可直接滚动，底部渐隐表示还有内容。面板盖住翻页箭头，收起后再翻页。',viewer('open',393,620,'1-home.jpg','',440))}
{sec('新 · 展开','完整报告在底栏上方展开','面板浮在图片上，图片不移动。最高占窗口 40%，更长时滚轮可滚；翻到下一张时回到顶部。',viewer('open',1080,620,'1-home.jpg','100%',528))}
</div></div></html>'''
(here / '01-board.html').write_text(html)
