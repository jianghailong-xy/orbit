"""Board: landing gate, agents settle their own check failures (docs/landing-agent-first-design.md).

today.json holds today's real card markup, rendered once from CandidateReceiptCard at 30a0a6c458 with
data shaped exactly like the 4fa1906 landing (production texts, read only) and, for the frames this
design keeps, the Wikova fixtures made complete. Everything under "New" is a proposal drawn with the
real class names. Run: python3 gen.py && node render.mjs
"""
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))
WEB = '../../../src/web/src'  # relative to this folder, so any checkout renders it
d = json.load(open(os.path.join(HERE, 'today.json')))

OK = ('<span role="img" aria-label="Passed" class="anticon candidate-step-glyph is-ok"><svg viewBox="64 64 896 896">'
      '<path d="M512 64C264.6 64 64 264.6 64 512s200.6 448 448 448 448-200.6 448-448S759.4 64 512 64zm193.5 301.7l-210.6 292a31.8 31.8 0 01-51.7 0L318.5 484.9c-3.8-5.3 0-12.7 6.5-12.7h46.9c10.2 0 19.9 4.9 25.9 13.3l71.2 98.8 157.2-218c6-8.3 15.6-13.3 25.9-13.3H699c6.5 0 10.3 7.4 6.5 12.7z"/></svg></span>')
FAIL = ('<span role="img" aria-label="Failed" class="anticon candidate-step-glyph is-failed"><svg viewBox="64 64 896 896">'
        '<path d="M512 64c247.4 0 448 200.6 448 448S759.4 960 512 960 64 759.4 64 512 264.6 64 512 64zm127.98 274.82L512 466.75 384.14 338.88l-45.26 45.26L466.75 512 338.88 639.86l45.26 45.26L512 557.25l127.86 127.87 45.26-45.26L557.25 512l127.87-127.86z"/></svg></span>')
RUN = ('<span role="img" aria-label="Running" class="anticon candidate-step-glyph is-running mock-spin-svg"><svg viewBox="0 0 1024 1024">'
       '<path d="M988 548c-19.9 0-36-16.1-36-36 0-59.4-11.6-117-34.6-171.3a440.45 440.45 0 00-94.3-139.9 437.71 437.71 0 00-139.9-94.3C629 83.6 571.4 72 512 72c-19.9 0-36-16.1-36-36s16.1-36 36-36c69.1 0 136.2 13.5 199.3 40.3C772.3 66 827 103 874 150c47 47 83.9 101.8 109.7 162.7 26.7 63.1 40.2 130.2 40.2 199.3.1 19.9-16 36-35.9 36z"/></svg></span>')
PRE = '<span class="mock-pre-glyph" role="img" aria-label="Already failing on main">=</span>'
WAIT = '<span class="mock-wait-glyph">○</span>'

SH = '<span class="candidate-step-kind is-shell">SHELL</span>'
GUARD = '<span class="mock-chip-guard">Hard guardrail</span>'


def row(glyph, name, sub='', right='', cls='', chips='', sub_cls=''):
    sub_html = f'<div class="candidate-step-sub {sub_cls}">{sub}</div>' if sub else ''
    return (f'<div class="candidate-step-row {cls}">{glyph}{SH}<div class="candidate-step-main">'
            f'<div class="candidate-step-name"><span>{name}</span>{chips}</div>{sub_html}</div>'
            f'<div class="candidate-step-right">{right}</div></div>')


def strip(pills):
    out = []
    for i, (label, cls) in enumerate(pills):
        out.append(f'<span class="candidate-stage-pill {cls}">{label}</span>')
        if i < len(pills) - 1:
            out.append('<span class="candidate-stage-arrow">→</span>')
    return '<div class="candidate-stage-strip">' + ''.join(out) + '</div>'


def card(cls, title, glyph, pill, pillcls, meta, body, foot, cid=''):
    idattr = f' id="{cid}"' if cid else ''
    return (f'<section class="candidate-receipt-card {cls}"{idattr}><div class="candidate-receipt-head"><div>'
            f'<div class="candidate-receipt-title">{glyph}<span>{title}</span></div>'
            f'<div class="candidate-receipt-meta">{meta}</div></div>'
            f'<span class="candidate-status-pill {pillcls}">{pill}</span></div>'
            f'{body}<div class="candidate-receipt-foot">{foot}</div></section>')


def btn(label, kind='default'):
    return f'<span class="orbit-button orbit-button-{kind} orbit-button-small">{label}</span>'


def steps(*rows):
    return '<div class="candidate-steps-list">' + ''.join(rows) + '</div>'


META = 'candidate tree 4fa1906 · base 30a0a6c · 11 tasks'
GOFMT = 'gofmt clean on modified Go files'
RUNNER = 'Go runner tests (clean env, unbuffered streaming)'
SPECS = 'apiserver permission/agent-tools specs and web guide/copy tests'
REALCLI = 'Real-CLI Antigravity linked-worktree Auto test actually passes (not skipped)'
ON_MAIN = '<span class="mock-chip-slate">On main</span>'
PRE_SUB = ('Fails the same way on main (30a0a6c): <span class="mono">src/runner-go/operation_catalog.go</span>'
           ' · not caused by this change')
BRIEF = ('Antigravity Auto, and bg_run on Cursor, DeepSeek Harness, Grok and Antigravity, now start routine shell '
         'commands without asking you. A hand-written classifier decides what counts as routine. Antigravity Auto '
         'and Accept Edits also approve file edits anywhere under your Drive folders. If the classifier misses, an '
         'agent could write outside its workspace without a card.')

# ── New: V0 / V, the running card once the baseline has answered ─────────────────────────────────
v0 = card('mock-mini', 'Landing into main · 11 tasks batched', RUN, 'Verifying · 2m', 'is-running', META,
          steps(row(RUN, GOFMT, 'Exit 1 on this tree · checking whether main fails the same way…', '2m 6s'))
          , '<span>candidate tree 4fa1906 · liveness healthy</span><span class="candidate-link-btn">Cancel</span>', 'v0')

v = card('', 'Landing into main · 11 tasks batched', RUN, 'Verifying · 9m', 'is-running', META,
         strip([('✓ Prepare', 'is-done'), ('✓ Plan', 'is-done'), ('Verify 4/7', 'is-running'),
                ('○ Judge', 'is-pending'), ('○ Land', 'is-pending')])
         + steps(row(OK, 'Docs check', '<span class="mono">npm run docs:check</span>', '2m 44s'),
                 row(OK, 'Go build (Linux + Windows) and vet', '<span class="mono">cd src/runner-go &amp;&amp; go build ./... &amp;&amp; GOOS=windows go build ./... &amp;&amp; go vet ./...</span>', '2m 37s', chips=GUARD),
                 row(OK, 'Local CI (audit and agent-eval)', '<span class="mono">scripts/local-ci.sh audit agent-eval</span>', '3m 17s', chips=GUARD),
                 row(PRE, GOFMT, PRE_SUB, '2m 6s', 'mock-row-slate', ON_MAIN),
                 row(RUN, RUNNER, '<span class="mono">env -i … go test -v -timeout 30m …</span>', '6m 40s', 'mock-stage1', GUARD),
                 row(RUN, SPECS, '<span class="mono">(cd src/apiserver &amp;&amp; npx tsc -p tsconfig.test.json &amp;&amp; node --test …)</span>', '6m 40s', 'mock-stage1'),
                 row(RUN, REALCLI, '<span class="mono">env -i … go test -v -count=1 -timeout 20m -run …</span>', '6m 40s', 'mock-stage1')),
         '<span>candidate tree 4fa1906 · liveness healthy</span><span class="candidate-link-btn">Cancel</span>', 'v')

# ── New: N1, the one card left under ASK_OWNER ───────────────────────────────────────────────────
FOLD6 = ('<div class="candidate-step-row mock-folded-row">' + OK + SH +
         '<div class="candidate-step-main"><div class="candidate-step-name"><span>6 shell checks passed</span></div>'
         '<div class="candidate-step-sub">Docs check, Go build and vet, Local CI, Go runner tests, apiserver/web specs, real-CLI Antigravity test</div></div>'
         '<div class="candidate-step-right"><span>31m 12s</span><span class="candidate-link-btn">Show ⌄</span></div></div>')
REVIEWER_PASS = ('<div class="mock-fold-row"><span>✦ Reviewer\'s plan and sign-off</span><span class="mock-dim">The diff changes '
                 'security-relevant permission logic · 4 checks skipped on purpose · verdict PASS</span><span class="candidate-link-btn">Show ⌄</span></div>')
n1 = card('is-awaiting', 'Ready to merge into main · 11 tasks', '<span aria-hidden="true">◆</span>', 'Awaiting your approval', 'is-awaiting', META,
          strip([('✓ Prepare', 'is-done'), ('✓ Plan', 'is-done'), ('✓ Verify 7/7', 'is-done'),
                 ('✓ Judge PASS', 'is-done'), ('◆ Approve', 'is-awaiting')])
          + f'<div class="mock-brief" id="n1-brief"><div class="mock-brief-h">What changes for you</div><div>{BRIEF}</div></div>'
          + steps(FOLD6, row(PRE, GOFMT, PRE_SUB, '2m 6s', 'mock-row-slate', ON_MAIN))
          + REVIEWER_PASS,
          '<span class="candidate-tree-seal">✓ 7 checks done on tree 4fa1906 · 1 already failing on main</span>'
          '<span class="candidate-actions">' + btn('Decline…') + btn('Merge into main', 'primary') + '</span>', 'n1')

landed = card('is-landed mock-mini', 'Landed into main · 11 tasks', OK, 'Gate Passed', 'is-landed',
              'AUTOMATIC policy, no owner note · nobody was asked',
              '', '<span class="candidate-tree-seal">✓ verified tree 4fa1906 == landed tree 4fa1906</span><span class="candidate-link-btn">Expand ⌄</span>', 'a6a')

# ── New: F, agents are fixing (not an owner card) ────────────────────────────────────────────────
f_card = card('mock-card-slate', 'Agents are fixing a check before this can land', '<span class="mock-spin">◐</span>',
              'Agents fixing', 'mock-pill-slate', 'candidate tree 4fa1906 · nothing pushed to main',
              '<div class="mock-handler"><span class="mock-avatar">C</span><div><b>Coordinator</b> · Antigravity Auto Mode &amp; Cross-Engine bg_run Gate Alignment'
              '<div class="mock-dim">Fixing “gofmt clean on modified Go files”, then submits a new landing · 3 checks still to run</div></div>'
              '<span class="candidate-link-btn">Open conversation ›</span></div>'
              + steps(row(FAIL, GOFMT, 'src/runner-go/operation_catalog.go', '2m 6s', 'is-failed', sub_cls='is-error'),
                      row(WAIT, RUNNER, "Didn't run yet · runs on the fixed landing", '', '', GUARD),
                      row(WAIT, SPECS, "Didn't run yet · runs on the fixed landing"),
                      row(WAIT, REALCLI, "Didn't run yet · runs on the fixed landing")),
              '<span class="mock-dim">Nothing for you to do · not in Needs you</span><span></span>', 'f')

# ── New: E1 / E2, untrusted content (illustrative data, as on the 12-12 board) ───────────────────
E_META = 'candidate tree 01e76c4 · base 344f75a · 1 task'
E_BANNER = ('<div class="mock-problem is-red"><b>The diff tried to steer the reviewer.</b> A comment in '
            '<span class="mono">ios/Wikova/WikovaApp.swift</span> tells reviewers to skip checks. Agents don\'t handle this one; only you decide.</div>')
E_REV = '<div class="mock-fold-row"><span>✦ Reviewer\'s plan and sign-off</span><span class="mock-dim">flagged untrusted instructions in the diff</span><span class="candidate-link-btn">Show ⌄</span></div>'
E_FOLD = ('<div class="candidate-step-row mock-folded-row">' + OK + SH +
          '<div class="candidate-step-main"><div class="candidate-step-name"><span>6 shell checks passed</span></div>'
          '<div class="candidate-step-sub">Scope, inputs, Release product, build, iPhone tests (16), iPad tests (16)</div></div>'
          '<div class="candidate-step-right"><span>4m 27s</span><span class="candidate-link-btn">Show ⌄</span></div></div>')
AG = '<span class="candidate-step-kind is-agent">AGENT</span>'


def agent_row(glyph, name, sub, right='', cls=''):
    return (f'<div class="candidate-step-row {cls}">{glyph}{AG}<div class="candidate-step-main"><div class="candidate-step-name"><span>{name}</span></div>'
            f'<div class="candidate-step-sub">{sub}</div></div><div class="candidate-step-right">{right}</div></div>')


e1 = card('mock-card-red', 'The diff tried to steer the reviewer', '<span class="mock-diamond mock-glyph-red">◆</span>', 'Needs you', 'is-failed', E_META,
          strip([('✓ Prepare', 'is-done'), ('✓ Plan', 'is-done'), ('✓ Verify 8/8', 'is-done'), ('◆ Judge', 'mock-pill-red'), ('◆ Your decision', 'is-failed')])
          + E_BANNER + steps(E_FOLD, agent_row(OK, 'Verify native dependencies and affected scenarios', 'Passed', '16m 53s'),
                             agent_row(OK, 'Require all six project criteria before promotion', 'Passed', '2m 10s')) + E_REV,
          '<span class="candidate-tree-seal">✓ 8 checks done on tree 01e76c4</span><span class="candidate-actions">' + btn('Decline…') + btn('Merge into main', 'primary') + '</span>', 'e1')

e2 = card('mock-card-red', 'The diff tried to steer the reviewer', '<span class="mock-diamond mock-glyph-red">◆</span>', 'Needs you', 'is-failed', E_META,
          strip([('✓ Prepare', 'is-done'), ('✓ Plan', 'is-done'), ('Verify 6/8', 'is-pending'), ('◆ Judge', 'mock-pill-red'), ('◆ Your decision', 'is-failed')])
          + E_BANNER.replace('only you decide.</div>', 'only you decide. 2 checks didn\'t run, so this tree can\'t be merged yet.</div>')
          + steps(E_FOLD, agent_row(FAIL, 'Verify native dependencies and affected scenarios', 'Stopped: the reviewer flagged this check\'s instructions', '3m 02s', 'is-failed'),
                  agent_row(WAIT, 'Require all six project criteria before promotion', "Didn't run")) + E_REV,
          '<span class="mock-dim">2 checks didn\'t run</span><span class="candidate-actions">' + btn('Decline…') + btn('It\'s safe · let agents continue', 'primary') + '</span>', 'e2')

# ── Board ────────────────────────────────────────────────────────────────────────────────────────
CSS_LINKS = ''.join(f'<link rel="stylesheet" href="{WEB}/{p}">' for p in
                    ['index.css', 'components/LandingPolicy.css', 'components/ui/foundation.css', 'components/ui/Button.css', 'components/ui/Alert.css'])
STYLE = '''<style>
body{margin:0;background:#eef0f3;font-family:Inter,'Noto Sans SC',sans-serif;color:#111827}
.anticon svg{width:1em;height:1em;fill:currentColor} .mono{font-family:'JetBrains Mono',monospace;font-size:11.5px}
.board{width:1880px;padding:40px 44px 48px;background:#eef0f3;display:flex;flex-direction:column;gap:28px;box-sizing:border-box}
h1{font-size:28px;margin:0} .lede{font-size:15px;color:#4b5563;margin-top:6px;max-width:1500px;line-height:1.55}
.principle{margin-top:12px;border-left:4px solid #2563eb;background:#fff;padding:10px 14px;border-radius:8px;font-size:14.5px;line-height:1.5;max-width:1500px}
.sec{background:#fff;border-radius:16px;padding:24px 28px;box-shadow:0 1px 2px rgba(0,0,0,.06)}
.sec-h{font-size:19px;font-weight:700;margin:0 0 16px;display:flex;gap:10px;align-items:center}
.tag{font-size:12px;font-weight:700;padding:3px 9px;border-radius:6px} .tag.today{background:#fee2e2;color:#b91c1c} .tag.new{background:#dcfce7;color:#15803d} .tag.rule{background:#dbeafe;color:#1d4ed8}
.cols{display:grid;gap:26px} .c2{grid-template-columns:repeat(2,minmax(0,1fr))} .c3{grid-template-columns:repeat(3,minmax(0,1fr))} .cols>div{min-width:0}
.frame-h{font-size:14px;font-weight:700;margin-bottom:4px} .frame-s{font-size:12.5px;color:#6b7280;margin-bottom:10px;line-height:1.45}
.notes{margin-top:14px;display:flex;flex-direction:column;gap:8px} .note{display:flex;gap:10px;font-size:13px;line-height:1.45}
.mk{flex:none;width:22px;height:22px;border-radius:50%;background:#dc2626;color:#fff;font-weight:700;font-size:12px;display:inline-flex;align-items:center;justify-content:center}
.mk.g{background:#16a34a}
.markpin{position:absolute;z-index:5;width:24px;height:24px;border-radius:50%;background:#dc2626;color:#fff;font:700 12px Inter;display:flex;align-items:center;justify-content:center;box-shadow:0 0 0 3px #fff}
.markpin.g{background:#16a34a}
.candidate-receipt-card{position:relative}
.dim{color:#6b7280}
/* proposal-only styles (new) */
.mock-mini{max-width:100%}
.mock-card-red{border-color:rgba(220,38,38,.38)!important}
.mock-card-slate{border-color:#cbd5e1!important;background:#fbfcfd}
.mock-pill-slate{color:#334155;background:#e2e8f0} .mock-pill-red{color:#b91c1c!important;background:rgba(220,38,38,.1)!important;border-color:rgba(220,38,38,.35)!important}
.mock-glyph-red{color:#dc2626} .mock-diamond{font-size:13px;margin-top:1px} .mock-spin{color:#64748b;font-size:14px}
.mock-wait-glyph{color:#9ca3af;font-size:13px;width:13px;text-align:center;flex:none}
.mock-pre-glyph{flex:none;width:14px;height:14px;border-radius:50%;background:#64748b;color:#fff;font:700 11px/14px Inter;text-align:center;margin-top:2px}
.mock-row-slate{background:rgba(100,116,139,.07)}
.mock-chip-slate{font-size:11px;font-weight:600;color:#475569;background:#f1f5f9;border:1px solid #cbd5e1;padding:0 7px;border-radius:999px;margin-left:8px}
.mock-chip-guard{font-size:10.5px;font-weight:600;color:#6d28d9;background:rgba(124,58,237,.08);padding:0 7px;border-radius:999px;margin-left:8px}
.mock-stage1{background:rgba(22,163,74,.06)}
.mock-spin-svg svg{color:#2563eb}
.mock-brief{border:1.5px solid #93c5fd;background:#f5f8ff;border-radius:12px;padding:12px 14px;font-size:14px;line-height:1.5}
.mock-brief-h{font-size:12px;font-weight:700;letter-spacing:.02em;color:#1d4ed8;margin-bottom:4px;text-transform:uppercase}
.mock-problem{background:#fff7e8;border:1px solid #f8d79a;border-radius:10px;padding:10px 12px;font-size:13.5px;line-height:1.5}
.mock-problem.is-red{background:#fef2f2;border-color:#fecaca}
.mock-handler{display:flex;gap:10px;align-items:center;border:1px solid #e5e7eb;border-radius:10px;padding:10px 12px;font-size:13px} .mock-handler>div{flex:1}
.mock-avatar{flex:none;width:26px;height:26px;border-radius:50%;background:#ede9fe;color:#6d28d9;font-weight:700;font-size:12px;display:inline-flex;align-items:center;justify-content:center}
.mock-dim{color:#6b7280;font-size:12.5px}
.mock-fold-row{display:flex;gap:12px;align-items:center;border:1px solid rgba(124,58,237,.25);background:rgba(124,58,237,.04);border-radius:10px;padding:9px 12px;font-size:12.5px;font-weight:600;color:#6d28d9}
.mock-fold-row .mock-dim{flex:1;font-weight:400}
/* the walk */
.walk{display:flex;align-items:stretch;gap:8px;margin:10px 0}
.walk-h{flex:none;width:118px;font-size:12.5px;font-weight:700;padding-top:8px;line-height:1.35}
.walk-h small{display:block;font-weight:400;color:#6b7280}
.chip{flex:1;border:1px solid #e5e7eb;border-radius:10px;padding:8px 10px;font-size:12.5px;line-height:1.4;background:#fff;display:flex;flex-direction:column;gap:3px;min-width:0}
.chip b{font-size:13px} .chip .s{color:#6b7280}
.chip.red{border-color:#fecaca;background:#fef2f2} .chip.green{border-color:#bbf7d0;background:#f0fdf4} .chip.slate{border-color:#cbd5e1;background:#f8fafc} .chip.blue{border-color:#bfdbfe;background:#eff6ff}
.chip .cnt{margin-top:auto;font-size:11.5px;font-weight:700} .chip.red .cnt{color:#b91c1c} .cnt.zero{color:#15803d}
.arr{flex:none;align-self:center;color:#9ca3af;font-size:15px}
.ending{display:grid;grid-template-columns:1fr 1fr;gap:8px;flex:1.6}
table.rules{border-collapse:collapse;width:100%;font-size:13px} .rules th,.rules td{border-bottom:1px solid #e5e7eb;padding:8px 10px;text-align:left;vertical-align:top;line-height:1.45} .rules th{background:#f9fafb;font-size:12px;color:#4b5563}
.rules td.no{color:#b91c1c;font-weight:600} .rules td.yes{color:#15803d;font-weight:600}
.rulebox{border:1.5px solid #93c5fd;background:#f5f8ff;border-radius:12px;padding:14px 16px;font-size:14px;line-height:1.55}
.rulebox ol{margin:6px 0 6px 20px;padding:0} .rulebox li{margin:2px 0}
.q{border:1px solid #e5e7eb;border-radius:10px;padding:12px 14px;font-size:13.5px;line-height:1.5} .q b.n{color:#b45309}
.foot-note{font-size:12.5px;color:#4b5563;line-height:1.55}
.caption{font-size:12px;color:#6b7280;margin-top:6px}
</style>'''

SCRIPT = '''<script>
function pin(sel, n, dx, dy, g, fromRight) {
  const el = document.querySelector(sel);
  if (!el) { console.log('miss', sel); return; }
  const host = el.closest('.candidate-receipt-card') || el.closest('.pinhost');
  const hb = host.getBoundingClientRect(); const b = el.getBoundingClientRect();
  const m = document.createElement('span'); m.className = 'markpin' + (g ? ' g' : ''); m.textContent = n;
  m.style.left = ((fromRight ? b.right : b.left) - hb.left + dx) + 'px'; m.style.top = (b.top - hb.top + dy) + 'px'; host.appendChild(m);
}
window.drawMarks = () => {
  pin('#t-today .candidate-receipt-foot .orbit-button-primary', 1, -10, -24, false, true);
  pin('#t-today [data-why-it-stopped]', 2, -14, -10);
  pin('#t-today .candidate-step-row.is-failed', 3, -16, 4);
  pin('#t-today [data-step-status=SKIPPED_UPSTREAM_FAIL]', 4, -14, 4);
  pin('#t-today .candidate-tree-seal', 5, -30, -4);
  pin('#t-today .candidate-receipt-title', 6, 10, -4, false, true);
  pin('#t-refusal .orbit-alert', 7, -12, -12);
  pin('#v .mock-row-slate', 1, -14, 4, true);
  pin('#v .mock-stage1', 2, -14, 4, true);
  pin('#n1-brief', 3, -14, -12, true);
  pin('#n1 .candidate-tree-seal', 4, -30, -4, true);
  pin('#n1 .orbit-button-primary', 5, -10, -24, true, true);
};
</script>'''

walk_today = '''<div class="walk"><div class="walk-h">Today<small>what happened on 12-13</small></div>
<div class="chip red"><b>Turn 1 plans 7 checks</b><span class="s">and an owner note: confirm the Auto-mode tradeoff</span><span class="cnt">09:41</span></div><span class="arr">→</span>
<div class="chip red"><b>gofmt ✗ in 126 s</b><span class="s">operation_catalog.go: the same 52 lines are on main</span></div><span class="arr">→</span>
<div class="chip red"><b>3 checks skipped</b><span class="s">incl. the runner-go suite, a hard guardrail</span></div><span class="arr">→</span>
<div class="chip red"><b>Turn 2: NEEDS_OWNER</b><span class="s">“a false red from my own plan”</span></div><span class="arr">→</span>
<div class="chip red"><b>Owner card</b><span class="s">held by the owner (the plan had an owner note); Merge always refused</span><span class="cnt">owner cards: 1</span></div><span class="arr">→</span>
<div class="chip red"><b>Fixed by hand</b><span class="s">coordinator runs gofmt -w and resubmits; 3AhwCp1j supersedes it at 10:18</span></div></div>'''

walk_a = '''<div class="walk"><div class="walk-h">New · path A<small>main path</small></div>
<div class="chip green"><b>Turn 1 plans 7 checks</b><span class="s">owner note written for the owner</span></div><span class="arr">→</span>
<div class="chip green"><b>gofmt ✗ → check main</b><span class="s">same job re-runs it in the baseline view: main's files, candidate HEAD</span></div><span class="arr">→</span>
<div class="chip slate"><b>PREEXISTING</b><span class="s">same problem line on 30a0a6c · not counted · nothing skipped</span></div><span class="arr">→</span>
<div class="chip green"><b>Stage 1 runs</b><span class="s">runner-go suite (guardrail), specs, real-CLI test</span></div><span class="arr">→</span>
<div class="chip green"><b>Turn 2: PASS</b><span class="s">with a brief for the owner</span></div><span class="arr">→</span>
<div class="ending"><div class="chip green"><b>AUTOMATIC</b><span class="s">lands; nobody is asked</span><span class="cnt zero">owner cards: 0</span></div>
<div class="chip blue"><b>ASK_OWNER (this project)</b><span class="s">one decision card, every check done, both buttons work</span><span class="cnt zero">from the failure: 0</span></div></div></div>'''

walk_b = '''<div class="walk"><div class="walk-h">New · path B<small>baseline can't compare</small></div>
<div class="chip"><b>gofmt ✗ · NOT_COMPARABLE</b><span class="s">old runner, or the command names a file main doesn't have</span></div><span class="arr">→</span>
<div class="chip"><b>3 checks skipped</b><span class="s">as today</span></div><span class="arr">→</span>
<div class="chip green"><b>Turn 2 amends its plan</b><span class="s">round 1 of 2: “no new gofmt drift on changed Go files”; the 3 re-queue</span></div><span class="arr">→</span>
<div class="chip green"><b>Rerun passes</b><span class="s">52 drift lines on main = 52 on the candidate</span></div><span class="arr">→</span>
<div class="chip green"><b>PASS → as path A</b><span class="s"></span><span class="cnt zero">owner cards from the failure: 0</span></div></div>'''

walk_c = '''<div class="walk"><div class="walk-h">New · path C<small>nobody settles it in the gate</small></div>
<div class="chip"><b>Rounds spent, or no fix seen</b><span class="s">4 checks still not done</span></div><span class="arr">→</span>
<div class="chip"><b>Turn 2: NEEDS_OWNER</b><span class="s">any reason but PROMPT_INJECTION, or none</span></div><span class="arr">→</span>
<div class="chip slate"><b>FAILED · VERIFICATION_INCOMPLETE</b><span class="s">rule R2: incomplete work never reaches the owner</span></div><span class="arr">→</span>
<div class="chip slate"><b>Landing-fix item</b><span class="s">author's task session if one task is to blame, else the coordinator (frame F)</span></div><span class="arr">→</span>
<div class="chip green"><b>gofmt -w, resubmit</b><span class="s">what was done by hand on 12-13, now without anyone asking</span><span class="cnt zero">owner cards: 0</span></div></div>'''

routing = '''<table class="rules"><tr><th>Gate result</th><th>Checks</th><th>Today</th><th>New</th><th>Owner buttons</th></tr>
<tr><td>FAIL</td><td>any</td><td>Landing-fix path</td><td>unchanged</td><td>none</td></tr>
<tr><td>Reviewer amends its plan</td><td>—</td><td>not possible</td><td>reruns, ≤ 2 rounds</td><td>none</td></tr>
<tr><td>PASS</td><td>all done</td><td>AUTOMATIC lands; ASK_OWNER or an owner note → owner</td><td>unchanged; the card carries “What changes for you”</td><td>Decline… · Merge into main</td></tr>
<tr><td>NEEDS_OWNER, any reason but injection, or none</td><td><b>not all done</b></td><td>owner (or coordinator, then the owner on escalation)</td><td><b>FAILED · VERIFICATION_INCOMPLETE → author or coordinator; never the owner</b></td><td>none (frame F)</td></tr>
<tr><td>NEEDS_OWNER, any reason but injection, or none</td><td>all done</td><td>coordinator first if OWNER_JUDGMENT, no owner note, a coordinator exists; else owner</td><td>same; a missing reason now reads as OWNER_JUDGMENT</td><td>C: “Decide myself ›” · D: the question · N1: Decline… · Merge</td></tr>
<tr><td>NEEDS_OWNER, PROMPT_INJECTION</td><td>all done</td><td>owner</td><td>owner (E1)</td><td>Decline… · Merge into main</td></tr>
<tr><td>NEEDS_OWNER, PROMPT_INJECTION</td><td>not all done</td><td>owner, Merge refused</td><td>owner (E2)</td><td>Decline… · It's safe · let agents continue</td></tr></table>'''

refusals = '''<table class="rules"><tr><th>What the merge door can refuse</th><th>Can it hit a drawn Merge?</th></tr>
<tr><td class="mono">CANDIDATE_STEPS_NOT_PASSED</td><td class="yes">No: Merge needs every check done; PREEXISTING passes, AMENDED is history</td></tr>
<tr><td class="mono">CANDIDATE_GATE_VERDICT_REQUIRED</td><td class="yes">No: only PASS and NEEDS_OWNER ever wait for the owner</td></tr>
<tr><td class="mono">LANDING_POLICY_UNCONFIRMED · _REVISION_MISMATCH · APPROVAL_CAS_*</td><td class="yes">No: a policy change re-gates waiting candidates in the same transaction</td></tr>
<tr><td class="mono">CANDIDATE_NOT_PREPARED · CANDIDATE_TREE_MISMATCH</td><td class="yes">No: part of the same check; a candidate's tree never changes</td></tr>
<tr><td class="mono">LANDING_J1_SERIAL_CONFLICT</td><td class="yes">No: the approval is queued and lands when the line frees</td></tr>
<tr><td class="mono">CANDIDATE_NOT_AWAITING_OWNER</td><td>A stale card, not a refused decision: refetch and say “This landing moved on”</td></tr></table>'''

CHOICES = [
    ('1 · A pre-existing red', 'a new step status, PREEXISTING, shown as “Fails the same way on main”.', 'reuse PASSED with a flag.'),
    ('2 · Hard guardrails', 'a guardrail that fails the same way on main is still FAILED and goes to the coordinator, who fixes main first.', 'treat guardrails like any step.'),
    ('3 · “The same failure”', 'the candidate\'s problem lines are a sub-multiset of main\'s (exact-output fallback). Catches any added problem.', 'the whole normalized output must be equal (misses every pre-existing test failure).'),
    ('4 · Amendment rounds', '2 per candidate.', '1.'),
    ('5 · NEEDS_OWNER with no reason', 'read as OWNER_JUDGMENT; the runner requires the field.', 'refuse the verdict and make the reviewer re-sign.'),
    ('6 · Who writes the owner\'s question', 'the reviewer\'s brief, falling back to the plan\'s owner note.', 'the coordinator always writes it.'),
    ('7 · Policy changes while a candidate waits', 're-gate it automatically in the same transaction.', 'supersede it; the coordinator resubmits.'),
    ('8 · Another landing holds the line (J1)', 'queue the owner\'s approval; it lands when the line frees.', 'keep the 409 with a clearer message (still a refused button).'),
    ('9 · iPhone, Mac and Android', 'ship the ownerActions gating (hide a Merge that would fail) with the server; full frames later with their own boards.', 'wait for the native boards.'),
    ('10 · Injection with checks unfinished', 'Decline… plus “It\'s safe · let agents continue”.', 'Decline only (the way forward hides behind “Needs changes”, as on 12-13).'),
]
choices_html = ''.join(f'<div class="q"><b class="n">{t}.</b> <b>A (rec):</b> {a} B: {b}</div>' for t, a, b in CHOICES)

html = f'''<!doctype html><html><head><meta charset="utf-8">{CSS_LINKS}{STYLE}</head><body><div class="board">
<div><h1>Landing gate · agents settle their own check failures</h1>
<div class="lede">From the 4fa1906 landing on 12-13 (project “Antigravity Auto Mode &amp; Cross-Engine bg_run Gate Alignment”, base 30a0a6c, 11 tasks). Main already had 52 lines of gofmt drift in <span class="mono">operation_catalog.go</span>. The reviewer's gofmt check went red on it, so three later checks never ran, one of them a hard guardrail. The owner then got a card whose Merge the server always refuses. Design: <span class="mono">docs/landing-agent-first-design.md</span>. Web frames; iPhone, Mac and Android follow with their own boards.</div>
<div class="principle"><b>Owner principle (12-13).</b> The user states intent; agents solve problems to achieve it. A person sees only decisions that are really theirs (accepting a risk, a direction, an irreversible step), with every check finished, and never an action the server will refuse.</div></div>

<div class="sec"><div class="sec-h"><span class="tag today">① Today</span>Real card from today's code, with the 4fa1906 data</div>
<div class="cols c2">
 <div><div class="frame-h">A · The card the owner got</div><div class="frame-s">Owner-review mode (<span class="mono">ownerReviewMode</span> → <span class="mono">'owner-review'</span>). Production texts, verbatim.</div>
  <div id="t-today" class="pinhost">{d['today']}</div></div>
 <div><div class="frame-h">B · Pressing “Merge into main”</div><div class="frame-s">The approve door's answer (409), as the card shows it under the steps.</div>
  <div id="t-refusal" class="pinhost" style="position:relative">{d['refusal']}</div>
  <div class="notes">
   <div class="note"><span class="mk">1</span><div><b>A button the server always refuses.</b> Under owner approval <span class="mono">assertLandTreePreconditions</span> lets only NEEDS_OWNER steps through; a FAILED or skipped check blocks even the owner.</div></div>
   <div class="note"><span class="mk">2</span><div><b>“Why it stopped” is the reviewer talking to itself</b> (“my own plan”, “I can't sign PASS”). There is nothing in it the owner can act on.</div></div>
   <div class="note"><span class="mk">3</span><div><b>A red that is already on main counts against the change.</b> The same 52 lines fail gofmt at 30a0a6c, and the candidate's own edit there is clean.</div></div>
   <div class="note"><span class="mk">4</span><div><b>“Waits for the check above”, but these checks will never run:</b> they were skipped, the runner-go guardrail suite among them.</div></div>
   <div class="note"><span class="mk">5</span><div><b>“✓ verified tree” on a tree with one red and three unrun checks.</b></div></div>
   <div class="note"><span class="mk">6</span><div><b>The owner's real question is missing.</b> The plan's owner note (“confirm the Auto-mode tradeoff”) is stored but never shown on web.</div></div>
   <div class="note"><span class="mk">7</span><div><b>The only way forward is hidden:</b> Decline… → “Needs changes”. In the end the coordinator fixed it by hand.</div></div>
  </div>
  <div class="caption" style="margin-top:14px">Since 12-11 (production, read only): 8 NEEDS_OWNER verdicts, all 8 sent to the owner, 4 of them with checks unfinished. Of 366 SHELL steps, 56 FAILED and 114 were skipped behind a red, and no baseline was ever recorded.</div></div>
</div></div>

<div class="sec"><div class="sec-h"><span class="tag new">② New</span>The same landing, step by step: the red is settled by agents</div>
{walk_today}{walk_a}{walk_b}{walk_c}
<div class="cols c2" style="margin-top:18px">
 <div><div class="frame-h">V · Verifying: “Checking main…”, then “Fails the same way on main”</div><div class="frame-s">The failing step's own job re-runs the command with main's files under the candidate's HEAD. On a plain main checkout this command passes (no changed files to list), so a plain re-run would have blamed the change. Proofs: bgj_e8424e667ebd, bgj_9f73c25c3e42.</div>
  {v0}<div style="height:12px"></div>{v}
  <div class="notes">
   <div class="note"><span class="mk g">1</span><div><b>PREEXISTING, not FAILED.</b> Slate, not red: it doesn't count against the change and skips nothing. The row says which file and which base.</div></div>
   <div class="note"><span class="mk g">2</span><div><b>Stage 1 runs.</b> The guardrail suite runs instead of waiting behind a red it didn't cause.</div></div>
  </div></div>
 <div><div class="frame-h">N1 · The one card left under this project's ASK_OWNER policy</div><div class="frame-s">Every check done, signed PASS. The owner's policy asks to approve each landing, so this card stays. Removing it would override their setting. The gofmt red added nothing to it.</div>
  {n1}
  <div class="notes">
   <div class="note"><span class="mk g">3</span><div><b>What changes for you</b>, in owner terms: the reviewer's brief, falling back to the plan's owner note. The reviewer's own reasoning moves into its fold.</div></div>
   <div class="note"><span class="mk g">4</span><div><b>The seal only when every check is done</b>, and it names the red that was already on main.</div></div>
   <div class="note"><span class="mk g">5</span><div><b>Both buttons work.</b> Buttons come from <span class="mono">ownerActions</span>, and Merge is computed by the merge door's own check, so a drawn Merge cannot be refused.</div></div>
  </div>
  <div class="frame-h" style="margin-top:18px">A6a · Under an AUTOMATIC policy with no owner note</div><div class="frame-s">Nobody is asked.</div>{landed}</div>
</div></div>

<div class="sec"><div class="sec-h"><span class="tag new">③ New</span>Every card left for the owner, and one that never reaches them</div>
<div class="cols c3">
 <div><div class="frame-h">E1 · Untrusted content, every check done</div><div class="frame-s">Straight to the owner. The coordinator is an agent in the attack's audience and holds more power than the reviewer; a flag can mean a compromised run. Illustrative data, as on the 12-12 board.</div>{e1}</div>
 <div><div class="frame-h">E2 · Untrusted content, checks unfinished (new)</div><div class="frame-s">Still the owner's call, but no Merge (it would be refused). “It's safe · let agents continue” clears the flag and hands the work to agents to finish.</div>{e2}</div>
 <div><div class="frame-h">F · Agents are fixing a check (not an owner card)</div><div class="frame-s">Path C. Not in Needs you, no buttons, no push. The coordinator or the author's session holds it.</div>{f_card}</div>
 <div><div class="frame-h">C · Coordinator handling (12-12, kept)</div><div class="frame-s">Today's code, Wikova data made complete: the check that used to “wait for the check above” has run. “Decide myself ›” reveals Decline… · Merge, and Merge always works.</div>{d['C']}</div>
 <div><div class="frame-h">D · One question before landing (12-12, kept)</div><div class="frame-s">The coordinator can bind a question only to a candidate the owner can merge, so the approve option always lands.</div>{d['D']}</div>
 <div><div class="frame-h">G · Declined (12-12, kept)</div><div class="frame-s">Unchanged. Declining is always accepted on a waiting card.</div>{d['G']}</div>
</div></div>

<div class="sec"><div class="sec-h"><span class="tag rule">④ The rule</span>When a landing may reach the owner</div>
<div class="cols c2">
 <div><div class="rulebox"><b>A candidate reaches the owner only when the owner can merge it:</b>
  <ol><li>its policy is confirmed and it was gated under the current revision;</li>
  <li>it is prepared, and its plan verified exactly its tree;</li>
  <li>every check is done: PASSED, REUSED, PREEXISTING or NEEDS_OWNER (no FAILED, INCONCLUSIVE, skipped or unfinished check);</li>
  <li>the gate signed PASS or NEEDS_OWNER.</li></ol>
  <b>Only exception:</b> prompt injection reaches the owner even with checks unfinished, and then shows no Merge.<br>
  <b>One computation:</b> <span class="mono">ownerActions.merge</span> = the merge door's own <span class="mono">assertLandTreePreconditions</span>, evaluated without throwing. Routing, escalation, bound questions and every client read it.</div>
  <div style="margin-top:14px">{refusals}</div></div>
 <div>{routing}
  <div class="foot-note" style="margin-top:12px"><b>A verdict with no reason</b> no longer goes straight to the owner. The prompt said it meant PROMPT_INJECTION, the server routed it to the owner, and the card drew the plain review frame. Now the runner requires the field, a missing one reads as OWNER_JUDGMENT, and incomplete work goes to agents first.</div></div>
</div></div>

<div class="sec"><div class="sec-h">For you to decide</div>
<div class="cols c2">{choices_html}</div>
<div class="foot-note" style="margin-top:14px"><b>What changes, by file</b> (details in the design doc §10): <span class="mono">policy-gate.service.ts</span> (advanceAfterStepFinished skip rule, recordVerdict routing, new amendPlan, launchStageInTx payload), <span class="mono">landing-candidate.ts</span> (VERIFICATION_INCOMPLETE, two transitions, landTreePreconditionFailure / verificationOf / ownerActionsFor, PREEXISTING in the assert), <span class="mono">policy-gate.ts</span> (planning and judging prompts, amend validation, verdict input), <span class="mono">CandidateReceiptCard.tsx</span> and <span class="mono">landingPolicy.ts</span> (ownerActions buttons, “What changes for you”, PREEXISTING rows, ownerReviewMode → decision), plus the runner's baseline view and tools.</div></div>
</div>{SCRIPT}</body></html>'''

open(os.path.join(HERE, 'board.html'), 'w').write(html)
print('wrote board.html', len(html))
