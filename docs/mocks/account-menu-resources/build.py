"""Draw board.html from the web client's own stylesheets. Usage: build.py <@ant-design/icons-svg dir>"""
import re, sys, pathlib
here = pathlib.Path(__file__).parent
svgs = pathlib.Path(sys.argv[1]) / 'inline-svg/outlined'
cloud_app = re.search(r'<svg.*?</svg>', (here / '../../../src/web/src/components/CloudAppIcon.tsx').read_text(), re.S)[0]
def ic(n):
    s = cloud_app if n == 'app' else (svgs / f'{n}.svg').read_text()
    s = re.sub(r'<\?xml.*?\?>|<!DOCTYPE.*?>', '', s, flags=re.S)
    s = re.sub(r'\s(width|height|fill|class)="[^"]*"', '', s)
    return f'<span class="anticon">{s.replace("<svg", chr(60) + "svg width=1em height=1em fill=currentColor", 1)}</span>'
SEP = '<div class="orbit-menu-separator"></div>'
def row(icon, label, end='', sub=False, open_=False, danger=False, new=False):
    body = f'<span class="tp-account-appearance-label"><span>{label}</span><span class="tp-account-current-theme">{end}</span></span>' if end or sub else label
    attrs = (' aria-haspopup="menu"' if sub else '') + (' data-popup-open' if open_ else '') + (' data-danger' if danger else '') + (' data-new' if new else '')
    arrow = f'<span class="orbit-menu-submenu-icon">{ic("right")}</span>' if sub else ''
    return f'<div class="orbit-menu-item"{attrs}><span class="orbit-menu-icon">{ic(icon)}</span><span class="orbit-menu-label">{body}</span>{arrow}</div>'
AV = lambda n: f'<span class="av" style="width:{n}px;height:{n}px">A</span>'
def menu(extra):
    return ('<div class="orbit-menu tp-account-menu"><div class="orbit-menu-item tp-account-profile"><span class="orbit-menu-label"><span class="tp-account-profile-content">'
      + AV(36) + '<span class="tp-account-identity"><span class="tp-account-name">alex</span><span class="tp-account-detail">alex@example.com</span></span></span></span></div>' + SEP
      + row('plus', 'Create a team') + row('bg-colors', '外观', '跟随系统', True) + row('desktop', '机器', '全部在线', True) + extra
      + row('ordered-list', '模型路由', '均衡') + row('download', '下载客户端') + row('question-circle', '帮助中心') + row('setting', '设置') + row('team', '管理')
      + SEP + row('logout', '退出登录', danger=True) + '</div>')
PAGES = [('pie-chart', '存储空间'), ('cloud-server', '沙箱'), ('app', '应用')]
level = '<div class="orbit-menu tp-account-submenu" data-nested>' + ''.join(
    f'<div class="orbit-menu-item"><span class="orbit-menu-label"><span class="tp-account-machine-os">{ic(i)}{l}</span></span></div>' for i, l in PAGES) + '</div>'
foot = f'<div class="tp-user"><button class="tp-user-trigger open">{AV(32)}<span class="tp-user-name">alex</span></button><button class="tp-guide"><span>✦</span></button></div>'
def frame(title, note, extra, sub='', dark=False):
    return f'<section class="{"wide" if sub else ""}"><h2>{title}</h2><p>{note}</p><div class="stage" {"data-dark" if dark else ""}><div class="col">{menu(extra)}{foot}</div>{sub}</div></section>'
A = row('database', '资源', sub=True, open_=True, new=True)
B = ''.join(row(i, l, new=True) for i, l in PAGES)
def page(dark):
    css = ''.join(f'<link rel="stylesheet" href="../../../src/web/src/{p}">' for p in
      ['components/ui/root.css', 'components/ui/reset.css', 'index.css', 'components/ui/foundation.css', 'components/ui/Floating.css', 'components/accounts/accounts.css'])
    frames = (frame('方案 A · 深色', '同一结构，颜色全部用现有变量。', A, level) if dark else
      frame('① 现在', '去存储空间、沙箱、应用，要先进“设置”再找。', '')
      + frame('② 方案 A · 一行“资源”，展开子菜单（推荐）', '放在“机器”下面。菜单只多一行；子菜单就是设置里“资源”组的三页，点哪项直接打开哪页。', A, level)
      + frame('③ 方案 B · 三页平铺', '少一次展开，但菜单多三行（+132px），“资源”这个分组名也没了。蓝底只标新增行，实际没有。', B))
    return f'''<!doctype html><html lang="zh" {'data-theme="dark"' if dark else ''}><meta charset="utf-8"><title>账号菜单 · 资源</title>{css}<style>
html,body{{height:auto!important;overflow:visible!important}}body{{margin:0;background:{'#1c1c1e' if dark else 'var(--bg-hover)'}}}.anticon{{display:inline-flex;align-items:center;justify-content:center;line-height:0}}
.board{{display:inline-block;padding:32px;color:var(--text-1)}}h1{{font-size:22px;margin:0 0 20px}}
.frames{{display:flex;gap:36px;align-items:flex-end}}section{{width:300px}}section.wide{{width:470px}}
h2{{font-size:16px;margin:0 0 6px}}section p{{font-size:13px;line-height:1.6;color:var(--text-2);margin:0 0 16px}}
.stage{{position:relative}}.col{{width:296px}}.col .orbit-menu{{margin:0 8px 4px;max-height:none}}
.orbit-menu[data-nested]{{position:absolute;left:292px;top:var(--level-top);min-width:150px}}
.av{{display:inline-grid;place-items:center;flex:none;border-radius:50%;background:var(--brand);color:#fff;font-weight:600}}
[data-new]:not([data-popup-open]){{background:var(--brand-tint)}}
</style><div class="board"><h1>账号菜单 · 加入“资源”</h1><div class="frames">{frames}</div></div>
<script>for(const l of document.querySelectorAll('[data-nested]')){{const s=l.parentElement,r=s.querySelector('[data-popup-open]');l.style.top=r.getBoundingClientRect().top-s.getBoundingClientRect().top+'px'}}</script></html>'''
(here / 'board.html').write_text(page(False)); (here / 'board-dark.html').write_text(page(True))
