import json
rows = [
 # name, preview, time, state, total
 ("Orbit Android","Android 页面切换动画缺失","1d ago","idle",4),
 ("Orbit Cloud","Task: Store a per-account Cloud…","12m ago","running",3),
 ("Orbit Drive",None,None,"empty",0),
 ("Orbit Infrastructure","Cloudflare 环境配置","2d ago","idle",4),
 ("Orbit iOS","macOS 侧栏收起样式对齐","2m ago","running",41),
 ("Orbit Lark","Agent 设置能力设计","2d ago","needs2",5),
 ("Orbit Project","Smooth project spin-off from any ses…","54m ago","idle",8),
 ("Orbit Runner","线上 NATS 稳定性检查与优化","22m ago","waiting",7),
 ("Orbit Search","搜索结果仅展示 session","8m ago","running",1),
]
FOLDER='<svg viewBox="0 0 30 26" width="30" height="26"><defs><linearGradient id="g{k}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{a}"/><stop offset="1" stop-color="{b}"/></linearGradient></defs><path d="M2 3.5a2 2 0 0 1 2-2h7l3 3h12a2 2 0 0 1 2 2V22a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z" fill="url(#g{k})"/><path d="M2 8h26" stroke="rgba(255,255,255,.55)" stroke-width="1"/></svg>'
SPIN='<svg class="spin" viewBox="0 0 20 20" width="19" height="19"><circle cx="10" cy="10" r="7.5" fill="none" stroke="#8e8e93" stroke-width="2.2" stroke-dasharray="33 50" stroke-linecap="round"/></svg>'
CLOCK='<span class="clock">◷</span>'
n=[0]
def row(r, mode):
    name, prev, t, st, total = r
    n[0]+=1; k=n[0]
    needs = st.startswith("needs")
    a,b = ("#ffb340","#f59e0a") if needs else (("#aeaeb2","#8f8f94") if st=="empty" else ("#3da1ff","#0a7aff"))
    icon = FOLDER.format(k=k,a=a,b=b)
    badge=""
    if mode!="today":
        if st=="running" and mode=="A": badge='<span class="dot"></span>'
        if st=="waiting": badge='<span class="cl">◷</span>'
    elif st=="waiting": badge='<span class="cl">◷</span>'
    if prev is None: line='<span class="sub">No sessions</span>'
    elif needs: line=f'<span class="ny">Needs you</span><span class="sep">·</span><span class="sub tr">{prev}</span>'
    else:
        lead = '<span class="run">Running</span><span class="sep">·</span>' if (mode=="B" and st=="running") else ''
        line=f'{lead}<span class="sub tr">{prev}</span><span class="sep">·</span><span class="sub nw">{t}</span>'
    trail=""
    if needs: trail+=f'<span class="cap">{st[5:]}</span>'
    if mode=="today":
        if st=="running": trail+=SPIN
        if not needs:
            cls = "num clip" if name=="Orbit Project" else "num"
            trail+=f'<span class="{cls}">{total}</span>'
    mark=""
    if mode=="today":
        if name=="Orbit Cloud": mark='<i class="mk" style="right:62px">1</i>'
        if name=="Orbit iOS": mark='<i class="mk" style="right:36px">2</i>'
        if name=="Orbit Project": mark='<i class="mk" style="right:30px">3</i>'
        if name=="Orbit Drive": mark='<i class="mk" style="right:30px">4</i>'
    else:
        if mode=="A" and name=="Orbit iOS": mark='<i class="mk" style="left:22px;top:30px">A</i>'
        if mode=="B" and name=="Orbit iOS": mark='<i class="mk" style="left:200px">B</i>'
    return f'<div class="row"><span class="ic">{icon}{badge}</span><div class="txt"><div class="nm">{name}</div><div class="pl">{line}</div></div><span class="trail">{trail}<span class="chev">›</span></span>{mark}</div>'
def phone(mode,title):
    return f'<div class="col"><div class="ft">{title}</div><div class="phone"><div class="bar"><span class="hb">≡</span><b>orbit-ws01</b><span class="rb">⚟ &nbsp;✎</span></div>{"".join(row(r,mode) for r in rows)}</div></div>'
tpl=open("board.tpl.html").read()
open("01-board.html","w").write(tpl.replace("%%PHONES%%", phone("today","① 现在")+phone("A","② 推荐 A：活动点在文件夹上")+phone("B","③ 备选 B：预览行写 Running")))
