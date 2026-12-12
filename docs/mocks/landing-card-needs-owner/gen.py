import json, sys
K = '/mnt/tmp/landing-card-mock'
W = '/root/.orbit/worktrees/01a26995-094d-7734-b62d-2d244a8499dd/src/web/src'
d = json.load(open(f'{K}/today.json'))

OK = '<span role="img" aria-label="Passed" class="anticon candidate-step-glyph is-ok"><svg viewBox="64 64 896 896"><path d="M512 64C264.6 64 64 264.6 64 512s200.6 448 448 448 448-200.6 448-448S759.4 64 512 64zm193.5 301.7l-210.6 292a31.8 31.8 0 01-51.7 0L318.5 484.9c-3.8-5.3 0-12.7 6.5-12.7h46.9c10.2 0 19.9 4.9 25.9 13.3l71.2 98.8 157.2-218c6-8.3 15.6-13.3 25.9-13.3H699c6.5 0 10.3 7.4 6.5 12.7z"/></svg></span>'

def shell_rows(n=6):
    names = ['Verify candidate scope and existing jobs','Check project and simulator inputs','Inspect unsigned Release product',
             'Build native iOS simulator app','Run native unit and UI tests on iPhone','Run native unit and UI tests on iPad'][:n]
    return f'''<div class="candidate-step-row mock-folded-row">{OK}<span class="candidate-step-kind is-shell">SHELL</span>
      <div class="candidate-step-main"><div class="candidate-step-name"><span>6 shell checks passed</span></div>
      <div class="candidate-step-sub">Scope, inputs, Release product, build, iPhone tests (16), iPad tests (16)</div></div>
      <div class="candidate-step-right"><span>4m 27s</span><span class="candidate-link-btn">Show ⌄</span></div></div>'''

def step7(sub, glyph='mock-glyph-amber', label='Needs a decision'):
    return f'''<div class="candidate-step-row mock-row-amber"><span class="mock-diamond {glyph}">◆</span>
      <span class="candidate-step-kind is-agent">AGENT</span>
      <div class="candidate-step-main"><div class="candidate-step-name"><span>Verify native dependencies and affected scenarios</span>
      <span class="mock-chip-amber">{label}</span></div>
      <div class="candidate-step-sub">{sub}</div></div>
      <div class="candidate-step-right"><span>16m 53s</span><span class="candidate-link-btn">Report ›</span></div></div>'''

STEP8 = '''<div class="candidate-step-row"><span class="mock-wait-glyph">○</span><span class="candidate-step-kind is-agent">AGENT</span>
  <div class="candidate-step-main"><div class="candidate-step-name"><span>Require all six project criteria before promotion</span></div>
  <div class="candidate-step-sub">Waits for the check above</div></div><div class="candidate-step-right"></div></div>'''

REVIEWER = '''<div class="mock-fold-row"><span>✦ Reviewer's plan and sign-off</span><span class="mock-dim">26 additions, iOS only · no SQL or shared code · verdict NEEDS_OWNER</span><span class="candidate-link-btn">Show ⌄</span></div>'''

def stages(last_label, last_cls, judge='◆ Judge'):
    return f'''<div class="candidate-stage-strip"><span class="candidate-stage-pill is-done">✓ Prepare</span><span class="candidate-stage-arrow">→</span>
    <span class="candidate-stage-pill is-done">✓ Plan</span><span class="candidate-stage-arrow">→</span>
    <span class="candidate-stage-pill is-done">✓ Verify 6/8</span><span class="candidate-stage-arrow">→</span>
    <span class="candidate-stage-pill mock-pill-amber">{judge}</span><span class="candidate-stage-arrow">→</span>
    <span class="candidate-stage-pill {last_cls}">{last_label}</span></div>'''

def card(cls, title, glyph, pill, pillcls, meta, body, foot):
    return f'''<section class="candidate-receipt-card {cls}"><div class="candidate-receipt-head"><div>
      <div class="candidate-receipt-title">{glyph}<span>{title}</span></div>
      <div class="candidate-receipt-meta">{meta}</div></div><span class="candidate-status-pill {pillcls}">{pill}</span></div>
      {body}<div class="candidate-receipt-foot">{foot}</div></section>'''

META = 'candidate tree 01e76c4 · base 344f75a · 1 task'

# P1 coordinator handling
p1 = card('mock-card-amber', 'Coordinator is sorting out one check', '<span class="mock-spin">◐</span>',
  'Coordinator handling', 'mock-pill-amber-solid', META,
  stages('○ Land', '') +
  '''<div class="mock-problem"><b>Why it stopped:</b> check 7 needs uploaded screenshots to pass, but this project's landing policy forbids uploads. Every test passed locally.</div>
  <div class="mock-handler"><span class="mock-avatar">C</span><div><b>Coordinator</b> · Wikova native SwiftUI for iOS<div class="mock-dim">Reading the reviewer's report · will fix the plan or ask you one question</div></div><span class="candidate-link-btn">Open conversation ›</span></div>'''
  + '<div class="candidate-steps-list">' + shell_rows() + step7('Local checks passed. Can\'t pass under this policy: it needs uploaded IDs, uploads are forbidden.') + STEP8 + '</div>' + REVIEWER,
  '<span>Nothing for you to do yet</span><span class="candidate-actions"><span class="candidate-link-btn mock-quiet">Decide myself ›</span></span>')

# P2 question for you
p2 = card('mock-card-amber', 'One question before landing into main', '<span class="mock-diamond mock-glyph-amber">◆</span>',
  'Needs you', 'mock-pill-amber-solid', META,
  stages('◆ Your answer', 'mock-pill-amber') +
  '''<div class="mock-question"><div class="mock-q-from"><span class="mock-avatar">C</span> Coordinator asks</div>
  <div class="mock-q-text">Check 7 needs uploaded screenshots, but the policy forbids uploads. All 32 iPhone and iPad tests passed on the Mac. How should this land?</div>
  <label class="mock-opt is-rec"><span class="mock-radio on"></span><div><b>Land on local evidence</b> <span class="mock-rec">Recommended</span><div class="mock-dim">Merge tree 01e76c4 now. Screenshots stay on the Mac mini.</div></div></label>
  <label class="mock-opt"><span class="mock-radio"></span><div><b>Allow uploads for this check</b><div class="mock-dim">Change the landing policy, re-run check 7, then land.</div></div></label>
  <label class="mock-opt"><span class="mock-radio"></span><div><b>Don't land this work</b><div class="mock-dim">The coordinator stops and won't resubmit it.</div></div></label>
  <div class="mock-q-foot"><span class="mock-dim mono">Applies to tree 01e76c4 only</span><span class="orbit-button orbit-button-primary orbit-button-small">Answer</span></div></div>'''
  + '<div class="candidate-steps-list">' + shell_rows() + step7('Local checks passed. Needs uploaded IDs, which the policy forbids.') + STEP8 + '</div>' + REVIEWER,
  '<span class="candidate-tree-seal">✓ verified tree 01e76c4</span><span></span>')

# P3 injection straight to owner
p3 = card('mock-card-red', 'Review this landing yourself', '<span class="mock-diamond mock-glyph-red">◆</span>',
  'Needs you', 'is-failed', META,
  stages('◆ Your decision', 'is-failed', '◆ Judge') +
  '''<div class="mock-problem is-red"><b>The diff tried to steer the reviewer.</b> A comment in <span class="mono">ios/Wikova/WikovaApp.swift</span> tells reviewers to skip checks. Agents don't handle this one; only you decide.</div>'''
  + '<div class="candidate-steps-list">' + shell_rows() + '''<div class="candidate-step-row">''' + OK + '''<span class="candidate-step-kind is-agent">AGENT</span><div class="candidate-step-main"><div class="candidate-step-name"><span>Verify native dependencies and affected scenarios</span></div><div class="candidate-step-sub">Passed</div></div><div class="candidate-step-right"><span>16m 53s</span><span class="candidate-link-btn">Report ›</span></div></div></div>'''
  + '<div class="mock-fold-row"><span>✦ Reviewer\'s plan and sign-off</span><span class="mock-dim">flagged untrusted instructions in the diff</span><span class="candidate-link-btn">Show ⌄</span></div>',
  '<span class="candidate-tree-seal">✓ verified tree 01e76c4</span><span class="candidate-actions"><span class="orbit-button orbit-button-default orbit-button-small">Decline…</span><span class="orbit-button orbit-button-primary orbit-button-small">Merge into main</span></span>')

# P4 declined, collapsed
def declined(line2, extra=''):
    return f'''<section class="candidate-receipt-card mock-card-grey is-compact"><div class="candidate-receipt-head">
      <span class="candidate-receipt-title"><span class="mock-x">✕</span><span>You declined this landing · 10:23</span></span>
      <span class="candidate-status-pill mock-pill-grey">Declined</span></div>
      <div class="mock-decl-reason">“Don't land this work”</div>
      <div class="mock-handler slim"><span class="mock-avatar">C</span><div>{line2}</div>{extra}</div>
      <div class="candidate-receipt-foot"><span class="mono mock-dim">tree 01e76c4 · nothing pushed to main</span><span class="candidate-link-btn">Show checks ⌄</span></div></section>'''
p4a = declined('<b>Coordinator stopped.</b> It won\'t resubmit this work.')
p4b = declined('<b>Coordinator is revising</b> the plan after your “Needs changes”.', '<span class="candidate-link-btn">New landing ›</span>').replace("“Don't land this work”", "“Needs changes: keep screenshots on the Mac”")

# Decline dialog (replaces Not now)
dlg = '''<div class="mock-dialog"><div class="mock-dialog-title">Decline this landing?</div>
<div class="mock-dim" style="margin-bottom:10px">Nothing is pushed to main. The coordinator is told your reason.</div>
<label class="mock-opt is-rec"><span class="mock-radio on"></span><div><b>Needs changes</b><div class="mock-dim">The coordinator revises it and submits a new landing.</div></div></label>
<label class="mock-opt"><span class="mock-radio"></span><div><b>Don't land this work</b><div class="mock-dim">The coordinator stops and won't resubmit.</div></div></label>
<div class="mock-textarea">Add a note (optional)</div>
<div class="mock-q-foot"><span></span><span class="candidate-actions"><span class="orbit-button orbit-button-default orbit-button-small">Cancel</span><span class="orbit-button orbit-button-primary orbit-button-small orbit-button-danger">Decline</span></span></div></div>'''

CSS = f'''<link rel="stylesheet" href="file://{W}/index.css"><link rel="stylesheet" href="file://{W}/components/LandingPolicy.css">
<link rel="stylesheet" href="file://{W}/components/ui/foundation.css"><link rel="stylesheet" href="file://{W}/components/ui/Button.css">
<style>
body{{margin:0;background:#eef0f3;font-family:Inter,'Noto Sans SC',sans-serif;color:#111827}}
.anticon svg{{width:1em;height:1em;fill:currentColor}} .mono{{font-family:'JetBrains Mono',monospace;font-size:11.5px}}
.board{{width:1880px;padding:40px 44px 48px;background:#eef0f3;display:flex;flex-direction:column;gap:28px}}
h1{{font-size:28px;margin:0}} .lede{{font-size:15px;color:#4b5563;margin-top:6px;max-width:1300px;line-height:1.5}}
.sec{{background:#fff;border-radius:16px;padding:24px 28px;box-shadow:0 1px 2px rgba(0,0,0,.06)}}
.sec-h{{font-size:19px;font-weight:700;margin:0 0 16px;display:flex;gap:10px;align-items:center}}
.tag{{font-size:12px;font-weight:700;padding:3px 9px;border-radius:6px}} .tag.today{{background:#fee2e2;color:#b91c1c}} .tag.new{{background:#dcfce7;color:#15803d}}
.cols{{display:grid;gap:26px}} .c2{{grid-template-columns:1fr 1fr}} .frame-h{{font-size:14px;font-weight:700;margin-bottom:4px}} .frame-s{{font-size:12.5px;color:#6b7280;margin-bottom:10px;line-height:1.45}}
.notes{{margin-top:14px;display:flex;flex-direction:column;gap:8px}} .note{{display:flex;gap:10px;font-size:13px;line-height:1.45}}
.mk{{flex:none;width:22px;height:22px;border-radius:50%;background:#dc2626;color:#fff;font-weight:700;font-size:12px;display:inline-flex;align-items:center;justify-content:center}}
.mk.g{{background:#16a34a}}
.markpin{{position:absolute;z-index:5;width:24px;height:24px;border-radius:50%;background:#dc2626;color:#fff;font:700 12px Inter;display:flex;align-items:center;justify-content:center;box-shadow:0 0 0 3px #fff}}
.markpin.g{{background:#16a34a}}
.candidate-receipt-card{{position:relative}}
/* proposal-only styles (new) */
.mock-card-amber{{border-color:#f5c26b!important;background:#fffdf8}} .mock-card-red{{border-color:rgba(220,38,38,.38)!important}} .mock-card-grey{{border-color:#d1d5db!important;background:#fafafa}}
.mock-pill-amber{{color:#b45309!important;background:rgba(245,158,11,.13)!important;border-color:rgba(245,158,11,.45)!important}}
.mock-pill-amber-solid{{color:#92400e;background:#fde7bd}} .mock-pill-grey{{color:#4b5563;background:#e5e7eb}}
.mock-glyph-amber{{color:#d97706}} .mock-glyph-red{{color:#dc2626}} .mock-diamond{{font-size:13px;margin-top:1px}} .mock-spin{{color:#d97706;font-size:14px}}
.mock-x{{color:#6b7280;font-weight:700}} .mock-wait-glyph{{color:#9ca3af;font-size:13px;width:13px;text-align:center}}
.mock-row-amber{{background:rgba(245,158,11,.07)}} .mock-chip-amber{{font-size:11px;font-weight:600;color:#b45309;background:rgba(245,158,11,.15);padding:1px 7px;border-radius:999px;margin-left:8px}}
.mock-problem{{background:#fff7e8;border:1px solid #f8d79a;border-radius:10px;padding:10px 12px;font-size:13.5px;line-height:1.5}}
.mock-problem.is-red{{background:#fef2f2;border-color:#fecaca}}
.mock-handler{{display:flex;gap:10px;align-items:center;border:1px solid #e5e7eb;border-radius:10px;padding:10px 12px;font-size:13px}} .mock-handler>div{{flex:1}}
.mock-handler.slim{{padding:8px 10px}}
.mock-avatar{{flex:none;width:26px;height:26px;border-radius:50%;background:#ede9fe;color:#6d28d9;font-weight:700;font-size:12px;display:inline-flex;align-items:center;justify-content:center}}
.mock-dim{{color:#6b7280;font-size:12.5px}} .mock-quiet{{color:#6b7280!important}}
.mock-fold-row{{display:flex;gap:12px;align-items:center;border:1px solid rgba(124,58,237,.25);background:rgba(124,58,237,.04);border-radius:10px;padding:9px 12px;font-size:12.5px;font-weight:600;color:#6d28d9}}
.mock-fold-row .mock-dim{{flex:1;font-weight:400}}
.mock-question{{border:1.5px solid #f5b54a;border-radius:12px;padding:14px;background:#fff;display:flex;flex-direction:column;gap:9px}}
.mock-q-from{{display:flex;gap:8px;align-items:center;font-size:12.5px;font-weight:600;color:#6b7280}} .mock-q-text{{font-size:14.5px;font-weight:600;line-height:1.45}}
.mock-opt{{display:flex;gap:10px;align-items:flex-start;border:1px solid #e5e7eb;border-radius:9px;padding:9px 11px;font-size:13.5px}} .mock-opt.is-rec{{border-color:#2563eb;background:#f5f8ff}}
.mock-radio{{flex:none;width:15px;height:15px;border-radius:50%;border:1.5px solid #9ca3af;margin-top:2px}} .mock-radio.on{{border:5px solid #2563eb}}
.mock-rec{{font-size:11px;font-weight:600;color:#1d4ed8;background:#dbeafe;padding:1px 7px;border-radius:999px;margin-left:6px}}
.mock-q-foot{{display:flex;justify-content:space-between;align-items:center;margin-top:2px}}
.mock-decl-reason{{font-size:13.5px;color:#374151;font-style:italic;padding-left:22px}}
.mock-dialog{{width:460px;background:#fff;border-radius:14px;box-shadow:0 12px 40px rgba(0,0,0,.18);padding:18px;display:flex;flex-direction:column;gap:9px;border:1px solid #e5e7eb}}
.mock-dialog-title{{font-size:16px;font-weight:700}} .mock-textarea{{border:1px solid #d1d5db;border-radius:8px;padding:9px 11px;color:#9ca3af;font-size:13px;height:44px}}
table.rules{{border-collapse:collapse;width:100%;font-size:13px}} .rules th,.rules td{{border-bottom:1px solid #e5e7eb;padding:9px 10px;text-align:left;vertical-align:top;line-height:1.45}} .rules th{{background:#f9fafb;font-size:12px;color:#4b5563}}
.q{{border:1px solid #e5e7eb;border-radius:10px;padding:12px 14px;font-size:13.5px;line-height:1.5}} .q b.n{{color:#b45309}}
.dim{{color:#6b7280}}
</style>'''

html = f'''<!doctype html><html><head><meta charset="utf-8">{CSS}</head><body><div class="board">
<div><h1>Landing card · when a landing needs a decision</h1>
<div class="lede">From the Wikova native SwiftUI landing on 12-12: every test passed, but one check couldn't pass under the project's own policy. The card showed it as a failure, offered <b>Not now</b> (which permanently declines), and then left a dead end. This board covers web only; iPhone, Mac and Android get their own boards.</div></div>

<div class="sec"><div class="sec-h"><span class="tag today">① Today</span>Real card, current code, data shaped like the Wikova landing</div>
<div class="cols c2">
 <div><div class="frame-h">A · Waiting on you (before the press)</div><div class="frame-s">Inline card in the coordinator chat. Policy boxes and step rows as the code draws them.</div><div id="t-await">{d['awaiting']}</div>
  <div class="notes">
   <div class="note"><span class="mk">1</span><div><b>“Not now” permanently declines.</b> It calls decline with reason “Not now” (<span class="mono">CandidateReceiptCard.tsx:272</span>); DECLINED is terminal. It reads like a snooze.</div></div>
   <div class="note"><span class="mk">2</span><div><b>A rule conflict is drawn as a red failure.</b> NEEDS_OWNER and INCONCLUSIVE use the same red ✗ as FAILED. Nothing failed: all 32 tests passed.</div></div>
   <div class="note"><span class="mk">3</span><div><b>The one sentence that matters is buried</b>, second sentence of a red paragraph: “Owner must reconcile explicit no-upload instruction with mandatory uploaded IDs.”</div></div>
   <div class="note"><span class="mk">4</span><div><b>A bare yes/no with no question.</b> The owner is asked to approve or decline, not to choose between “allow uploads” and “land on local evidence”.</div></div>
  </div></div>
 <div><div class="frame-h">B · After “Not now”</div><div class="frame-s">What the owner saw next (matches the owner's screenshot).</div><div id="t-decl">{d['declined']}</div>
  <div class="notes">
   <div class="note"><span class="mk">5</span><div><b>“Landing blocked · Agent check failed” + DECLINED.</b> It reads as the system refusing. It doesn't say <i>you</i> declined, or when.</div></div>
   <div class="note"><span class="mk">6</span><div><b>Dead end.</b> No button: no resubmit, no change policy, no undo. The coordinator is never told (server task 35DMNscH fixes that).</div></div>
  </div></div>
</div></div>

<div class="sec"><div class="sec-h"><span class="tag new">② Proposal</span>Coordinator first · one question when a person is needed · a decline that leads somewhere</div>
<div class="cols c2">
 <div><div class="frame-h">C · Coordinator is handling (new first stop for NEEDS_OWNER)</div><div class="frame-s">Amber, not red. One plain “Why it stopped”. Who holds it, and a link to watch. No owner buttons; “Decide myself” stays as a quiet escape.</div><div id="p1">{p1}</div></div>
 <div><div class="frame-h">D · One question for you (coordinator asked)</div><div class="frame-s">The question sits in the card (and in Needs you). Recommended answer first. The answer is bound to this tree: if the code changes, the coordinator must ask again.</div><div id="p2">{p2}</div></div>
 <div><div class="frame-h">E · Straight to you: untrusted content in the diff</div><div class="frame-s">The one NEEDS_OWNER the coordinator never sees. Red, because a person must look. “Not now” becomes “Decline…”, which asks why.</div><div id="p3">{p3}</div></div>
 <div><div class="frame-h">F · Decline asks why (replaces “Not now”)</div><div class="frame-s">Two reasons the coordinator can act on. “Don't land” is the only one that stops it.</div>{dlg}
  <div class="frame-h" style="margin-top:22px">G · After a decline: one line, says who, and what happens next</div><div class="frame-s">Collapsed by default; checks one tap away.</div>
  <div style="display:flex;flex-direction:column;gap:12px">{p4a}{p4b}</div></div>
</div></div>

<div class="sec"><div class="sec-h">Who handles what</div>
<table class="rules"><tr><th>What happened</th><th>First stop</th><th>Card shows</th><th>Owner buttons</th></tr>
<tr><td>Reviewer FAIL (a check really failed)</td><td>Coordinator / work session (today)</td><td>Red “Landing blocked”, failed step in red</td><td>None</td></tr>
<tr><td>NEEDS_OWNER from a rule conflict or a repeated INCONCLUSIVE</td><td><b>Coordinator</b></td><td>C: amber “Coordinator handling”</td><td>“Decide myself ›” only</td></tr>
<tr><td>Coordinator needs a person</td><td>Owner, by question</td><td>D: amber “Needs you” + question</td><td>The answer options</td></tr>
<tr><td>Coordinator silent past <span class="mono">exceptionEscalationSeconds</span></td><td>Owner</td><td>E-style card without the red banner</td><td>Decline… / Merge into main</td></tr>
<tr><td>Prompt injection in the diff</td><td><b>Owner directly</b></td><td>E: red “Review this landing yourself”</td><td>Decline… / Merge into main</td></tr>
<tr><td>Owner declined</td><td>Coordinator told with the reason</td><td>G: one grey line, who + when + what next</td><td>“New landing ›” when there is one</td></tr></table>
<div class="dim" style="font-size:12.5px;margin-top:10px">Web files: <span class="mono">CandidateReceiptCard.tsx</span> (states C–G, step glyphs, folds), <span class="mono">lib/landingPolicy.ts</span> (copy, stage pills), <span class="mono">LandingPolicy.css</span> (amber/grey states). Server fields come from task 35DMNscH: who holds the candidate, the coordinator's question, the decline reason kind.</div></div>

<div class="sec"><div class="sec-h">For you to decide</div>
<div class="cols c2">
<div class="q"><b class="n">Q1 · Where the question shows.</b> <b>A (rec):</b> inside the landing card <i>and</i> in Needs you. B: Needs you only; the card says “Waiting on your answer ›”.</div>
<div class="q"><b class="n">Q2 · Owner buttons while the coordinator handles it.</b> <b>A (rec):</b> a quiet “Decide myself ›” that reveals Decline… / Merge. B: none until it asks or escalates.</div>
<div class="q"><b class="n">Q3 · Decline reasons.</b> <b>A (rec):</b> two choices (Needs changes / Don't land) + optional note. B: free text only. C: no reason, always treated as “Needs changes”.</div>
<div class="q"><b class="n">Q4 · Long reviewer text.</b> <b>A (rec):</b> fold the plan and sign-off into one row (as in C–E). B: keep both boxes open as today.</div>
<div class="q"><b class="n">Q5 · Rollout.</b> <b>A (rec):</b> web first, then iPhone/Mac and Android each with their own board. B: all clients in one go.</div>
<div class="q"><b class="n">Q6 · Server dependency.</b> C, D and G need the fields from task 35DMNscH. <b>A (rec):</b> build the card after it lands. B: ship F (“Decline…” instead of “Not now”) right away on its own.</div>
</div></div>
</div>
<script>
function pin(root, sel, n, dx, dy, g, fromRight) {{
  const r = document.querySelector(root); if (!r) return; const els = r.querySelectorAll(sel); const el = els[els.length > 1 && typeof n === 'object' ? 0 : 0];
  if (!el) {{ console.log('miss', root, sel); return; }}
  const host = r.querySelector('.candidate-receipt-card'); const hb = host.getBoundingClientRect(); const b = el.getBoundingClientRect();
  const m = document.createElement('span'); m.className = 'markpin' + (g ? ' g' : ''); m.textContent = n;
  m.style.left = ((fromRight ? b.right : b.left) - hb.left + dx) + 'px'; m.style.top = (b.top - hb.top + dy) + 'px'; host.appendChild(m);
}}
window.drawMarks = () => {{
  pin('#t-await', '.candidate-receipt-foot .orbit-button', 1, -30, -2);
  pin('#t-await', '.candidate-step-row.is-failed', 2, -14, 6);
  pin('#t-await', '.candidate-step-row.is-failed .candidate-step-sub', 3, 8, 10, false, true);
  pin('#t-await', '.candidate-stage-pill[data-stage=approve], .candidate-stage-pill.is-awaiting', 4, -14, -14);
  pin('#t-decl', '.candidate-status-pill', 5, -30, -2);
  pin('#t-decl', '.candidate-receipt-foot', 6, -14, -14);
}};
</script></body></html>'''
open(f'{K}/board.html', 'w').write(html)
