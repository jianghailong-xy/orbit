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
        v/=255; return v/12.92 if v<=0.04045 else ((v+0.055)/1.055)**2.4
    return 0.2126*ch(rgb[0])+0.7152*ch(rgb[1])+0.0722*ch(rgb[2])
def mix(f,b):
    a=f[3]; return tuple(f[i]*a+b[i]*(1-a) for i in range(3))
def cr(fg,bg):
    b=hx(bg)[:3]
    l1=lum(mix(hx(fg),b)); l2=lum(b)
    hi,lo=max(l1,l2),min(l1,l2); return (hi+.05)/(lo+.05)
# (what, min, light before, light after, on light, dark before, dark after, on dark, kind)
ROWS=[
 ('Meta text (text-3)',4.5,'#8f959e','#6d7178','#ffffff','#9a9fa8','#9a9fa8','#2b2b2e','text'),
 ('Placeholder text',4.5,'rgba(0,0,0,.25)','#6d7178','#ffffff','rgba(255,255,255,.25)','#9a9fa8','#2b2b2e','text'),
 ('Links (ink, underlined)',4.5,'#3370ff','#1f2329','#ffffff','#5b8cff','#e6e8eb','#202023','text'),
 ('Words on danger buttons (ink + icon)',4.5,'#f54a45','#1f2329','#ffffff','#cf726c','#e6e8eb','#2b2b2e','text'),
 ('Error messages (ink + icon)',4.5,'#cf3b35','#1f2329','#ffffff','#f0837b','#e6e8eb','#2b2b2e','text'),
 ('Words on primary (ink fill)',4.5,'#3370ff','#1f2329','fill','#2e62dc','#e6e8eb','fill','fill'),
 ('Words on primary hover',4.5,'#5c92ff','#3a3f47','fill','#5585e8','#ffffff','fill','fill'),
 ('White on destructive (the one red)',4.5,'#f54a45','#aa4941','fill','#cf726c','#a7463e','fill','fill'),
 ('Field and checkbox border',3,'#dee0e3','#8b8f95','#ffffff','#424246','#7d7d7f','#2b2b2e','line'),
 ('Switch off track',3,'rgba(0,0,0,.25)','#8b8f95','#ffffff','rgba(255,255,255,.25)','#7d7d7f','#2b2b2e','line'),
 ('Button focus (blue ring → ink line)',3,'#adceff','#1f2329','#ffffff','#1d305b','#e6e8eb','#202023','line'),
 ('Field focus border',3,'#3370ff','#1f2329','#ffffff','#2e62dc','#e6e8eb','#2b2b2e','line'),
]
def ratio(fg,on,dark):
    # Words on a fill are what the spec draws there: white on dark fills, near-black on the light ink fill.
    if on=='fill': return cr('#16171a' if lum(hx(fg)[:3]) > .4 else '#ffffff',fg)
    return cr(fg,on)
def cell(v,m):
    ok=v>=m; return f'<b style="color:{"#1a7f37" if ok else "#c73933"}">{v:.2f}</b>'
def sw(c): return f'<i style="display:inline-block;width:14px;height:14px;border-radius:3px;vertical-align:-2px;margin-right:6px;background:{c};box-shadow:inset 0 0 0 1px rgba(0,0,0,.12)"></i>'
fails=lambda dark,col: sum(1 for r in ROWS if ratio(r[col],r[7 if dark else 4],dark)<r[1])
trs=''
for w,m,lb,la,ol,db,da,od,k in ROWS:
    sl='white' if ol=='fill' else ol; sd='white' if od=='fill' else od
    trs+=f'<tr><td>{w}<span style="color:#8a909b"> · on {('the fill' if ol=='fill' else ol+' / '+od)}</span></td><td>{m}:1</td><td>{sw(lb)}{lb} · {cell(ratio(lb,ol,0),m)}</td><td>{sw(la)}{la} · {cell(ratio(la,ol,0),m)}</td><td>{sw(db)}{db} · {cell(ratio(db,od,1),m)}</td><td>{sw(da)}{da} · {cell(ratio(da,od,1),m)}</td></tr>'
BEFORE_L='--live:#3370ff;--bf-danger-text:#f54a45;--bf-field-focus:rgba(5,122,255,.06);--bf-field-border:#3370ff;--t3:#8f959e;--t4:#a8acb3;--brand:#3370ff;--brand-strong:#245ae0;--fill:#3370ff;--fill-hover:#5c92ff;--fill-active:#2152d9;--danger:#f54a45;--danger-hover:#ff7a70;--error:#cf3b35;--warning:#c2710c;--ctl-border:#dee0e3;--switch-off:rgba(0,0,0,.25);--focus:#adceff;'
BEFORE_D='--live:#5b8cff;--bf-danger-text:#cf726c;--bf-field-focus:rgba(1,58,182,.33);--bf-field-border:#2e62dc;--t2:#a7adb6;--error:#f0837b;--brand:#5b8cff;--brand-strong:#7aa2ff;--fill:#2e62dc;--fill-hover:#5585e8;--fill-active:#2850ad;--danger:#cf726c;--danger-hover:#e5a19a;--ctl-border:#424246;--switch-off:rgba(255,255,255,.25);--focus:#1d305b;'
ic_check='<svg class="ic chk" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>'
def scene():
    return f'''<div class="col" style="gap:16px">
<div class="o-list" style="width:100%"><div class="o-row"><div class="main"><div class="ti">Fix login redirect</div><div class="su">orbit-web · Running for 4m</div></div><span class="meta">14:02</span></div></div>
<div style="font:400 14px/1.5 Inter;color:var(--t2)">Lands when checks pass. <span class="lk" style="color:var(--brand)">Learn more</span></div>
<div class="row" style="gap:10px"><span class="o-btn primary"><span>Save</span></span><span class="o-btn primary is-hover"><span>Save</span></span><span class="o-btn primary destructive"><span>Delete</span></span><span class="o-btn text destructive"><svg class="ic" viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/></svg><span>Delete</span></span><span class="o-btn secondary is-focus"><span>Focus</span></span></div>
<div class="row" style="gap:10px"><span class="o-field" style="width:150px"><span class="ph">Project name</span></span><span class="o-field is-focus" style="width:150px"><span class="val">orbit-web</span></span></div>
<div class="row" style="gap:16px"><span class="o-check"><span class="o-box"></span>Include tasks</span><span class="o-check"><span class="o-box on">{ic_check}</span>Archive</span><span class="o-switch"></span><span class="o-switch on"></span></div>
<div class="o-msg err" style="font-size:13px;display:flex;align-items:center;gap:6px"><svg class="ic" viewBox="0 0 24 24" style="width:14px;height:14px"><path d="M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 7.5v6M12 16.3v.4"/></svg>Use letters, digits and dashes</div></div>'''
def stage(theme,label,before):
    var=(BEFORE_L if theme=='light' else BEFORE_D) if before else ''
    extra=' f1c-before' if before else ''
    return f'''<div class="sb-stage {'dark' if theme=='dark' else ''}"><div class="sb-stage-head">{label}<span>{'today (main)' if before else 'decided: ink, status without hues'}</span></div><div class="sb-canvas t-{theme} d-desk{extra}{'' if before else ' ink st-ink'}" style="{var}">{scene()}</div></div>'''
html=f'''<!doctype html><html lang="en"><head><meta charset="utf-8"><title>F1c Web colour changes</title><link rel="stylesheet" href="spec.css">
<style>
/* Today's web focus: a 3-px ring in --focus, no inner line. */
.f1c-before .is-focus {{ outline: 3px solid var(--focus) !important; outline-offset: 1px; box-shadow: none !important; }}
.f1c-before .o-field.is-focus {{ outline: 0 !important; border-color: var(--bf-field-border); box-shadow: 0 0 0 2px var(--bf-field-focus) !important; }}
/* Today's placeholder is the disabled-text colour, and danger buttons' words use the control error red. */
.f1c-before .ph {{ color: var(--dis-text); }}
.f1c-before .o-btn.text.destructive {{ color: var(--bf-danger-text); }}
.f1c-grid {{ display: grid; grid-template-columns: 1fr 1fr 1fr 1fr; gap: 16px; margin-top: 24px; }}
.f1c-t td, .f1c-t th {{ padding: 6px 14px 6px 0; }}
</style></head><body><div class="board">
<div class="sb-head"><div><div class="sb-num">Orbit UI spec · F1c · Foundations · decided 12-13</div><h1 class="sb-title">What the web will see: today's colours vs ink, status without hues</h1>
<p class="sb-sub">The same web controls drawn with main's colours and with the decided ones. Everything not listed below stays as it is. Numbers are contrast ratios on the surface each colour sits on (red = below the WCAG minimum).</p></div>
<div class="sb-pending"><b>Decided 12-13 (B + S2).</b> The panels are representative; the table lists every colour the web changes. Of the {len(ROWS)} pairs below, today {fails(0,2)} fail in light and {fails(1,5)} in dark; with the change none do.</div></div>
<div class="f1c-grid">{stage('light','Light · before',True)}{stage('light','Light · after',False)}{stage('dark','Dark · before',True)}{stage('dark','Dark · after',False)}</div>
<div class="sb-box" style="margin-top:20px"><h3>Each change, with its contrast</h3><table class="f1c-t"><tr><th>Role</th><th>Minimum</th><th>Light today</th><th>Light proposed</th><th>Dark today</th><th>Dark proposed</th></tr>{trs}</table>
<p class="note" style="margin-top:10px;color:#6b7280">Also changing: selected rows, options and chips use a neutral tint with ink titles instead of blue; status badges lose their hues (needs you is a solid ink badge, failed is outlined, running and done are quiet grey with their icons); spinners turn ink; dark text-2 #A7ADB6 → #AEB4BD. #3370FF stays only in the logo. Each row is measured on the surface named in it (page #202023 or card #2B2B2E in dark).</p></div>
</div></body></html>'''
open('F1c-web-colour-changes.html','w').write(html)
print('light fails before',fails(0,2),'after',fails(0,3),'dark before',fails(1,5),'after',fails(1,6))
