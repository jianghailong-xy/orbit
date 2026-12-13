# Writes F1c-web-colour-changes.html: main's web colours vs spec.css, with contrast per role. Run from this folder, then render.mjs F1c.
import re
def hx(c):
    c=c.strip()
    if c.startswith('rgba'):
        r,g,b,a=[float(x) for x in re.findall(r'[\d.]+',c)]; return (r,g,b,a)
    c=c.lstrip('#'); return (int(c[0:2],16),int(c[2:4],16),int(c[4:6],16),1.0)
def over(fg,bg):
    f=hx(fg); b=hx(bg); a=f[3]
    return tuple(f[i]*a+b[i]*(1-a) for i in range(3))
def lum(rgb):
    def ch(v):
        v/=255; return v/12.92 if v<=0.03928 else ((v+0.055)/1.055)**2.4
    return 0.2126*ch(rgb[0])+0.7152*ch(rgb[1])+0.0722*ch(rgb[2])
def cr(fg,bg):
    b=over(bg,'#ffffff') if bg.startswith('rgba') else hx(bg)[:3]
    bgh='#%02x%02x%02x'%tuple(round(x) for x in b)
    l1=lum(over(fg,bgh)); l2=lum(b)
    hi,lo=max(l1,l2),min(l1,l2); return (hi+.05)/(lo+.05)
# (what, min, light before, light after, on light, dark before, dark after, on dark, kind)
ROWS=[
 ('Meta text (text-3)',4.5,'#8f959e','#6d7178','#ffffff','#9a9fa8','#9a9fa8','#2b2b2e','text'),
 ('Brand words and links',4.5,'#3370ff','#2e64e4','#ffffff','#5b8cff','#6d99ff','#2b2b2e','text'),
 ('White on primary',4.5,'#3370ff','#2e64e4','fill','#2e62dc','#2e62dc','fill','fill'),
 ('White on primary hover',4.5,'#5c92ff','#2757cf','fill','#5585e8','#2858c6','fill','fill'),
 ('White on destructive',4.5,'#f54a45','#d5403c','fill','#cf726c','#af605b','fill','fill'),
 ('Field and checkbox border',3,'#dee0e3','#8b8f95','#ffffff','#424246','#7d7d7f','#2b2b2e','line'),
 ('Switch off track',3,'rgba(0,0,0,.25)','#8b8f95','#ffffff','rgba(255,255,255,.25)','#7d7d7f','#2b2b2e','line'),
 ('Focus (line or ring)',3,'#adceff','#2e64e4','#ffffff','#1d305b','#6d99ff','#202023','line'),
]
def ratio(fg,on,dark):
    if on=='fill': return cr('#ffffff',fg)
    if fg.startswith('rgba'):
        base='#2b2b2e' if dark else '#ffffff'
        c=over(fg,base); fg='#%02x%02x%02x'%tuple(round(x) for x in c)
    return cr(fg,on)
def cell(v,m):
    ok=v>=m; return f'<b style="color:{"#1a7f37" if ok else "#c73933"}">{v:.2f}</b>'
def sw(c): return f'<i style="display:inline-block;width:14px;height:14px;border-radius:3px;vertical-align:-2px;margin-right:6px;background:{c};box-shadow:inset 0 0 0 1px rgba(0,0,0,.12)"></i>'
trs=''
for w,m,lb,la,ol,db,da,od,k in ROWS:
    trs+=f'<tr><td>{w}</td><td>{m}:1</td><td>{sw(lb)}{lb} · {cell(ratio(lb,ol,0),m)}</td><td>{sw(la)}{la} · {cell(ratio(la,ol,0),m)}</td><td>{sw(db)}{db} · {cell(ratio(db,od,1),m)}</td><td>{sw(da)}{da} · {cell(ratio(da,od,1),m)}</td></tr>'
BEFORE_L='--t3:#8f959e;--t4:#a8acb3;--brand:#3370ff;--brand-strong:#245ae0;--fill:#3370ff;--fill-hover:#5c92ff;--fill-active:#2152d9;--danger:#f54a45;--danger-hover:#ff7a70;--error:#cf3b35;--warning:#c2710c;--ctl-border:#dee0e3;--switch-off:rgba(0,0,0,.25);--focus:#adceff;'
BEFORE_D='--brand:#5b8cff;--brand-strong:#7aa2ff;--fill:#2e62dc;--fill-hover:#5585e8;--fill-active:#2850ad;--danger:#cf726c;--danger-hover:#e5a19a;--ctl-border:#424246;--switch-off:rgba(255,255,255,.25);--focus:#1d305b;'
ic_check='<svg class="ic chk" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>'
def scene():
    return f'''<div class="col" style="gap:16px">
<div class="o-list" style="width:100%"><div class="o-row"><div class="main"><div class="ti">Fix login redirect</div><div class="su">orbit-web · Running for 4m</div></div><span class="meta">14:02</span></div></div>
<div style="font:400 14px/1.5 Inter;color:var(--t2)">Lands when checks pass. <span style="color:var(--brand)">Learn more</span></div>
<div class="row" style="gap:10px"><span class="o-btn primary"><span>Save</span></span><span class="o-btn primary is-hover"><span>Save</span></span><span class="o-btn primary destructive"><span>Delete</span></span><span class="o-btn text destructive"><span>Delete</span></span><span class="o-btn secondary is-focus"><span>Focus</span></span></div>
<div class="row" style="gap:10px"><span class="o-field" style="width:150px"><span class="ph">Project name</span></span><span class="o-field is-focus" style="width:150px"><span class="val">orbit-web</span></span></div>
<div class="row" style="gap:16px"><span class="o-check"><span class="o-box"></span>Include tasks</span><span class="o-check"><span class="o-box on">{ic_check}</span>Archive</span><span class="o-switch"></span><span class="o-switch on"></span></div>
<div class="o-msg err" style="font-size:13px">Use letters, digits and dashes</div></div>'''
def stage(theme,label,before):
    var=(BEFORE_L if theme=='light' else BEFORE_D) if before else ''
    extra=' f1c-before' if before else ''
    return f'''<div class="sb-stage {'dark' if theme=='dark' else ''}"><div class="sb-stage-head">{label}<span>{'today (main)' if before else 'proposed (spec.css)'}</span></div><div class="sb-canvas t-{theme} d-desk{extra}" style="{var}">{scene()}</div></div>'''
html=f'''<!doctype html><html lang="en"><head><meta charset="utf-8"><title>F1c Web colour changes</title><link rel="stylesheet" href="spec.css">
<style>
/* Today's web focus: a 3-px ring in --focus, no inner line. */
.f1c-before .is-focus {{ outline: 3px solid var(--focus) !important; outline-offset: 1px; box-shadow: none !important; }}
.f1c-before .o-field.is-focus {{ outline: 0 !important; border-color: var(--brand); box-shadow: 0 0 0 3px var(--focus) !important; }}
.f1c-grid {{ display: grid; grid-template-columns: 1fr 1fr 1fr 1fr; gap: 16px; margin-top: 24px; }}
.f1c-t td, .f1c-t th {{ padding: 6px 14px 6px 0; }}
</style></head><body><div class="board">
<div class="sb-head"><div><div class="sb-num">Orbit UI spec · F1c · Foundations · question for you</div><h1 class="sb-title">What the web would see: today's colours vs the readable palette</h1>
<p class="sb-sub">The same web controls drawn with main's colours and with the proposed ones. Everything not listed below stays as it is. Numbers are contrast ratios on the surface each colour sits on (red = below the WCAG minimum).</p></div>
<div class="sb-pending"><b>Your call (README §6.4).</b> These are the web's only visible changes from the foundations. Of the 8 pairs below, today 8 fail in light and 6 in dark; with the change none do.</div></div>
<div class="f1c-grid">{stage('light','Light · before',True)}{stage('light','Light · after',False)}{stage('dark','Dark · before',True)}{stage('dark','Dark · after',False)}</div>
<div class="sb-box" style="margin-top:20px"><h3>Each change, with its contrast</h3><table class="f1c-t"><tr><th>Role</th><th>Minimum</th><th>Light today</th><th>Light proposed</th><th>Dark today</th><th>Dark proposed</th></tr>{trs}</table>
<p class="note" style="margin-top:10px;color:#6b7280">Also changing: red words use the error colour (#C73933 light) instead of the fill red, and warning words #A5600A. #3370FF stays the identity colour for the logo and decoration. Dark meta text (#9A9FA8) already passes.</p></div>
</div></body></html>'''
open('F1c-web-colour-changes.html','w').write(html)
fails=lambda dark,col: sum(1 for r in ROWS if ratio(r[col],r[7 if dark else 4],dark)<r[1])
print('light fails before',fails(0,2),'after',fails(0,3),'dark before',fails(1,5),'after',fails(1,6))
