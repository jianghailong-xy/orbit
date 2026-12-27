// node gen.mjs : the Run on field of Create workspace -> From GitHub
import { writeFileSync } from 'node:fs';
const M=[['Orbit Cloud','Linux','Claude, Codex, OpenCode','Asleep','off'],['HPC','Linux','Claude, Codex','Online',''],['wikova','Linux','Claude','Online',''],['workstation','Linux','Claude, Codex','Online',''],['longdeMac-mini.local','macOS','Claude','Offline','off'],['orbit@austin','Linux','Claude','Online','']];
const chip=n=>`<span class="chip">${n}<i>×</i></span>`;
const field=(s,open)=>`<div class="sel ${open?'open':''}"><div class="chips">${s.map(chip).join('')||'<span class="ph">Choose a machine</span>'}</div><span class="arr">⌄</span></div>`;
const list=s=>`<div class="pop">${M.map(([n,o,p,st,t],i)=>`<div class="opt ${s.includes(n)?'on':''} ${i==1&&!s.includes(n)?'hov':''}"><div class="inf"><div><b>${n}</b> <span class="os">${o}</span></div><div class="det">${p}</div></div><span class="st ${t}">${st}</span><span class="ck">${s.includes(n)?'✓':''}</span></div>`).join('')}<div class="more">3 more machines: scroll</div></div>`;
const card=(s,open)=>`<div class="card"><h4>Workspace name</h4><div class="inp">wikids</div><p class="m">Same as the folder unless you change it. Shown in the sidebar.</p><h4>Run on</h4>${field(s,open)}${open?list(s):`<p class="m">Add more anytime in workspace settings.</p>`}<div class="act"><span class="b">Cancel</span><span class="b pri ${s.length?'':'dis'}">Create workspace</span></div></div>`;
const f=(t,d,b,c='')=>`<section class="${c}"><h3>${t}</h3><p class="d">${d}</p>${b}</section>`;
writeFileSync(new URL('board.html',import.meta.url),`<!doctype html><meta charset=utf8><style>
:root{--r:#fff;--h:#f5f6f7;--b:#dee0e3;--bs:#eceef1;--t1:#1f2329;--t2:#646a73;--t3:#8f959e;--br:#3370ff;--tint:#eaf1ff;--ok:#2ea121;--chip:#f0f1f3}
.dark{--r:#2b2b2e;--h:#343437;--b:#424246;--bs:#343437;--t1:#c9ced5;--t2:#a7adb6;--t3:#9a9fa8;--br:#5b8cff;--tint:rgba(91,140,255,.16);--ok:#3fb45b;--chip:#3b3b3f;background:#1d1d1f}
*{box-sizing:border-box}body{margin:0;padding:36px;width:1440px;background:#f2f3f5;font:13px/20px Inter,system-ui,sans-serif;color:#1f2329}
h1{margin:0 0 4px;font-size:24px;line-height:32px}.lead{margin:0 0 24px;font-size:15px;color:#646a73}
.g{display:grid;grid-template-columns:1fr 1fr;gap:24px;align-items:start}section{padding:20px;border-radius:14px;color:var(--t1)}section:not(.dark){background:#e9ebee}
h3{margin:0;font-size:16px;line-height:24px}.d{margin:2px 0 14px;color:var(--t2);min-height:40px}img{width:100%;border-radius:12px;display:block}
.card{background:var(--r);border:1px solid var(--b);border-radius:12px;padding:18px 20px}h4{margin:0 0 6px;font-size:13px;line-height:22px}.m{margin:4px 0 14px;font-size:12px;color:var(--t3)}
.inp,.sel{border:1px solid var(--b);border-radius:10px;min-height:34px;padding:6px 11px;background:var(--r)}.sel{display:flex;align-items:center;padding:3px 11px 3px 4px}.sel.open{border-color:var(--br);box-shadow:0 0 0 2px var(--tint)}
.chips{flex:1;display:flex;flex-wrap:wrap;gap:4px}.chip{background:var(--chip);border-radius:5px;padding:2px 8px;line-height:20px}.chip i{font-style:normal;color:var(--t3);margin-left:6px}.arr{color:var(--t3);margin-top:-6px}.ph{color:var(--t3);padding:2px 7px}
.pop{margin:6px 0 16px;padding:8px;background:var(--r);border:1px solid var(--bs);border-radius:18px;box-shadow:0 12px 32px rgba(0,0,0,.12)}.opt{display:flex;align-items:center;gap:12px;padding:7px 12px;border-radius:10px}.opt.on{background:var(--tint)}.opt.hov{background:var(--h)}.inf{flex:1}.os{font-size:12px;color:var(--t2)}.det{font-size:12px;color:var(--t2)}
.st{width:78px}.st:before{content:"";display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--ok);margin-right:6px}.st.off{color:var(--t2)}.st.off:before{background:var(--t3)}.ck{width:14px;color:var(--br);font-weight:700}.more{padding:6px 12px 2px;font-size:12px;color:var(--t3)}
.act{border-top:1px solid var(--bs);padding-top:12px;display:flex;justify-content:flex-end;gap:8px}.b{border:1px solid var(--b);border-radius:9px;padding:5px 15px}.pri{background:var(--br);border-color:var(--br);color:#fff}.dis{opacity:.45}
</style><h1>Create workspace: Run on</h1><p class="lead">Orbit Cloud is chosen when the form opens. Any other machine can be added, or take its place. Machine details are sample data.</p><div class="g">
${f('Today','The first machine in the list is ticked, and nine loose checkboxes wrap inside a box with no padding.','<img src="today.png">')}
${f('1. Opens on Orbit Cloud','One field, the same width as the name above it. Nothing to do if Orbit Cloud is what you want.',card(['Orbit Cloud']))}
${f('2. Choosing machines','Orbit Cloud is first, the rest keep their order. Each row shows its system, providers and status. Clicking a row adds or removes it; the list stays open.',card(['Orbit Cloud'],1))}
${f('2, dark','The same list in the dark theme, after HPC is added.',card(['Orbit Cloud','HPC'],1),'dark')}
${f('3. Several machines','Each choice is a chip with its own remove button. Chips wrap onto a second line when they run out of room.',card(['Orbit Cloud','HPC','workstation']))}
${f('4. None chosen','Orbit Cloud can be removed too. With nothing chosen, Create workspace waits.',card([]))}
</div>`);
