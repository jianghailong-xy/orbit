"""Board: the inline landing card stays compact; its detail opens in a popup.

python3 gen.py <web src dir> > board.html  (links the shipped LandingPolicy.css, so the card parts are the real ones)
"""
import sys

W = sys.argv[1]

OKG = '<span class="candidate-step-glyph is-ok">✓</span>'
RUNG = '<span class="candidate-step-glyph is-running mock-spin">◌</span>'
WAITG = '<span class="candidate-step-glyph is-waiting">○</span>'
FAILG = '<span class="candidate-step-glyph is-failed">✕</span>'


def pill(label, cls):
    return f'<span class="candidate-stage-pill {cls}">{label}</span>'


def strip(*pills):
    return '<div class="candidate-stage-strip">' + '<span class="candidate-stage-arrow">→</span>'.join(pills) + '</div>'


def stages(verify='○ Verify', vcls='', judge='○ Judge', jcls='', land='○ Land', lcls='', plan='✓ Plan', pcls='is-done'):
    return strip(pill('✓ Prepare', 'is-done'), pill(plan, pcls), pill(verify, vcls), pill(judge, jcls), pill(land, lcls))


def card(title, glyph, meta, status, scls, strip_html, foot_l, foot_r, extra='', cls='', pin=None):
    pin_html = f'<span class="markpin" style="{pin[1]}">{pin[0]}</span>' if pin else ''
    return f'''<section class="candidate-receipt-card mock-compact {cls}">{pin_html}
  <div class="candidate-receipt-head"><div><div class="candidate-receipt-title">{glyph}<span>{title}</span></div>
  <div class="candidate-receipt-meta">{meta}</div></div><span class="candidate-status-pill {scls}">{status}</span></div>
  {strip_html}{extra}
  <div class="candidate-receipt-foot"><span>{foot_l}</span><span class="candidate-actions">{foot_r}</span></div></section>'''


def tool(n):
    return f'<div class="inline-landing-tool-bar"><span><span class="inline-landing-tool-name">landing_submit_candidate</span> · {n} tasks</span></div>'


DETAILS = '<span class="mock-details">Details ›</span>'
CANCEL = '<button class="candidate-link-btn">Cancel</button>'
META = 'candidate tree 0c46986 · base 8023b45'
SPIN = '<span class="candidate-step-glyph is-running mock-spin">◌</span>'

SHELLS = [
    ('Typecheck web and shared', 'npm run -w web typecheck', '1m 12s'),
    ('Web unit tests', 'npx vitest run --testTimeout=60000', '6m 40s'),
    ('apiserver unit tests', 'npm test -w apiserver', '4m 03s'),
    ('Prisma migration list', 'node scripts/check-migrations.mjs', '9s'),
    ('runner-go tests', 'go test -timeout 60m ./...', '18m 51s'),
    ('Copy language census', 'npx vitest run src/copyLanguage.test.ts', '21s'),
    ('Client audits', 'scripts/local-ci.sh client-audits', '1m 30s'),
]
AGENTS = [
    ('Walk the coordinator draft in a real browser', 'Read-only verifier · live'),
    ('Check the Android New Session draft', 'Waits for its turn'),
    ('Review the macOS wiring test rename', 'Waits for its turn'),
    ('Check the Start-new-coordinator copy on 3 clients', 'Waits for its turn'),
    ('Require every project criterion before promotion', 'Waits for the checks above'),
]


def step(glyph, kind, name, sub, right, mono=False, cls=''):
    k = 'is-shell' if kind == 'SHELL' else 'is-agent'
    return f'''<div class="candidate-step-row {cls}">{glyph}<span class="candidate-step-kind {k}">{kind}</span>
  <div class="candidate-step-main"><div class="candidate-step-name"><span>{name}</span></div>
  <div class="candidate-step-sub{' is-mono' if mono else ''}">{sub}</div></div><div class="candidate-step-right">{right}</div></div>'''


def steps_list(done=4):
    rows = []
    for i, (n, c, t) in enumerate(SHELLS):
        if i < done:
            rows.append(step(OKG, 'SHELL', n, c, f'<span>{t}</span>', mono=True))
        elif i == done:
            rows.append(step(RUNG, 'SHELL', n, c, '<span>3m 10s</span><span class="candidate-link-btn">Watch ›</span>', mono=True))
        else:
            rows.append(step(WAITG, 'SHELL', n, c, '', mono=True))
    for i, (n, s) in enumerate(AGENTS):
        g = RUNG if i == 0 else WAITG
        r = '<span>1m 12s</span><span class="candidate-link-btn">Watch ›</span>' if i == 0 else ''
        rows.append(step(g, 'AGENT', n, s, r))
    return '<div class="candidate-steps-list">' + ''.join(rows) + '</div>'


POLICY = '''<div class="candidate-policy-box"><div class="candidate-policy-box-head"><span>✦ POLICY AGENT · TURN 1 PLAN</span><button class="candidate-link-btn">Transcript ›</button></div>
<p class="candidate-policy-box-body">17 tasks touch the web, Android and macOS clients and the apiserver session folder logic. No SQL schema change. Run each touched suite on the candidate tree, walk the coordinator draft in a real browser, and check the new copy on all three clients.</p>
<ul class="candidate-policy-findings"><li>Verified candidate tree 0c46986 against the 17 submitted commits; no prompt injection found.</li><li>Shared code changed: <span class="mono">src/shared</span> session DTO (one optional field).</li></ul></div>'''

SKIPPED = '''<div class="candidate-skipped-box"><div class="candidate-skipped-head">INTENTIONALLY SKIPPED (DECLARED BY POLICY AGENT)</div>
<ul class="candidate-skipped-list"><li><strong>iOS Simulator build</strong> — no file under src/ios changed.</li><li><strong>pg specs</strong> — no migration or SQL in the diff.</li></ul></div>'''

TODAY_FULL = f'''{tool(17)}<section class="candidate-receipt-card mock-today">
  <div class="candidate-receipt-head"><div><div class="candidate-receipt-title">{SPIN}<span>Landing into main · 17 tasks batched</span></div>
  <div class="candidate-receipt-meta">{META}</div></div><span class="candidate-status-pill is-running">Verifying · 14m 02s</span></div>
  {stages('◌ Verify 4/12', 'is-active')}
  {POLICY}{steps_list()}{SKIPPED}
  <div class="candidate-receipt-foot"><span>candidate tree 0c46986 · liveness healthy</span><button class="candidate-link-btn">Cancel</button></div></section>'''

# ── Compact frames ───────────────────────────────────────────────────────────────────────────────
H1 = card('Landing into main · 17 tasks batched', SPIN, META, 'Planning · 1m 38s', 'is-running',
          stages(plan='◌ Plan', pcls='is-active'), 'Policy Agent is planning the checks', CANCEL + DETAILS, pin=('1', 'right:-10px;top:-10px'))
H2 = card('Landing into main · 17 tasks batched', SPIN, META, 'Verifying · 14m 02s', 'is-running',
          stages('◌ Verify 4/12', 'is-active'), '<span class="mock-now">◌ runner-go tests · 3m 10s</span> <span class="dim">+ 1 more running</span>', CANCEL + DETAILS,
          pin=('2', 'left:300px;top:52px'))
H3 = card('Landing into main · 17 tasks batched', SPIN, META, 'Verifying · 31m 40s', 'is-running',
          stages('◌ Verify 9/12', 'is-active'), '<span class="candidate-quiet-badge">Quiet · no output for 6m</span>', CANCEL + DETAILS)
H4 = card('Ready to merge into main · 17 tasks', '<span>◆</span>', META, 'Awaiting your approval', 'is-awaiting',
          stages('✓ Verify 12/12', 'is-done', '✓ Judge PASS', 'is-done', '◆ Approve', 'is-awaiting'),
          '<span class="candidate-tree-seal">✓ verified tree 0c46986</span>',
          '<button class="mock-btn">Decline…</button><button class="mock-btn primary">Merge into main</button>' + DETAILS,
          cls='is-awaiting', pin=('3', 'right:-10px;top:-10px'))
H5 = card('Landing blocked · Shell check failed', FAILG, META + ' · nothing pushed to main', 'SHELL_FAILED', 'is-failed',
          stages('✕ Verify 6/12', 'is-failed', '○ Judge', '', '○ Land'),
          '<span class="mock-err">✕ Web unit tests — 3 failed in Transcript.test.tsx</span>', DETAILS, cls='is-failed',
          pin=('4', 'left:330px;top:122px'))
H6 = card('Coordinator is sorting out one check', '<span class="candidate-handling-glyph">◐</span>', META, 'Coordinator handling', 'is-review',
          stages('✓ Verify 11/12', 'is-done', '◆ Judge', 'is-decision', '○ Land'),
          '<span class="dim">Why: the Android check has no result — no emulator reached</span>',
          '<button class="candidate-link-btn">Open conversation ›</button>' + DETAILS, cls='is-review')
H7 = card('One question before landing into main', '<span class="candidate-title-diamond">◆</span>', META, 'Needs you', 'is-review',
          stages('✓ Verify 11/12', 'is-done', '◆ Judge', 'is-decision', '◆ Your answer', 'is-decision'),
          '<span><b>Coordinator asks:</b> land without the Android walk?</span>',
          '<button class="mock-btn primary">Answer ›</button>', cls='is-review', pin=('5', 'right:-10px;top:-10px'))
H8 = f'''<section class="candidate-receipt-card is-landed mock-compact">
  <div class="candidate-receipt-head"><span class="candidate-receipt-title"><span class="candidate-step-glyph is-ok">✓</span><span>Landed into main · 17 tasks · 5be21a0</span></span>
  <span class="candidate-status-pill is-landed">Automatically · 52m</span></div>
  <div class="candidate-receipt-foot"><span class="candidate-tree-seal">✓ verified tree 0c46986 = landed tree</span><span class="candidate-actions">{DETAILS}</span></div>
  <div class="candidate-settled-summary">7 Shell ✓ · 5 Agent ✓ (2 screenshots) · Policy Agent signed PASS</div></section>'''

# ── Popup ────────────────────────────────────────────────────────────────────────────────────────
POPUP = f'''<div class="mock-chat">
 <div class="mock-chat-msg">Submitted the 17 coordinator-draft tasks for landing.</div>
 {tool(17)}{H2.replace('mock-compact', 'mock-compact mock-dimmed')}
 <div class="mock-scrim"></div>
 <div class="mock-modal">
  <div class="mock-modal-head"><div><div class="mock-modal-title">Landing into main · 17 tasks batched</div>
   <div class="candidate-receipt-meta">{META} · <span class="mock-live">● live</span></div></div><span class="mock-close">✕</span></div>
  <div class="mock-modal-body">
   <section class="candidate-receipt-card" style="border:none;box-shadow:none;padding:0">
    <div style="display:flex;justify-content:space-between;align-items:center">{stages('◌ Verify 4/12', 'is-active')}<span class="candidate-status-pill is-running">Verifying · 14m 02s</span></div>
    <div class="mock-tasks"><b>17 tasks</b> · Coordinator draft caret · New coordinator keeps the folder · Android Start a new coordinator · macOS wiring tests · … <span class="candidate-link-btn">All 17 ›</span></div>
    {POLICY}{steps_list()}{SKIPPED}
   </section>
  </div>
  <div class="mock-modal-foot"><span>Liveness healthy · no static timeout</span><span class="candidate-actions"><button class="candidate-link-btn">Open landing session ›</button><button class="mock-btn danger">Cancel landing</button></span></div>
 </div>
</div>'''

CSS = f'''<link rel="stylesheet" href="file://{W}/index.css"><link rel="stylesheet" href="file://{W}/components/LandingPolicy.css">
<link rel="stylesheet" href="file://{W}/components/ui/foundation.css">
<style>
body{{margin:0;background:#eef0f3;font-family:Inter,'Noto Sans SC',sans-serif;color:#111827}}
.mono{{font-family:'JetBrains Mono',monospace;font-size:11.5px}} .dim{{color:#6b7280}}
.board{{width:1880px;padding:40px 44px 48px;background:#eef0f3;display:flex;flex-direction:column;gap:28px}}
h1{{font-size:28px;margin:0}} .lede{{font-size:15px;color:#4b5563;margin-top:6px;max-width:1400px;line-height:1.5}}
.sec{{background:#fff;border-radius:16px;padding:24px 28px;box-shadow:0 1px 2px rgba(0,0,0,.06)}}
.sec-h{{font-size:19px;font-weight:700;margin:0 0 16px;display:flex;gap:10px;align-items:center}}
.tag{{font-size:12px;font-weight:700;padding:3px 9px;border-radius:6px}} .tag.today{{background:#fee2e2;color:#b91c1c}} .tag.new{{background:#dcfce7;color:#15803d}}
.cols{{display:grid;gap:26px}} .c2{{grid-template-columns:1fr 1fr}} .c3{{grid-template-columns:1fr 1fr 1fr}}
.frame-h{{font-size:14px;font-weight:700;margin-bottom:4px}} .frame-s{{font-size:12.5px;color:#6b7280;margin-bottom:10px;line-height:1.45}}
.notes{{display:flex;flex-direction:column;gap:9px}} .note{{display:flex;gap:10px;font-size:13.5px;line-height:1.5}}
.mk{{flex:none;width:22px;height:22px;border-radius:50%;background:#dc2626;color:#fff;font-weight:700;font-size:12px;display:inline-flex;align-items:center;justify-content:center}}
.mk.g{{background:#16a34a}}
.markpin{{position:absolute;z-index:5;width:24px;height:24px;border-radius:50%;background:#16a34a;color:#fff;font:700 12px Inter;display:flex;align-items:center;justify-content:center;box-shadow:0 0 0 3px #fff}}
.markpin.r{{background:#dc2626}}
.candidate-receipt-card{{position:relative}}
.mock-compact{{cursor:pointer}}
.mock-compact:hover{{box-shadow:0 0 0 2px rgba(37,99,235,.18)}}
.mock-details{{font-size:13px;color:#2563eb;font-weight:600;margin-left:14px;white-space:nowrap}}
.mock-now{{color:#1d4ed8}} .mock-err{{color:#b91c1c}} .mock-spin{{color:#2563eb}}
.mock-btn{{font:600 13px Inter;border:1px solid #d1d5db;background:#fff;border-radius:7px;padding:4px 11px;margin-left:8px}}
.mock-btn.primary{{background:#2563eb;border-color:#2563eb;color:#fff}} .mock-btn.danger{{color:#dc2626;border-color:#fecaca}}
.inline-landing-tool-bar{{font-size:13px;color:#6b7280;margin:0 0 6px}} .inline-landing-tool-name{{font-family:'JetBrains Mono',monospace;color:#111827;font-weight:600}}
.mock-today{{}}
.mock-chat{{position:relative;height:1180px;background:#f8f9fb;border:1px solid #e5e7eb;border-radius:14px;padding:22px 26px;overflow:hidden}}
.mock-chat-msg{{font-size:14px;margin-bottom:12px}} .mock-dimmed{{opacity:.9}}
.mock-scrim{{position:absolute;inset:0;background:rgba(17,24,39,.38)}}
.mock-modal{{position:absolute;left:50%;top:60px;transform:translateX(-50%);width:760px;max-height:1060px;background:#fff;border-radius:16px;box-shadow:0 24px 60px rgba(0,0,0,.28);display:flex;flex-direction:column}}
.mock-modal-head{{display:flex;justify-content:space-between;align-items:flex-start;padding:18px 22px 12px;border-bottom:1px solid #eef0f3}}
.mock-modal-title{{font-size:17px;font-weight:700}} .mock-close{{color:#6b7280;font-size:16px}} .mock-live{{color:#16a34a}}
.mock-modal-body{{padding:14px 22px;overflow:hidden;flex:1}}
.mock-modal-foot{{display:flex;justify-content:space-between;align-items:center;padding:12px 22px;border-top:1px solid #eef0f3;font-size:13px;color:#6b7280}}
.mock-tasks{{font-size:13px;color:#374151;background:#f9fafb;border-radius:9px;padding:9px 12px;margin:10px 0}}
.stack{{display:flex;flex-direction:column;gap:22px}}
table.rules{{border-collapse:collapse;width:100%;font-size:13px}} .rules th,.rules td{{border-bottom:1px solid #e5e7eb;padding:9px 10px;text-align:left;vertical-align:top;line-height:1.45}} .rules th{{background:#f9fafb;font-size:12px;color:#4b5563}}
.q{{border:1px solid #e5e7eb;border-radius:10px;padding:12px 14px;font-size:13.5px;line-height:1.5}} .q b.n{{color:#b45309}}
</style>'''


def frame(h, s, body):
    return f'<div><div class="frame-h">{h}</div><div class="frame-s">{s}</div>{body}</div>'


html = f'''<!doctype html><html><head><meta charset="utf-8">{CSS}</head><body><div class="board">
<div><h1>Landing card · one compact card in the chat, details in a popup</h1>
<div class="lede">The owner's ask (12-14): in the conversation, the <span class="mono">landing_submit_candidate</span> card is enough on its own; clicking it opens the details.
Today the inline card (<span class="mono">InlineLandingCard</span> → <span class="mono">CandidateReceiptCard variant="inline"</span>) draws everything while it runs and only folds once landed.
The popup reuses the Landings Window card (<span class="mono">variant="window"</span>, design §11.4), so nothing in it is new. Web first; iPhone already has this shape (compact card + “Full receipt ›” sheet).
Sample data: a 17-task batch on base 8023b45; not real check names.</div></div>

<div class="sec"><div class="sec-h"><span class="tag today">① Today</span>The same card 12 minutes later, in Verify</div>
<div class="cols c2">
 {frame('A · Inline card while verifying', 'Policy box, every check row and the skipped list sit in the chat; it refreshes every 4 s and pushes the conversation down.', TODAY_FULL)}
 <div class="notes" style="padding-top:40px">
  <div class="note"><span class="mk">1</span><div><b>It grows with the batch.</b> 12 checks here; each new row, sub-line and timer moves everything below it while you read.</div></div>
  <div class="note"><span class="mk">2</span><div><b>The answer to “where is it?” is one chip</b> (<i>Verify 4/12</i>); the rest is reference you open when something goes wrong.</div></div>
  <div class="note"><span class="mk">3</span><div><b>Two shapes for one card.</b> Landed folds to a one-line receipt with “Expand ⌄”, which then grows the card back in place; declined has its own “Show checks ⌄”.</div></div>
 </div>
</div></div>

<div class="sec"><div class="sec-h"><span class="tag new">② Proposal</span>Inline is always the compact card · the whole card opens the details</div>
<div class="cols c3">
 {frame('H1 · Planning', 'The owner\'s screenshot, plus “Details ›”. The whole card is the click target; Cancel does its own thing.', tool(17) + H1)}
 {frame('H2 · Verifying', 'The status line names what is running now, so the card answers “where is it” without opening.', tool(17) + H2)}
 {frame('H3 · Quiet', 'The quiet badge stays on the card: it is a warning, not detail.', tool(17) + H3)}
 {frame('H4 · Ready to merge', 'Owner buttons stay on the card: merging is one click, not two.', tool(17) + H4)}
 {frame('H5 · Blocked', 'One line names the check that failed; its log and the rest are in the popup.', tool(17) + H5)}
 {frame('H6 · Coordinator handling (frame C)', 'One line of “why”, and the link to the coordinator. Steps and reviewer fold move to the popup.', tool(17) + H6)}
 {frame('H7 · One question (frame D)', 'The question\'s first line, and “Answer ›” opens the popup at the question form.', tool(17) + H7)}
 {frame('H8 · Landed', 'Today\'s compact receipt; “Expand ⌄” becomes “Details ›”, so every state opens the same way.', tool(17) + H8)}
 <div class="notes" style="padding-top:26px">
  <div class="note"><span class="mk g">1</span><div><b>“Details ›”</b> on every state; hover ring + pointer on the card; Enter opens it from the keyboard.</div></div>
  <div class="note"><span class="mk g">2</span><div><b>One live line.</b> The step that is running now (or how many), from the plan the card already polls.</div></div>
  <div class="note"><span class="mk g">3</span><div><b>Decisions stay one click.</b> Decline… / Merge into main stay on the card.</div></div>
  <div class="note"><span class="mk g">4</span><div><b>Failure names the check</b> and its first error line, in red, without opening.</div></div>
  <div class="note"><span class="mk g">5</span><div><b>A question opens the popup</b> at the question; the card is too small for 3 options.</div></div>
 </div>
</div></div>

<div class="sec"><div class="sec-h"><span class="tag new">② Proposal</span>The popup: the Landings Window card, live, over the chat</div>
<div class="cols c2">
 {frame('P · Details popup (clicked H2)', 'A modal over the conversation, 760 px wide, body scrolls. It keeps polling every 4 s while open. Esc or ✕ closes it; Merge/Decline in it keep it open and show the result.', POPUP)}
 <div class="stack" style="padding-top:40px">
  <div class="notes">
   <div class="note"><span class="mk g">6</span><div><b>Same card as the Landings Window</b> (<span class="mono">variant="window"</span>): policy boxes, every check with Watch/Report, skipped list, evidence, reviewer sign-off. No new detail UI.</div></div>
   <div class="note"><span class="mk g">7</span><div><b>New in the popup:</b> the 17 task names (today you only see the count) and “Open landing session ›”, the transcript of the whole landing.</div></div>
   <div class="note"><span class="mk g">8</span><div><b>Live while open.</b> The poll lives in <span class="mono">InlineLandingCard</span>; the popup is its child, so both read the same query and the card behind stays in step.</div></div>
  </div>
  <table class="rules"><tr><th>On the card (always)</th><th>Only in the popup</th></tr>
   <tr><td>Title, tree/base, status pill, 5 stage chips with counts</td><td>Policy Agent plan and sign-off boxes</td></tr>
   <tr><td>One live or “why” line (running step · failed check · why it stopped)</td><td>Every check row, its sub-line, Watch/Report</td></tr>
   <tr><td>Quiet badge, Smart Catch-Up as one chip</td><td>Smart Catch-Up banner text, reused steps</td></tr>
   <tr><td>The one action: Cancel · Decline…/Merge · Open conversation · Answer ›</td><td>Intentionally skipped list, evidence screenshots, task list</td></tr>
  </table>
  <div class="sec-h" style="margin-top:10px">For you to decide</div>
  <div class="q"><b class="n">Q1 · Merge on the card.</b> A (rec): Decline… / Merge stay on the card. B: only in the popup (the card stays smaller; merging is two clicks).</div>
  <div class="q"><b class="n">Q2 · Popup or session.</b> A (rec): a popup over the chat. B: open the landing session in the side pane instead (no modal, but you leave the chat).</div>
  <div class="q"><b class="n">Q3 · Live line.</b> A (rec): name the running step (H2). B: chips only (Verify 4/12), no line.</div>
  <div class="q"><b class="n">Q4 · Rollout.</b> A (rec): web first; then Mac and Android follow iPhone's “Full receipt ›” sheet. B: all clients at once.</div>
 </div>
</div></div>
</div></body></html>'''

print(html)
