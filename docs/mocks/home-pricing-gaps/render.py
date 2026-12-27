"""Draws 01-board.png from the homepage's own pricing markup and CSS. Run from the repository root: python3 docs/mocks/home-pricing-gaps/render.py"""
import base64, os, re, tempfile
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = 'src/web/src/'
t = open(SRC + 'pages/HomePage.tsx').read()
i = t.index('id="pricing"'); i = t.rindex('<section', 0, i)
s = t[i:t.index('</section>', i) + 10]
for k, v in {'zero': '$0', 'trial': '$1', 'pro': '$15', 'team': '$20', 'overage': '$0.04'}.items():
    s = s.replace('{price.%s}' % k, v)
s = s.replace("{currency === 'CNY' ? 'orbitd.work' : 'orbitd.io'}", 'orbitd.io').replace("{' '}", ' ').replace('className=', 'class=')
s = re.sub(r'<Link([^>]*?) to=', r'<a\1 href=', s).replace('</Link>', '</a>')
assert '{' not in s, re.findall(r'\{[^}]*\}', s)
css = re.sub(r'@import[^;]+;', '', open(SRC + 'index.css').read()) + open(SRC + 'pages/HomePage.css').read()

def swap(x, a, b, n=1):
    assert x.count(a) == n, (a, x.count(a)); return x.replace(a, b)
def row(label, value):
    return f'<div class="home-row"><span class="home-meta">{label}</span><span class="home-row-right home-row-right--strong">{value}</span></div>'
INFRA = re.search(r'<div class="home-row">\s*<span class="home-meta">Shared infra</span>.*?</div>', s, re.S).group(0)
TAG = '<span class="home-tag">orbitd.io</span>'
DESC = 'Shared projects, runners, approvals and pooled Orbit Cloud for a team.'
CAP = row('Sandbox cap', 'Up to 16 cores · kept 30d')

today = s
a = swap(s, TAG, '')
a = swap(a, INFRA, CAP)
a = swap(a, DESC, 'Shared projects, runners, secrets and approvals, with pooled Orbit Cloud.')
# B: a Sharing row on all three cards, before Past the limit
b = swap(s, TAG, '<span class="home-tag">No card needed</span>')
b = swap(b, INFRA, CAP)
parts = re.split(r'(<div class="home-row">\s*<span class="home-meta">Past the limit</span>)', b)
assert len(parts) == 7
vals = ['Session guests', 'Session guests', 'Team runners, pools &amp; secrets']
b = ''.join(p + (row('Sharing', vals[k // 2]) if k % 2 == 0 and k < 6 else '') for k, p in enumerate(parts))

def page(sec, theme='light', extra=''):
    return f'<!doctype html><html data-theme="{theme}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>*{{box-sizing:border-box}}a{{text-decoration:none}}{css} html,body,.home-page{{height:auto!important;overflow:visible!important}} body{{margin:0}} {extra}</style><body><div class="home-page"><main class="home-wrap" style="padding-top:12px;padding-bottom:12px">{sec}</main></div>'

RING = '.ring{outline:2px solid #e5484d;outline-offset:3px;border-radius:8px}'
mark = lambda sel: f"document.querySelectorAll({sel!r}).forEach(e=>e.classList.add('ring'))"
SHOTS = {}
def shot(br, key, sec, w=1440, h=900, theme='light', sel='.home-plans', js=None):
    p = br.new_page(viewport={'width': w, 'height': h}, device_scale_factor=2)
    f = tempfile.NamedTemporaryFile('w', suffix='.html', delete=False); f.write(page(sec, theme, RING)); f.close()
    p.goto('file://' + f.name)
    if js: p.evaluate(js)
    info = p.evaluate('''()=>({over:document.documentElement.scrollWidth-innerWidth,rows:[...document.querySelectorAll('.home-plan')].map(c=>[...c.querySelectorAll('.home-row')].map(r=>r.children[0].textContent.trim())),wrapped:[...document.querySelectorAll('.home-plan .home-row')].filter(r=>r.children[1].getBoundingClientRect().top>=r.children[0].getBoundingClientRect().bottom-2).map(r=>r.textContent.trim())})''')
    aligned = len({tuple(r) for r in info['rows']}) == 1
    print(key, w, 'overflow', info['over'], 'rows aligned', aligned, 'wrapped', info['wrapped'])
    bb = p.locator(sel).last.bounding_box(); pad = 14
    SHOTS[key] = 'data:image/png;base64,' + base64.b64encode(p.screenshot(full_page=True, clip={'x': bb['x'] - pad, 'y': bb['y'] - pad, 'width': bb['width'] + 2 * pad, 'height': bb['height'] + 2 * pad})).decode()
    p.close()

TEAM = "const T=[...document.querySelectorAll('.home-plan')];"
R_TODAY = TEAM + "T[0].querySelector('.home-tag').classList.add('ring');[...T[2].querySelectorAll('.home-row')][4].classList.add('ring');T[2].querySelector('.home-pill').classList.add('ring')"
with sync_playwright() as pw:
    br = pw.chromium.launch()
    shot(br, 'today', today, js='()=>{' + R_TODAY + '}')
    shot(br, 'a', a); shot(br, 'b', b)
    shot(br, 'dark', a, theme='dark')
    shot(br, 'phone', a, 390, 844, sel='.home-plan')
    img = lambda k, w='100%': f'<img src="{SHOTS[k]}" style="width:{w}">'
    html = open(os.path.join(HERE, '01-board.html')).read()
    html = re.sub(r'\{\{img:(\w+)\}\}', lambda m: SHOTS[m.group(1)], html)
    p = br.new_page(viewport={'width': 1600, 'height': 1000}, device_scale_factor=1.5)
    p.set_content(html); p.wait_for_timeout(300)
    for n, el in enumerate(p.locator('.sheet').all(), 1):
        el.screenshot(path=os.path.join(HERE, f'board-{n}.png'))
    br.close()
