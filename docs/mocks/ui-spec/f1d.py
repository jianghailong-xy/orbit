# Writes F1d-ink-state-colour.html: option B (ink first, colour only for state) beside today's blue (A).
# Run from this folder, then `node render.mjs F1d`. The ink palette is `.t-light.ink` / `.t-dark.ink` in spec.css.
P = {
  'plus': 'M12 5v14M5 12h14', 'check': 'M5 12.5l4.5 4.5L19 7.5', 'right': 'M9 6l6 6-6 6', 'down': 'M6 9l6 6 6-6',
  'warn': 'M12 3.5L21.5 20h-19zM12 10v4.5M12 17.2v.3', 'task': 'M4 5h16v14H4zM8 10l2 2 4-4',
  'error': 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M9 9l6 6M15 9l-6 6', 'more': 'M5 12h.01M12 12h.01M19 12h.01',
  'search': 'M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14M20 20l-4-4', 'trash': 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6',
}
def I(n, st=''):
    return f'<svg class="ic{" chk" if n == "check" else ""}" viewBox="0 0 24 24" {st}><path d="{P[n]}"/></svg>'
spin = '<span class="o-spin s14"></span>'
def badge(tone, text, dot=True):
    return f'<span class="o-badge sm tone-{tone}">{"<i class=dot></i>" if dot else ""}{text}</span>'
def row(cls, title, sub, trail):
    return f'<div class="o-row {cls}"><span class="lead">{I("task")}</span><div class="main"><div class="ti">{title}</div><div class="su">{sub}</div></div>{trail}</div>'
ROWS = [
  ('', 'Migrate ingestion schema', 'Waiting for your OK · ws01', badge('warning', 'Needs you')),
  ('sel', 'Fix login redirect', 'Running for 4m · ws02', spin),
  ('', 'Bump grpc to 1.70', 'Running · 12 files changed', spin),
  ('', 'Flaky upload test', 'Done at 14:02', badge('success', 'Done')),
  ('', 'Nightly ingestion check', 'Runner ws03 is offline', badge('error', 'Failed')),
]
code = '<div style="margin:10px 0 12px;padding:10px 12px;border-radius:8px;background:var(--subtle);border:1px solid var(--border-subtle);font:400 12.5px/1.5 \'JetBrains Mono\';color:var(--t1)">kubectl -n prod rollout restart deploy/ingest</div>'
def desk():
    head = f'''<div class="row" style="justify-content:space-between;margin-bottom:14px"><span style="font:600 20px/28px Inter;color:var(--t1)">Tasks</span>
<span class="row" style="gap:8px"><span class="o-btn secondary sm">Import</span><span class="o-btn primary sm">{I("plus")}<span>New task</span></span></span></div>
<div class="row" style="margin-bottom:10px"><span class="o-seg sm"><span class="on">All</span><span>Needs you <span class="o-count" style="background:var(--warning);color:var(--bg)">1</span></span><span>Running</span><span>Done</span></span></div>'''
    lst = '<div class="o-list" style="width:100%">' + ''.join(row(*r) for r in ROWS) + '</div>'
    card = f'''<div class="o-card" style="border-left:3px solid var(--warning-solid)"><div class="o-card-b" style="color:var(--t2)">
<div class="row" style="gap:8px;margin-bottom:6px">{badge('warning', 'Needs you')}<span style="font:400 12px Inter;color:var(--t3)">Migrate ingestion schema · 9:40</span></div>
<div style="font:600 16px/1.35 Inter;color:var(--t1)">Run a command on production?</div>{code}
<span class="o-check"><span class="o-box"></span>Don't ask again for <code style="font:12px 'JetBrains Mono'">kubectl rollout</code></span>
<div class="row" style="justify-content:space-between;margin-top:14px"><span class="lk" style="font:400 13px Inter;color:var(--brand)">Open session</span><span class="row" style="gap:8px"><span class="o-btn secondary">Deny</span><span class="o-btn primary">Allow</span></span></div></div></div>'''
    form = f'''<div class="o-card" style="margin-top:14px"><div class="o-card-b" style="color:var(--t1)">
<div style="font:600 14px Inter;margin-bottom:10px">Workspace</div>
<label class="o-flabel">Name</label><span class="o-field is-focus" style="width:100%"><span class="val">orbit-web</span></span>
<div class="row" style="justify-content:space-between;margin-top:14px"><span style="font:400 14px Inter">Run tasks when ready</span><span class="o-switch on"></span></div>
<div class="row" style="justify-content:space-between;margin-top:12px"><span style="font:400 14px Inter">Isolate in worktrees</span><span class="o-check"><span class="o-box on">{I("check")}</span></span></div>
<div class="row" style="justify-content:space-between;margin-top:14px"><span class="o-btn text destructive sm">{I("trash")}<span>Delete workspace</span></span><span class="o-btn primary sm">Save</span></div></div></div>'''
    return f'<div style="display:grid;grid-template-columns:1fr 1fr;gap:18px;align-items:start"><div>{head}{lst}</div><div>{card}{form}</div></div>'
def phones():
    grow = lambda t, s, trail: f'<div class="o-grow" style="padding:9px 16px"><span class="grow">{t}<span class="sub">{s}</span></span>{trail}<span style="color:var(--t4)">{I("right")}</span></div>'
    p1 = f'''<div class="phone grouped"><div class="row" style="justify-content:space-between;margin-bottom:6px"><span style="font:700 28px/1.2 Inter;color:var(--t1)">Tasks</span><span class="o-btn icon-only tinted circle sm">{I("plus")}</span></div>
<div class="o-alert warning" style="margin:8px 0 14px">{I("warn")}<div class="body">1 task needs you</div><span style="font:500 15px Inter;color:var(--t1)">Review</span></div>
<div class="o-group">{grow('Migrate ingestion schema', 'Waiting for your OK', badge('warning', 'Needs you'))}{grow('Fix login redirect', 'Running for 4m', spin)}{grow('Flaky upload test', 'Done at 14:02', badge('success', 'Done', False))}{grow('Nightly ingestion check', 'Runner offline', badge('error', 'Failed', False))}</div></div>'''
    p2 = f'''<div class="o-scrim" style="display:inline-block;padding:150px 0 0;border-radius:28px;overflow:hidden"><div class="o-sheet"><div class="grab"></div><div class="sh"><span class="l">Close</span><span class="c">Needs you</span><span class="r"></span></div>
<div class="sbody" style="background:var(--elev);padding:6px 16px 22px"><div style="font:600 19px/1.3 Inter;color:var(--t1)">Run a command on production?</div><div style="font:400 14px Inter;color:var(--t3);margin-top:4px">Migrate ingestion schema · ws01</div>{code}
<span class="o-check" style="margin-bottom:16px"><span class="o-box"></span>Don't ask again for this command</span>
<div class="col" style="gap:10px;margin-top:14px"><span class="o-btn primary lg block">Allow</span><span class="o-btn secondary lg block">Deny</span></div></div></div></div>'''
    return f'<div class="row" style="align-items:flex-start;gap:20px;flex-wrap:nowrap">{p1}{p2}</div>'
def stage(label, sub, cls, inner, dark):
    return f'<div class="sb-stage {"dark" if dark else ""}"><div class="sb-stage-head">{label}<span>{sub}</span></div><div class="sb-canvas {cls}">{inner}</div></div>'
def main():
    html = f'''<!doctype html><html lang="en"><head><meta charset="utf-8"><title>F1d Ink first, colour for state</title><link rel="stylesheet" href="spec.css">
    <style>.f1d-k {{ display:grid; grid-template-columns: repeat(4, 1fr); gap: 14px; }} .f1d-k div {{ font: 400 13px/1.5 Inter; color: #4b5260; }} .f1d-k b {{ display:block; color:#1f2329; margin-bottom:4px; }}
    .f1d-k i {{ display:inline-block; width:12px; height:12px; border-radius:3px; margin-right:6px; vertical-align:-1px; }}</style></head><body><div class="board">
    <div class="sb-head"><div><div class="sb-num">Orbit UI spec · F1d · Foundations · question for you</div><h1 class="sb-title">Option B: ink first, colour only for state</h1>
    <p class="sb-sub">The same screens in today's blue (A) and in B. In B, buttons, selection, switches and links are ink; colour appears only when it means something: amber = needs you, red = risk or failure, green = done, blue = an agent is working right now. The logo, and the keyboard focus line, stay blue.</p></div>
    <div class="sb-pending"><b>Your call.</b> B keeps every role name, size and rule in F1–F3; only these colour values change. All 180 contrast pairs pass for A and B (contrast.mjs).</div></div>
    <div class="sb-box" style="margin-top:22px"><div class="f1d-k">
    <div><b><i style="background:#f5a524"></i>Amber · needs you</b>The one thing that should pull your eye: an approval, a question, a budget stop.</div>
    <div><b><i style="background:#2e64e4"></i>Blue · working now</b>Spinners and "Running" only, so a glance shows what is live. Also the logo and the focus line.</div>
    <div><b><i style="background:#c73933"></i>Red · risk or failure</b>Destructive actions and failed work.</div>
    <div><b><i style="background:#1f2329"></i>Ink · everything else</b>Primary buttons, selection, switches, links (underlined). Quiet by default.</div></div></div>
    <div class="sb-grid" style="margin-top:22px">{stage('A · today\'s blue · light', 'web · macOS', 't-light d-desk', desk(), False)}{stage('B · ink · light', 'web · macOS', 't-light ink d-desk', desk(), False)}</div>
    <div class="sb-grid">{stage('A · today\'s blue · dark', 'web · macOS', 't-dark d-desk', desk(), True)}{stage('B · ink · dark', 'web · macOS', 't-dark ink d-desk', desk(), True)}</div>
    <div class="sb-grid">{stage('B · ink · light', 'iOS · Android', 't-light ink d-touch', phones(), False)}{stage('B · ink · dark', 'iOS · Android (phone black)', 't-dark t-black ink d-touch', phones(), True)}</div>
    <div class="sb-foot">
    <div class="sb-box"><h3>What B changes</h3><ul>
    <li><b>Primary buttons, switches, checkboxes</b>: ink (#1F2329 light, #E6E8EB dark with dark words).</li>
    <li><b>Selected rows, options, chips</b>: a neutral tint instead of blue.</li>
    <li><b>Links</b>: ink with an underline, so they stay findable without colour.</li>
    <li><b>"Running" badges and spinners</b>: keep blue, and are now the only blue on a page.</li></ul></div>
    <div class="sb-box"><h3>What stays</h3><ul>
    <li>Amber, red and green, unchanged.</li><li>The blue focus line: an ink line around an ink button would be hard to see.</li>
    <li>The logo and app icon (#3370FF gradient).</li><li>Every size, radius and rule on the component sheets.</li></ul></div>
    <div class="sb-box"><h3>Trade-offs</h3><ul>
    <li><b>For</b>: a list is quiet until something needs you; Orbit stops looking like Feishu; calm, operations-tool feel.</li>
    <li><b>Against</b>: less instantly "branded"; an ink primary next to a red destructive needs the words to carry the meaning (they already do: verbs, never OK).</li>
    <li>iOS shows ink instead of the system accent in its own controls (switches, nav-bar buttons).</li></ul></div>
    </div></div></body></html>'''
    open('F1d-ink-state-colour.html', 'w').write(html)
    print('ok')

if __name__ == '__main__':
    main()
