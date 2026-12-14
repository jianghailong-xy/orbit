# Writes F1e-status-colour.html: option B's two status treatments, S1 matched hues and S2 ink only.
# Run from this folder, then `node render.mjs F1e`. Tokens: `.ink.st-h` and `.ink.st-ink` in spec.css.
from f1d import desk, phones, stage, I
def sw(label, light, dark):
    cell = lambda c, bg: f'<span style="display:inline-block;width:46px;height:30px;border-radius:7px;background:{c};box-shadow:inset 0 0 0 1px rgba(0,0,0,.08)"></span>'
    return f'<div style="font:500 12px Inter;color:#4b5260"><div style="margin-bottom:6px">{label}</div><div class="row" style="gap:4px">{cell(light[0], "")}{cell(light[1], "")}<span style="width:8px"></span>{cell(dark[0], "")}{cell(dark[1], "")}</div><div class="note" style="margin-top:4px">{light[0]} · {dark[0]}</div></div>'
S1 = [('Needs you (amber)', ('#975d00', '#fff1de'), ('#e7b375', '#3b2a17')), ('Working (blue)', ('#3d6bb0', '#e7f5ff'), ('#96c0fe', '#212e42')),
      ('Done (green)', ('#2c7f44', '#e6fae9'), ('#8ed09c', '#1f3423')), ('Failed, risk (red)', ('#a64c44', '#ffece9'), ('#f8a59b', '#402623')), ('Fixing (purple)', ('#775aa6', '#f6efff'), ('#c7aff5', '#31293f'))]
html = f'''<!doctype html><html lang="en"><head><meta charset="utf-8"><title>F1e Status colour under B</title><link rel="stylesheet" href="spec.css"></head><body><div class="board">
<div class="sb-head"><div><div class="sb-num">Orbit UI spec · F1e · Foundations · question for you</div><h1 class="sb-title">Status colour under B: one matched set, or ink only</h1>
<p class="sb-sub">Decided 12-13: B, ink first. Both options below also move keyboard focus to ink (a dark line with a soft grey halo), so no stray blue is left on a control. S1 keeps a hue per state but tunes all of them to the same lightness and strength, so they read as one family and none shouts. S2 drops the hues: the icon, the words and the weight carry the state, and only the delete button stays red.</p></div>
<div class="sb-pending"><b>Your call: S1 or S2.</b> Recommended: <b>S1</b>. A list of 30 tasks is scanned, not read; one quiet hue per state finds the amber "needs you" row faster than a solid ink badge does, and S1 already keeps every hue calm. All 372 contrast pairs pass for A, B, S1 and S2.</div></div>
<div class="sb-box" style="margin-top:22px"><h3>S1 · the matched set (text colour and tint · light | dark). Same OKLCH lightness and chroma, only the hue differs.</h3><div class="row" style="gap:34px">{''.join(sw(*x) for x in S1)}</div></div>
<div class="sb-grid" style="margin-top:22px">{stage('S1 · matched hues · light', 'web · macOS', 't-light ink st-h d-desk', desk(), False)}{stage('S2 · ink only · light', 'web · macOS', 't-light ink st-ink d-desk', desk(), False)}</div>
<div class="sb-grid">{stage('S1 · matched hues · dark', 'web · macOS', 't-dark ink st-h d-desk', desk(), True)}{stage('S2 · ink only · dark', 'web · macOS', 't-dark ink st-ink d-desk', desk(), True)}</div>
<div class="sb-grid">{stage('S1 · matched hues · light', 'iOS · Android', 't-light ink st-h d-touch', phones(), False)}{stage('S2 · ink only · light', 'iOS · Android', 't-light ink st-ink d-touch', phones(), False)}</div>
<div class="sb-grid">{stage('S1 · matched hues · phone black', 'iOS · Android', 't-dark t-black ink st-h d-touch', phones(), True)}{stage('S2 · ink only · phone black', 'iOS · Android', 't-dark t-black ink st-ink d-touch', phones(), True)}</div>
<div class="sb-foot">
<div class="sb-box"><h3>S1 · matched hues</h3><ul><li>Five states keep a hue: amber needs you, blue working, green done, red failed or risky, purple fixing.</li><li>Every hue is darker and less saturated than today's, at one shared lightness, so a row of badges looks like one family.</li><li>Red words, invalid fields and the delete button use the same red.</li></ul></div>
<div class="sb-box"><h3>S2 · ink only</h3><ul><li>Needs you is a solid ink badge; failed is outlined; done and running are quiet grey text with their icon.</li><li>Calmest and most uniform; colour-blind safe by construction.</li><li>Cost: at a glance "needs you" and "failed" differ only by fill vs outline. Only the delete button keeps red.</li></ul></div>
<div class="sb-box"><h3>Both</h3><ul><li>Focus is ink: a 2-px dark line with a 1-px gap and a soft grey halo (white line in dark).</li><li>The logo keeps its blue gradient; nothing else on a page is blue in S2, and only "working" is in S1.</li><li>Every size and rule on the component sheets stays.</li></ul></div>
</div></div></body></html>'''
open('F1e-status-colour.html', 'w').write(html)
print('ok')
