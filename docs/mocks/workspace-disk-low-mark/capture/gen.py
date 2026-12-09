# Writes ../board.html. Run from this directory: python3 gen.py && node render.mjs
FOLDER = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M3 7.5V18a1.5 1.5 0 0 0 1.5 1.5h15A1.5 1.5 0 0 0 21 18V9a1.5 1.5 0 0 0-1.5-1.5h-7.2L10.4 5.2a1.5 1.5 0 0 0-1.1-.5H4.5A1.5 1.5 0 0 0 3 6.2z"/></svg>'
CLOCK = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="#a3a6ad" stroke-width="1.6" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>'
SPIN = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="#8a8d93" stroke-width="2.4" stroke-linecap="round"><path d="M12 3a9 9 0 1 1-9 9"/></svg>'
# SF Symbol stand-in for externaldrive.fill.badge.exclamationmark: a filled amber circle with "!"
BADGE = '<span class="badge"><svg viewBox="0 0 16 16" width="13" height="13"><circle cx="8" cy="8" r="7" fill="#e8890c"/><rect x="7.1" y="3.6" width="1.8" height="5.6" rx=".9" fill="#fff"/><circle cx="8" cy="11.6" r="1.05" fill="#fff"/></svg></span>'
OFFLINE = '<span class="badge grey">&#x2298;</span>'

def ws(name, key, trail='', badge='', sel=False):
    cls = 'ws sel' if sel else 'ws'
    trail = trail or f'<span class="key">&#8984;{key}</span>'
    return f'<div class="{cls}"><span class="ic">{FOLDER}{badge}</span><span class="nm">{name}</span><span class="tr">{trail}</span></div>'

def amber_count(n): return f'<span class="count">{n}</span>'
def word(w): return f'<span class="word">{w}</span>'

def sidebar(title, ws05, tag='', note=''):
    rows = (ws('orbit-ws03', 3) + ws('orbit-ws04', 4, SPIN) + ws05 + ws('orbit-prod', 6))
    return (f'<div class="frame"><div class="ft">{title}{tag}</div><div class="side"><div class="hd">Workspaces <span>18</span></div>'
            f'{rows}</div><div class="fn">{note}</div></div>')

def srow(title, line, ago, amber=False):
    lc = 'ln amber' if amber else 'ln'
    return f'<div class="sr"><span class="si">{CLOCK}</span><div class="sb"><div class="st"><span>{title}</span><span class="ago">{ago}</span></div><div class="{lc}">{line}</div></div></div>'

def sessions(title, amber, tag='', note=''):
    rows = (srow("Task: iOS/macOS: show a session's running tas…", 'Low disk space', '9h ago', amber)
            + srow('Task: Apple composer: @ picks a recent sessio…', 'Low disk space', '9h ago', amber)
            + srow('Task: iOS/macOS: Complete asks first when th…', 'Low disk space', '12h ago', amber))
    return (f'<div class="frame wide"><div class="ft">{title}{tag}</div><div class="list"><div class="grp">Working</div>{rows}</div>'
            f'<div class="fn">{note}</div></div>')

REC = '<span class="rec">recommended</span>'
held = '<b>orbit-ws05</b> has 4 sessions held by Keep Free; ⌘ is held, so idle rows show their shortcut.'

html = f'''<!doctype html><html><head><meta charset="utf-8"><style>
body{{margin:0;background:#eceef1;font-family:Inter,-apple-system,sans-serif}}
.board{{width:1640px;padding:40px;background:#f6f7f9;color:#1f2329}}
h1{{font-size:26px;margin:0 0 8px}} .sub{{color:#5b616b;font-size:15px;line-height:1.6;margin-bottom:26px;max-width:1500px}}
h2{{font-size:18px;margin:8px 0 12px}}
.row{{display:flex;gap:20px;margin-bottom:28px;align-items:stretch}}
.frame{{background:#fff;border:1px solid #dee0e3;border-radius:12px;padding:14px;width:360px;display:flex;flex-direction:column}}
.frame.wide{{width:560px}}
.ft{{font-size:15px;font-weight:600;margin:2px 2px 10px}}
.fn{{font-size:13px;color:#5b616b;line-height:1.55;margin:10px 2px 0}}
.rec{{display:inline-block;background:#e6f4ea;color:#1f7a3d;border-radius:4px;padding:0 6px;font-size:12px;margin-left:8px;font-weight:600}}
.no{{display:inline-block;background:#fdecea;color:#b42318;border-radius:4px;padding:0 6px;font-size:12px;margin-left:8px;font-weight:600}}
.side{{background:#f3f3f4;border-radius:10px;padding:10px 8px}}
.hd{{color:#6b6f76;font-weight:600;font-size:15px;padding:4px 10px 8px}} .hd span{{color:#9a9da3;font-weight:500;margin-left:6px}}
.ws{{display:flex;align-items:center;gap:12px;padding:8px 10px;border-radius:9px;font-size:16px}}
.ws.sel{{background:#e6edfd;color:#2b5fd9}}
.ic{{position:relative;display:inline-flex;width:24px;justify-content:center;color:#3a3d42}}
.badge{{position:absolute;right:-6px;bottom:-5px;background:#f3f3f4;border-radius:50%;padding:1px;display:inline-flex;line-height:0}}
.nm{{flex:1}} .tr{{display:inline-flex;align-items:center}}
.key{{color:#a3a6ad;font-size:14px}}
.count{{color:#c26a00;background:rgba(232,137,12,.15);border-radius:999px;padding:1px 8px;font-size:13px;font-weight:600}}
.word{{color:#c26a00;font-size:13px}}
.list{{background:#fff;border:1px solid #eceef1;border-radius:10px;padding:8px}}
.grp{{color:#9a9da3;font-weight:600;font-size:14px;padding:4px 8px 6px}}
.sr{{display:flex;gap:12px;padding:10px 8px;border-top:1px solid #f0f1f3}}
.si{{padding-top:9px}} .sb{{flex:1;min-width:0}}
.st{{display:flex;justify-content:space-between;gap:10px;font-size:15px}} .st span:first-child{{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}}
.ago{{color:#a3a6ad;white-space:nowrap}}
.ln{{color:#8a8d93;font-size:14px;margin-top:4px}} .ln.amber{{color:#c26a00}}
.notes{{background:#fff;border:1px solid #dee0e3;border-radius:12px;padding:18px 22px;font-size:14.5px;line-height:1.65;flex:1}}
.notes h3{{margin:0 0 8px;font-size:16px}} .notes ul{{margin:0;padding-left:20px}}
table{{border-collapse:collapse;font-size:14px;width:100%}} td,th{{border:1px solid #e5e6eb;padding:7px 10px;text-align:left;vertical-align:top}} th{{background:#f5f6f7}}
.good{{color:#1f7a3d}} .bad{{color:#b54708}}
</style></head><body><div class="board">
<h1>Low disk on a workspace: does anything say so before you open it?</h1>
<div class="sub">Today a session Keep Free holds is <b>Queued</b> (grey clock) with "Low disk space" as its second line, and its workspace row draws nothing:
the row only counts Needs you and spins for Running (board <code>session-display-three-states</code>). On 11-29 four orbit-ws05 sessions waited 9–12 h this way.
Free space is something only you can give, and the three-states board keeps <b>amber</b> for "you have to act". This board asks whether a held session should use it, and where.
Mac drawn; iOS, Android and web follow the same rule.</div>

<h2>1 · The workspace row</h2>
<div class="row">
{sidebar('A · Today', ws('orbit-ws05', 5, sel=True), note=held + ' Nothing tells you why.')}
{sidebar('B · Amber badge on the folder', ws('orbit-ws05', 5, badge=BADGE, sel=True), REC, 'The corner where the offline badge already sits. The trailing slot stays free for the count, the spinner or ⌘5. VoiceOver: "Low disk space".')}
{sidebar('C · Amber word in the trailing slot', ws('orbit-ws05', 5, word('Low disk'), sel=True), note='As a managed runner&#39;s "Asleep" is drawn. Loses to the Needs you count and the spinner, so a busy workspace would hide it.')}
{sidebar('D · Count held sessions as Needs you', ws('orbit-ws05', 5, amber_count(4), sel=True), '<span class="no">breaks a rule</span>', 'The count is the Needs you group, and these sessions are in Working; the three-states board says membership does not change.')}
</div>

<h2>2 · The held session rows (orbit-ws05 open)</h2>
<div class="row">
{sessions('S1 · Today: grey line', False, note='Reads as calm: grey is "a row nobody has to look at".')}
{sessions('S2 · The line turns amber', True, REC, 'As "Waiting for approval" is amber under the Needs you mark. Words, icon, state and group unchanged; only the line&#39;s colour says you have to act.')}
</div>

<div class="row">
<div class="notes"><h3>Comparison</h3>
<table><tr><th></th><th>A · today</th><th>B · badge</th><th>C · trailing word</th><th>D · count</th></tr>
<tr><td>Seen without opening the workspace</td><td class="bad">No</td><td class="good">Yes</td><td>Only when nothing runs and nothing needs you</td><td class="good">Yes</td></tr>
<tr><td>Says what is wrong</td><td>-</td><td>On hover and VoiceOver</td><td class="good">In words</td><td class="bad">No: reads as 4 questions to answer</td></tr>
<tr><td>Keeps the three-states rules</td><td class="good">Yes</td><td class="good">Yes: a machine fact on the machine's corner</td><td class="good">Yes</td><td class="bad">No: changes group membership</td></tr>
<tr><td>Fights other marks</td><td>-</td><td>Shares the corner with offline (offline wins: no disk reading then)</td><td class="bad">Yes: count and spinner win the slot</td><td>Adds to the real count</td></tr>
</table></div>
<div class="notes" style="max-width:520px"><h3>For you to decide</h3><ul>
<li><b>Workspace row: A / B / C / D</b> (recommended B).</li>
<li><b>Session rows: S1 / S2</b> (recommended S2).</li>
<li><b>When the badge shows.</b> Recommended: while the workspace has a session the server lists as held for disk (<code>queuedReason disk_below_floor</code>): a fact already on the list, and it shows only when low disk is costing you something. The alternative is the runner's own low-disk warning, which would mark every workspace on that machine even with nothing waiting.</li>
<li>Tapping the badge or row changes nothing: the row still opens the workspace, and the runner page is where Keep Free is set.</li></ul></div>
</div>
</div></body></html>'''
open('../board.html', 'w').write(html)
