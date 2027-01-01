"""Writes board.html: three ways to show the Enter key on a card's button, on the web's own stylesheets."""
S='../../../src/web/src/'
CSS=''.join(f'<link rel="stylesheet" href="{S}{f}">' for f in ['components/ui/root.css','components/ui/reset.css','index.css','components/ui/foundation.css','components/ui/Floating.css'])
ICON='<svg class="approval-head-icon" viewBox="0 0 16 16" fill="none"><rect x="1.5" y="2.5" width="13" height="11" rx="2" stroke="currentColor" stroke-width="1.4"/><path d="M4.5 6.25L6.75 8.25L4.5 10.25M8.25 10.25H11.25" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>'
RET='<svg class="ret" viewBox="0 0 16 16" fill="none"><path d="M13 3.5v4a2 2 0 0 1-2 2H3.5M6.5 6.5l-3 3 3 3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>'
CUR='<svg class="cur" viewBox="0 0 16 20"><path d="M2 1v14l3.6-3.2 2.3 5.4 2.4-1-2.3-5.3H13z" fill="#111" stroke="#fff" stroke-width="1.2"/></svg>'
def hint(v,chord):
    if v=='A': return f'<span class="approval-kbd">{"⌘ + Enter" if chord else "Enter"}</span>'
    if v=='C': return f'<span class="quiet">{"<i>⌘</i>" if chord else ""}{RET}</span>'
    return ''
def tip(label,key,note=''):
    return f'<span class="orbit-tooltip tip" data-side="top"><span class="orbit-floating-arrow" data-side="top"></span>{note}<span class="tl">{label}<kbd>{key}</kbd></span></span>'
def actions(v,keys=True,hover=False,always=True):
    h=lambda c: hint(v,c) if keys else ''
    t=(tip('批准','Enter')+CUR) if hover and v!='A' else (CUR if hover else '')
    out=f'<span class="anc"><button class="card-action card-action--primary{" hov" if hover else ""}">批准{h(False)}</button>{t}</span>'
    if always: out+=f'<button class="card-action card-action--accent">始终允许{h(True)}</button>'
    return f'<div class="card-actions approval-actions">{out}<button class="card-action card-action--secondary">拒绝</button></div>'
def card(v,cmd,**k):
    return f'<div class="approval-card is-tool-call" style="overflow:visible"><div class="approval-head">{ICON}<span class="approval-head-title">运行此命令？</span><span class="approval-tool-chip">Bash</span></div><div class="approval-body is-plan"><div class="cmd">{cmd}</div></div>{actions(v,**k)}</div>'
V='ABC'
def row(title,sub,f,notes):
    return f'<h2>{title}<small>{sub}</small></h2><div class="g">'+''.join(f'<div class="cell">{f(v)}<p class="n {notes[v][0]}">{notes[v][1]}</p></div>' for v in V)+'</div>'
html=f'''<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>卡片按钮的 Enter 提示</title>{CSS}<style>
html,body{{height:auto;overflow:visible;background:#eef0f3}}
body{{margin:0;padding:32px 36px;width:1320px;box-sizing:border-box;color:#1f2329;font:14px/1.6 Inter,"Noto Sans CJK SC","Noto Sans SC",sans-serif}}
.orbit-tooltip,.card-action{{font-family:inherit}}
*{{transition:none!important}}h1,h2{{font-weight:700}}.approval-card .approval-head{{border-radius:11px 11px 0 0}}.approval-card .approval-actions{{border-radius:0 0 11px 11px}}
h1{{font-size:22px;margin:0 0 4px}}.lead{{color:#646a73;margin:0 0 18px;font-size:13.5px}}
h2{{font-size:16px;margin:24px 0 10px}}h2 small{{font-weight:400;color:#646a73;font-size:13px;margin-left:10px}}
.g{{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}}
.hd{{font-size:15px;font-weight:700}}.hd small{{display:block;font-weight:400;color:#646a73;font-size:13px}}
.rec{{background:#e8f7ee;color:#1a7f45;font-size:11.5px;border-radius:4px;padding:1px 7px;margin-left:6px}}
.cell{{background:#fff;border-radius:12px;padding:12px 16px}}
.cell .approval-card{{margin:6px 0 10px}}
.cmd{{font:12.5px/1.6 ui-monospace,"DejaVu Sans Mono",monospace;background:var(--bg-sunken);border:1px solid var(--border-subtle);border-radius:8px;padding:8px 12px;color:var(--text-1)}}
.n{{margin:8px 0 0;font-size:13px;line-height:1.55;color:#646a73}}.n::before{{font-weight:700;margin-right:5px}}
.n.ok{{color:#1a7f45}}.n.ok::before{{content:"✓"}}.n.bad{{color:#b25e00}}.n.bad::before{{content:"!"}}
.anc{{position:relative;display:inline-flex}}.hov{{background:var(--brand-strong)!important}}
.tip{{position:absolute!important;left:50%;bottom:calc(100% + 12px);transform:translateX(-50%);white-space:nowrap!important;z-index:5;animation:none!important;font-size:12.5px}}
.tip .orbit-floating-arrow{{left:calc(50% - 8px)}}
.tl{{display:inline-flex;align-items:center;gap:8px}}
.tip kbd{{font:500 11px/16px ui-monospace,"DejaVu Sans Mono",monospace;color:#fff;background:rgba(255,255,255,.18);border:0;border-radius:4px;padding:0 5px}}
.cur{{position:absolute;width:14px;height:18px;left:62%;top:60%;z-index:6}}
.quiet{{display:inline-flex;align-items:center;gap:1px;opacity:.7;margin-right:-3px}}.quiet i{{font-style:normal;font-size:12px}}.ret{{width:14px;height:14px}}
.dark{{background:#1b1b1f}}
.cell.dark .approval-actions{{border:0!important;padding:44px 16px 4px!important;background:none!important}}
</style></head><body>
<h1>卡片按钮的 Enter 提示：放在按钮里，还是放进 tip？</h1>
<p class="lead">按钮、卡片和 tip 用的是网页现有样式。快捷键本身不变：Enter 批准，⌘ + Enter 始终允许。</p>
<div class="g"><div class="hd">A · 现状<small>键名做成标签，常驻在按钮里</small></div><div class="hd">B · 只用 tip<small>按钮只留文字，悬停或聚焦时显示键名</small></div><div class="hd">C · 淡图标 + tip<span class="rec">推荐</span><small>按钮里只留一个淡 ↵，悬停时显示完整键名</small></div></div>'''
html+=row('① 平时','鼠标不在按钮上',lambda v:card(v,'npm run build'),{'A':('bad','两个键名标签和按钮文字抢注意力，按钮也被撑宽。'),'B':('bad','最干净，但看不出按 Enter 会直接批准。'),'C':('ok','接近 B 的干净，仍能看出 Enter 可用。')})
html+=row('② 悬停','鼠标停在「批准」上',lambda v:card(v,'npm run build',hover=True),{'A':('','没有变化，键名一直都在。'),'B':('ok','tip 写出键名；但这时手已经在鼠标上了。'),'C':('ok','tip 写出键名，说明 ↵ 是什么意思。')})
html+=row('③ 两张卡片同时等待','Enter 只对最上面那张生效',lambda v:card(v,'npm run build',always=False)+card(v,'git push origin main',always=False,keys=False),{'A':('ok','有标签的那张会响应 Enter。'),'B':('bad','两张一模一样，不知道 Enter 会批准哪一张。'),'C':('ok','有 ↵ 的那张会响应 Enter，回答后移到下一张。')})
html+='<h2>④ 深色<small>悬停状态</small></h2><div class="g">'+''.join(f'<div class="cell dark" data-dark>{actions(v,hover=True)}</div>' for v in V)+'</div>'
# The dark tokens hang off :root, so copy them onto the dark cells.
html+='''<script>
const r=document.documentElement,names=new Set();
for(const s of document.styleSheets){try{for(const q of s.cssRules)if(q.style)for(const p of q.style)if(p.startsWith('--'))names.add(p)}catch(e){document.title='CSS BLOCKED'}}
r.dataset.theme='dark';const d=[...names].map(n=>[n,getComputedStyle(r).getPropertyValue(n)]).filter(x=>x[1]);r.dataset.theme='light';
document.querySelectorAll('[data-dark]').forEach(e=>d.forEach(([n,v])=>e.style.setProperty(n,v)));
const w=[...document.querySelectorAll('.g')][1].querySelectorAll('.card-action--primary,.card-action--accent');
document.body.dataset.widths=[...w].map(b=>Math.round(b.getBoundingClientRect().width)).join(',');document.body.dataset.h=document.body.scrollHeight;
</script></body></html>'''
open('board.html','w').write(html)
