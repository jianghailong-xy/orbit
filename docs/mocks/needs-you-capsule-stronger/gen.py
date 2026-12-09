#!/usr/bin/env python3
"""Builds 01-board.html: the conversation's top capsule when something waits on the owner, today and three ways to
make it stronger. The capsule is drawn with the app's real classes and src/web/src/index.css; the proposals add only
the rules in PROPOSAL_CSS. Run from the repo root: python3 docs/mocks/needs-you-capsule-stronger/gen.py"""
import pathlib, re

ROOT = pathlib.Path(__file__).resolve().parents[3]
HERE = pathlib.Path(__file__).resolve().parent
css = (ROOT / 'src/web/src/index.css').read_text()
dark = re.search(r":root\[data-theme='dark'\] \{(.*?)\n\}", css, re.S).group(1)

HAND = ('<svg class="session-mark-svg" width="{s}" height="{s}" viewBox="0 0 16 16" fill="none" stroke="currentColor" '
        'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 8.5V3.8a1 1 0 0 1 2 0V8M7.5 '
        '7V2.8a1 1 0 0 1 2 0V8M9.5 7.2V3.8a1 1 0 0 1 2 0v5.4c0 2.6-1.6 4.3-4 4.3-1.7 0-2.6-.8-3.6-2.3L2.6 8.6a1 1 0 0 1 '
        '1.6-1.1l1.3 1.5"/></svg>')
TOP = ('<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" '
       'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 11.5l6-6 6 6M6 18.5l6-6 6 6"/></svg>')

SCHED = 'Create scheduled task · Production Postgres daily check'


def today(title=SCHED, age='45m', pos=None, caret='↑', top=False):
    p = f'<span class="decision-strip-sep">·</span><span class="decision-strip-quiet">{pos}</span>' if pos else ''
    c = f'<span class="decision-strip-caret">{caret}</span>' if caret else ''
    t = f'<button class="chat-jump-start chat-older-start">{TOP}</button>' if top else ''
    return (f'<span class="chat-older-pill chat-older-split"><span class="decision-strip"><button class="decision-strip-line">'
            f'<span class="decision-strip-dot"></span><span class="decision-strip-title">{title}</span>'
            f'<span class="decision-strip-quiet">{age}</span>{p}{c}</button></span>{t}</span>')


MINE = ('<span class="chat-older-pill chat-older-split"><button class="chat-older-mine">Check the production database every morning</button>'
        f'<button class="chat-jump-start chat-older-start">{TOP}</button></span>')


def option_a(title=SCHED, age='45m', pos=None, caret='↑', top=False, hover=False, narrow=False):
    p = f'<span class="ny-pos">{pos}</span>' if pos else ''
    go = '' if caret is None else (f'<span class="ny-go">{"" if narrow else "Go to card "}{caret}</span>')
    t = f'<button class="chat-jump-start chat-older-start ny-top">{TOP}</button>' if top else ''
    return (f'<span class="chat-older-pill chat-older-split ny-a{" is-hover" if hover else ""}"><span class="decision-strip">'
            f'<button class="decision-strip-line"><span class="ny-word">{HAND.format(s=14)}Needs you</span>'
            f'<span class="decision-strip-title">{title}</span><span class="decision-strip-quiet">{age}</span>{p}{go}'
            f'</button></span>{t}</span>')


def option_b(title=SCHED, age='45m', pos=None, caret='↑'):
    p = f'<span class="decision-strip-sep">·</span><span class="decision-strip-quiet">{pos}</span>' if pos else ''
    return (f'<span class="chat-older-pill chat-older-split ny-b"><span class="decision-strip"><button class="decision-strip-line">'
            f'<span class="session-mark tone-amber">{HAND.format(s=12)}Needs you</span>'
            f'<span class="decision-strip-title">{title}</span><span class="decision-strip-quiet">{age}</span>{p}'
            f'<span class="decision-strip-caret">{caret}</span></button></span></span>')


def option_c(title=SCHED, age='45m', pos='1 of 3'):
    return (f'<div class="ny-c">{HAND.format(s=16)}<b>Needs you</b><span class="ny-c-title">{title}</span>'
            f'<span class="decision-strip-quiet">{age} · {pos}</span><span class="ny-c-go">Go to card ↑</span></div>')


def frame(capsule, dark=False, width=760, bar=None, note=None, header_title='Postgres check'):
    lines = ''.join(f'<div class="fx-line" style="width:{w}%"></div>' for w in (88, 64, 76))
    under = f'<div class="fx-bar">{bar}</div>' if bar else ''
    n = f'<div class="fx-note">{note}</div>' if note else ''
    return (f'<div class="fx{" dk" if dark else ""}" style="width:{width}px"><div class="fx-head">'
            f'<span class="fx-title">{header_title}</span><span class="fx-cap">{capsule}</span><span class="fx-icons">⋯</span></div>'
            f'{under}<div class="fx-body">{lines}</div></div>{n}')


def zoom(capsule, dark=False):
    return f'<div class="zoom{" dk" if dark else ""}"><div class="zoom-in">{capsule}</div></div>'


PROPOSAL_CSS = """
/* ---- A: the capsule takes the amber the list's "Needs you" mark already has ---- */
.chat-older-pill.ny-a { border-color: var(--warning-border); background: var(--warning-bg); box-shadow: 0 3px 12px rgba(194,113,12,.22); max-width: min(92%, 640px); }
.fx:not(.dk) .chat-older-pill.ny-a { background: #fff4e6; }
.ny-a .decision-strip-line { gap: 8px; padding: 6px 6px 6px 12px; font-size: 13.5px; }
.ny-a .decision-strip-line:hover, .ny-a.is-hover .decision-strip-line { background: var(--warning-border); }
.ny-word { display: inline-flex; align-items: center; gap: 4px; flex: none; color: var(--warning); font-weight: 600; }
.ny-a .decision-strip-title { color: var(--text-1); font-weight: 500; }
.ny-a .decision-strip-quiet { color: var(--text-2); font-weight: 400; }
.ny-pos { flex: none; padding: 0 6px; border-radius: 999px; background: rgba(0,0,0,.06); color: var(--text-2); font-size: 12px; font-weight: 500; font-variant-numeric: tabular-nums; }
.dk .ny-pos { background: rgba(255,255,255,.08); }
.ny-go { flex: none; margin-left: 2px; padding: 2px 10px; border-radius: 999px; background: var(--warning-solid); color: #fff; font-size: 12.5px; font-weight: 600; }
.ny-a .ny-top { color: var(--warning); border-left: 1px solid var(--warning-border) !important; }
/* ---- B: the same capsule, led by the list's own "Needs you" chip ---- */
.ny-b .session-mark { font-size: 12px; padding: 1px 7px 1px 5px; }
/* ---- C: a bar of its own under the header ---- */
.ny-c { display: flex; align-items: center; gap: 8px; padding: 8px 14px; background: var(--warning-bg); border-bottom: 1px solid var(--warning-border); color: var(--warning); font-size: 13.5px; }
.ny-c b { font-weight: 600; flex: none; }
.ny-c-title { color: var(--text-1); font-weight: 500; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ny-c-go { margin-left: auto; flex: none; padding: 3px 12px; border-radius: 6px; background: var(--warning-solid); color: #fff; font-size: 12.5px; font-weight: 600; }
"""

BOARD_CSS = """
body { margin: 0; background: #eef0f3; }
.board { width: 1760px; padding: 40px 48px 56px; background: #f4f5f7; font-family: Inter, -apple-system, 'Noto Sans SC', sans-serif; color: #1f2329; }
h1 { font-size: 30px; margin: 0 0 6px; }
.lede { font-size: 15.5px; color: #4a4f57; margin: 0 0 6px; line-height: 1.6; }
.lede b { color: #1f2329; }
h2 { font-size: 20px; margin: 34px 0 12px; display: flex; align-items: baseline; gap: 10px; }
h2 small { font-size: 14px; color: #6b7079; font-weight: 400; }
.row { display: flex; gap: 28px; flex-wrap: wrap; align-items: flex-start; }
.cell { display: flex; flex-direction: column; gap: 8px; }
.cap { font-size: 15px; font-weight: 600; }
.cap .rec { color: #c2710c; margin-left: 6px; }
.sub { font-size: 13.5px; color: #555b64; line-height: 1.55; max-width: 820px; }
.fx { --fx-w: 760px; border-radius: 10px; overflow: hidden; border: 1px solid #dfe2e7; background: var(--bg-base); color: var(--text-1); box-shadow: 0 1px 3px rgba(0,0,0,.05); }
.fx-head { position: relative; display: flex; align-items: center; height: 56px; padding: 0 16px; border-bottom: 1px solid var(--border-subtle); background: var(--bg-base); }
.fx-title { font-size: 16px; font-weight: 600; white-space: nowrap; max-width: 17%; overflow: hidden; text-overflow: ellipsis; }
.fx-cap { position: absolute; left: 50%; transform: translateX(-50%); display: flex; justify-content: center; width: 66%; }
.fx-icons { margin-left: auto; color: var(--text-3); }
.fx-body { padding: 14px 22px 16px; display: flex; flex-direction: column; gap: 11px; }
.fx-line { height: 9px; border-radius: 5px; background: var(--bg-sunken); }
.fx-note { font-size: 12.5px; color: #6b7079; margin-top: 2px; }
.zoom { width: 760px; box-sizing: border-box; overflow: hidden; display: flex; justify-content: center; padding: 20px 0; border-radius: 10px; background: var(--bg-base); border: 1px dashed #d5d9df; }
.zoom-in { zoom: 1.3; }
.notes { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; margin-top: 8px; }
.panel { background: #fff; border: 1px solid #e2e5ea; border-radius: 10px; padding: 18px 22px; font-size: 14px; line-height: 1.65; }
.panel h3 { margin: 0 0 8px; font-size: 16px; }
.panel ul, .panel ol { margin: 0; padding-left: 20px; }
.panel code { font-family: 'JetBrains Mono', monospace; font-size: 12.5px; background: #f2f3f5; padding: 1px 5px; border-radius: 4px; }
table.rules { border-collapse: collapse; width: 100%; font-size: 13.5px; }
table.rules td, table.rules th { border-top: 1px solid #eceef1; padding: 6px 8px; text-align: left; vertical-align: top; }
table.rules th { color: #6b7079; font-weight: 500; }
.decide { background: #fff8ec; border-color: #f2d3a2; }
.tag { display: inline-block; font-size: 12px; font-weight: 600; padding: 1px 7px; border-radius: 4px; background: #e8f0ff; color: #3a63c9; margin-right: 6px; }
.why { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; margin-top: 14px; }
.why .panel { font-size: 13.5px; }
"""

KINDS = [
    (SCHED, '45m'),
    ('Question from coordinator · Keep the old column?', '2h'),
    ('Escalated to you · Landing failed on main', '12m'),
    ('Paste the staging key', '3m'),
]

body = f"""
<h1>Needs you · 会话顶上那枚胶囊要更醒目</h1>
<p class="lede">owner 12-03：<b>“所有的 needs you 的提示，这里的 UI 需要更强一些。”</b>指的是会话页导航中间那一枚：这个会话里有卡在等你（建定时任务、协调者的问题、升级给你的例外、请求、合并……）时，它说是哪一件、等了多久、往哪边去。</p>
<p class="lede">不变的（11-15 已定）：<b>会话里只说这个会话自己的事</b>，并在顶上这<b>一枚</b>里；按下去去最久那张卡、再按去下一张；<b>不闪、不呼吸</b>。要改的只有它的样子。</p>

<h2>① 今天 <small>同一时刻：一张 “Create scheduled task?” 卡在上面等了 45 分钟</small></h2>
<div class="row">
  <div class="cell">{frame(today())}{zoom(today())}<div class="sub">和你截图里一样：白底、灰边、一个<b>蓝点</b>。（下面虚线框里是放大 1.3 倍的同一枚）</div></div>
  <div class="cell">{frame(MINE)}{zoom(MINE)}<div class="sub">对比：你往上读历史时的“回到你的问题”胶囊——<b>长得一模一样</b>。</div></div>
</div>
<div class="why">
  <div class="panel"><h3>1 · 它和“导航”长得一样</h3>白胶囊本来是“回到你的问题 / 回到开头”的导航。等你的事用同一个样子，读起来像一个可有可无的跳转。</div>
  <div class="panel"><h3>2 · 颜色说错了话</h3><code>sessionDisplay.ts</code> 的规矩：<b>琥珀色 = 要你动手</b>，红 = 没人重试的失败，其他都是灰。左边列表那一行已经是琥珀的 “✋ Needs you”，到了会话里却变成品牌蓝的小点，同一件事两种分量。</div>
  <div class="panel"><h3>3 · 没说“是你的事”，也没说按了会怎样</h3>只有事情的名字和一个 ↑。没有 “Needs you” 这个词，没有“去卡片”，有几件在等也要按过一次才看得到 “1 of 3”。</div>
</div>

<h2>② 三种改法 <small>同一份数据，亮色</small></h2>
<div class="row">
  <div class="cell"><div class="cap">A · 胶囊整枚变琥珀，带 “Needs you” 和 “Go to card” <span class="rec">推荐</span></div>{frame(option_a())}{zoom(option_a())}<div class="sub">颜色、手的图形、词都取自列表行上已有的 “Needs you” 标记；末尾一个实心的 “Go to card ↑”，说清按下去去哪。位置、大小几乎不变（高 28 → 32）。</div></div>
  <div class="cell"><div class="cap">B · 胶囊不变色，只在最前面加列表那枚 “Needs you” 小标</div>{frame(option_b())}{zoom(option_b())}<div class="sub">改动最小、最安静：只把列表的小标搬过来。和 ① 的差别在近处才看得出，“更强”有限。</div></div>
  <div class="cell"><div class="cap">C · 回到一条独立的琥珀横条，在标题栏下面</div>{frame(today().replace('chat-older-pill chat-older-split','chat-older-pill chat-older-split" style="visibility:hidden'), bar=option_c())}<div class="sub">最醒目，但多占一整行、把对话往下推；而且 11-15 刚把它从横条并进胶囊——等于翻回去。</div></div>
</div>

<h2>③ A 的各种情况</h2>
<div class="row">
  <div class="cell"><div class="cap">几件在等：第几件跟在后面，按一次去下一张</div>{frame(option_a(pos='1 of 3'))}{zoom(option_a(pos='1 of 3'))}</div>
  <div class="cell"><div class="cap">每一种等你的事，同一个样子（词照旧）</div>
    {''.join(frame(option_a(title=t, age=a), width=760) for t, a in KINDS[1:])}</div>
</div>
<div class="row" style="margin-top:24px">
  <div class="cell"><div class="cap">卡就在眼前：没有方向可指，按钮只说 “Go to card”</div>{frame(option_a(caret=''))}</div>
  <div class="cell"><div class="cap">你在往上读：“回到开头” 仍在它右边</div>{frame(option_a(top=True))}</div>
</div>
<div class="row" style="margin-top:24px">
  <div class="cell"><div class="cap">悬停</div>{frame(option_a(hover=True))}</div>
  <div class="cell"><div class="cap">窄（520）：标题先省略，按钮只留箭头</div>{frame(option_a(narrow=True), width=520)}</div>
</div>
<div class="row" style="margin-top:24px">
  <div class="cell"><div class="cap">暗色</div>{frame(option_a(), dark=True)}{zoom(option_a(), dark=True)}</div>
  <div class="cell"><div class="cap">暗色 · 几件在等 + 回到开头</div>{frame(option_a(pos='2 of 3', title=KINDS[1][0], age='2h', top=True), dark=True)}</div>
</div>

<h2>④ 规格、动到的文件、待你定</h2>
<div class="notes">
  <div class="panel"><h3>规格（A）</h3>
    <table class="rules">
      <tr><th>部分</th><th>今天</th><th>A</th></tr>
      <tr><td>底 / 边</td><td><code>--bg-raised</code> / <code>--border</code></td><td><code>--warning-bg</code> / <code>--warning-border</code>，阴影略深（琥珀 22%）</td></tr>
      <tr><td>打头</td><td>7px 蓝点 <code>--accent</code></td><td>✋ + “Needs you”，<code>--warning</code>，600</td></tr>
      <tr><td>标题</td><td>13px / 500，省略</td><td>13.5px / 500，省略（规则不变）</td></tr>
      <tr><td>等了多久</td><td>灰</td><td><code>--text-2</code>（比今天深一级）</td></tr>
      <tr><td>第几件</td><td>“· 1 of 3”，只在 ≥2 件时</td><td>同样只在 ≥2 件时，改成一枚小数字胶囊</td></tr>
      <tr><td>去哪</td><td>“↑ / ↓”，卡在眼前时不画</td><td>实心 “Go to card ↑/↓”（<code>--warning-solid</code> 底、白字）；卡在眼前时只写 “Go to card”；窄于 600 只留箭头</td></tr>
      <tr><td>行为</td><td colspan="2">完全不变：按 = 去这张卡并圈一下；再按 = 下一张；不闪不呼吸；没有事时这枚就是原来的导航胶囊</td></tr>
    </table>
  </div>
  <div class="panel"><h3>动到的文件（只有 web）</h3>
    <ul>
      <li><code>src/web/src/components/DecisionRail.tsx</code>：<code>DecisionStrip</code> 的 line 加 “Needs you” 词和 “Go to card” 段（词放进常量，英文）</li>
      <li><code>src/web/src/index.css</code>：<code>.chat-older-split .decision-strip-*</code> 那一组改琥珀，<code>.decision-strip-dot</code> 不再用于胶囊</li>
      <li>测试：<code>DecisionRail.*.test.tsx</code>、<code>WorkspaceView.decisionStrip.test.tsx</code> 里断言标记的几处</li>
    </ul>
    <p style="margin:10px 0 0">iOS / Android 导航栏里那枚胶囊是各自的实现，选定后各出一张图再改（不在这一张里）。</p>
  </div>
  <div class="panel decide" style="grid-column: 1 / span 2"><h3>待你定</h3>
    <ol>
      <li><span class="tag">Q1</span>选哪个方向：<b>A</b>（推荐）/ B / C。</li>
      <li><span class="tag">Q2</span>A 的末尾按钮写 “Go to card ↑” 还是只画箭头 “↑”（更省地方，但“按了去哪”要靠悬停提示）。推荐写字。</li>
      <li><span class="tag">Q3</span>同一个琥珀样子要不要也用到手机网页（窄屏下胶囊单独一行的那种）。推荐要，同一规则。</li>
    </ol>
  </div>
</div>
"""

html = f"""<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="file://{ROOT}/src/web/src/index.css">
<style>.dk {{{dark}
}}
{PROPOSAL_CSS}
{BOARD_CSS}</style></head><body><div class="board">{body}</div></body></html>"""
(HERE / '01-board.html').write_text(html)
print('wrote', HERE / '01-board.html')
