import json, html, sys
W = '/root/.orbit/worktrees/01a26956-1847-736a-adcc-2463d4c68f9f/src/web/src'
S = json.load(open('/mnt/tmp/sbx-badge/scenes.json'))
css = ['components/ui/root.css','components/ui/reset.css','index.css','components/ui/foundation.css','components/ui/Button.css','components/LandingPolicy.css']
links = ''.join(f'<link rel="stylesheet" href="file://{W}/{c}">' for c in css)
def frame(key, label, note, width, edits=None, tag='today'):
    return (f'<div class="fr"><div class="fr-h"><span class="tag {tag}">{"① 今天" if tag=="today" else "② 提案"}</span> {label}</div>'
            f'<div class="fr-body" style="width:{width}px" data-edits=\'{json.dumps(edits or {})}\'>{S[key]}</div>'
            f'<div class="fr-n">{note}</div></div>')
CUSTOM = {'img':'ghcr.io/acme/ci-node:22-bookworm','cpu':2}
board = f'''<!doctype html><html><head><meta charset="utf-8">{links}<style>
.anticon svg{{width:1em;height:1em;fill:currentColor}}
body{{margin:0;background:#eef0f4;font-family:-apple-system,Inter,'Noto Sans SC',sans-serif}}
.board{{padding:36px 40px 44px;width:1560px;background:#eef0f4;color:#111827}}
h1{{font-size:26px;margin:0 0 6px}} .sub{{color:#4b5563;font-size:14px;margin-bottom:22px;line-height:1.6}}
.row{{display:flex;gap:28px;align-items:flex-start;margin-bottom:28px}}
.sec{{font-size:17px;font-weight:700;margin:8px 0 12px;color:#1f2937}}
.fr{{background:#fff;border-radius:14px;padding:16px 18px;box-shadow:0 1px 3px rgba(0,0,0,.08)}}
.fr-h{{font-size:13px;font-weight:600;color:#374151;margin-bottom:12px}}
.tag{{display:inline-block;padding:2px 8px;border-radius:6px;font-size:12px;margin-right:6px}}
.tag.today{{background:#e5e7eb;color:#374151}} .tag.new{{background:#cffafe;color:#155e75}}
.fr-n{{font-size:12.5px;color:#4b5563;margin-top:10px;line-height:1.6;max-width:720px}}
.mark{{outline:2px dashed #0891b2;outline-offset:1px;border-radius:999px}}
.markt{{outline:2px dashed #0891b2;outline-offset:3px;border-radius:4px}}
/* ── proposed CSS (would go in LandingPolicy.css) ── */
.candidate-sandbox-badge{{display:inline-flex;align-items:center;gap:4px;max-width:100%;padding:1px 7px 1px 6px;border-radius:999px;font-size:10.5px;font-weight:600;color:#0e7490;background:rgba(8,145,178,.12);min-width:0}}
.candidate-sandbox-badge svg{{width:11px;height:11px;flex:none}}
.candidate-sandbox-badge .sbx-image{{font-family:var(--font-mono,ui-monospace,'JetBrains Mono',monospace);font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}}
.candidate-step-kind.is-shell.is-sandbox{{color:#0e7490;background:rgba(8,145,178,.12)}}
table.rules{{border-collapse:collapse;font-size:13px;width:100%;background:#fff;border-radius:12px;overflow:hidden}}
table.rules td,table.rules th{{border-bottom:1px solid #e5e7eb;padding:8px 12px;text-align:left;vertical-align:top;line-height:1.55}}
table.rules th{{background:#f9fafb;font-weight:600}}
code{{font-family:'JetBrains Mono',ui-monospace,monospace;font-size:12px;background:#f3f4f6;padding:1px 4px;border-radius:4px}}
.panel{{background:#fff;border-radius:14px;padding:16px 20px;font-size:13px;line-height:1.7;box-shadow:0 1px 3px rgba(0,0,0,.08)}}
.panel h3{{margin:0 0 8px;font-size:15px}} .q{{margin:0 0 10px}} .q b{{color:#155e75}}
</style></head><body><div class="board">
<h1>Landing 卡片 · SHELL 步骤的 Sandbox 标记（web）</h1>
<div class="sub">计划里一个 SHELL 步骤带 <code>sandbox</code>（§6.4.1）时，它在一个全新的 Orbit 沙箱里跑，而不是在 runner 主机上。今天卡片上两种步骤长得一模一样。
本板的卡片都由真实的 <code>CandidateReceiptCard</code> + 真实 CSS 渲染；“提案”只在其上加了一个 badge（虚线框标出），其余像素未动。界面文字英文，标注中文。</div>

<div class="sec">1 · 通过 / 进行中（Landings 窗口，variant="window"）</div>
<div class="row">
{frame('passed-window','Unit tests 在沙箱里跑，Typecheck / Lint 在 runner 上','看不出 “Unit tests” 是在沙箱里跑的；出了问题也猜不到该看 runner 还是沙箱。',640)}
{frame('passed-window','默认镜像：只写 “Sandbox”','badge 放在步骤名后面，和 REUSED / QUIET 同一排、同一形状；青色，与已有的绿（REUSED）、琥珀（QUIET）、紫（AGENT）、蓝（PR）都不撞。runner 主机上的步骤<b>不加</b>任何标记（默认就是它）。悬停 title：“Runs in a fresh Orbit sandbox (default image).”',640,{'1':{}},'new')}
</div>

<div class="sec">2 · 自定义镜像 + CPU；窄卡（Coordinator 聊天里，variant="inline"）</div>
<div class="row">
{frame('custom-window','自定义镜像，运行中（window）','只显示镜像最后一段 <code>ci-node:22-bookworm</code> 和非默认 CPU；完整引用 <code>ghcr.io/acme/ci-node:22-bookworm</code> 放在 title 里。镜像名用等宽字。',640,{'1':CUSTOM},'new')}
{frame('custom-inline','同一张卡在聊天里（inline，宽 460）','放不下时 badge 换到步骤名下一行（如图）；比一行还长时才截断镜像名，“Sandbox” 字样始终可见。',460,{'1':CUSTOM},'new')}
</div>

<div class="sec">3 · 沙箱起不来：STEP_SANDBOX_FAILED</div>
<div class="row">
{frame('failed-window','今天','标题写 “Shell check failed”——但命令根本没跑，是沙箱没起来；读者会去找测试的错。',640)}
{frame('failed-window','提案','标题改为 “Landing blocked · Sandbox couldn’t run a check”（虚线框）；失败步骤同样带 badge。步骤下的服务端摘要原样保留（含 SANDBOX_PROVISION_FAILED 码）。这个失败走 Coordinator，不会派给任务作者。',640,{'0':CUSTOM,'title':1},'new')}
</div>

<div class="sec">4 · 备选位置（不推荐）：把沙箱并进类型芯片</div>
<div class="row">
{frame('passed-window','B：芯片变青色，仍写 SHELL','少一个 badge，但颜色是唯一线索——色弱读者看不出，也放不下镜像名。',640,{'1':{'chip':1}},'new')}
<div style="flex:1;display:flex;flex-direction:column;gap:16px">
<table class="rules"><tr><th style="width:34%">情况</th><th>显示</th></tr>
<tr><td>步骤无 <code>sandbox</code>（runner 主机）</td><td>不变，无标记</td></tr>
<tr><td><code>sandbox: {{}}</code>（默认镜像）</td><td><code>▣ Sandbox</code></td></tr>
<tr><td>自定义 <code>image</code></td><td><code>▣ Sandbox · repo:tag</code>，完整引用进 title；窄时截断镜像名</td></tr>
<tr><td>设置了 <code>cpu</code></td><td>追加 <code>· N CPU</code>；未设置不写</td></tr>
<tr><td>任何状态（PENDING / RUNNING / PASSED / FAILED / REUSED / SKIPPED）</td><td>badge 都在——它说的是“在哪跑”，不是结果</td></tr>
<tr><td>候选 <code>failureCode = STEP_SANDBOX_FAILED</code></td><td>标题 “Landing blocked · Sandbox couldn’t run a check”；pill 仍显示码</td></tr>
<tr><td>REUSED（沿用旧回执）</td><td>REUSED 与 Sandbox 并排；沙箱放置不同的计划不会被复用（服务端已保证）</td></tr>
</table>
<div class="panel"><h3>会改的文件</h3>
<code>src/web/src/components/CandidateReceiptCard.tsx</code>（步骤名一行加 badge；标题分支加 STEP_SANDBOX_FAILED）<br>
<code>src/web/src/lib/landingPolicy.ts</code>（COPY：SANDBOX_BADGE、SANDBOX_TITLE_DEFAULT/CUSTOM、LANDING_BLOCKED_SANDBOX）<br>
<code>src/web/src/components/LandingPolicy.css</code>（<code>.candidate-sandbox-badge</code>）<br>
测试：<code>LandingVisibilityPhase2.test.tsx</code> 加 sandbox 步骤断言。<br>
Mac / iOS / Android：web 定稿后各出一张板。</div>
</div></div>

<div class="panel"><h3>待你定</h3>
<p class="q"><b>Q1 位置</b>：A 步骤名后的青色 badge（推荐，见 1–3）／ B 类型芯片变色（见 4）。</p>
<p class="q"><b>Q2 自定义镜像怎么写</b>：A 最后一段 <code>repo:tag</code> + 完整引用在 title（推荐）／ B 完整引用／ C 只写 “Custom image”。</p>
<p class="q"><b>Q3 “正在准备沙箱” 状态</b>：沙箱创建可能要几分钟，期间步骤只显示 RUNNING。要区分“Starting sandbox…”需要 runner 回报新状态（服务端 + runner 改动）。推荐：这次不做，先上 badge。</p>
<p class="q"><b>Q4 失败标题</b>：改成 “Sandbox couldn’t run a check”（推荐）／ 保持 “Shell check failed”。</p>
<p class="q" style="margin:0"><b>说明</b>：LandingPolicy.css 的步骤颜色是写死的浅色值，卡片暗色模式本来就没有专门处理；badge 跟随现有做法，不在本次单独出暗色帧。</p>
</div>
</div>
<script>
const CUBE='<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M8 1.75 13.5 4.75v6.5L8 14.25 2.5 11.25v-6.5z"/><path d="M2.5 4.75 8 7.75l5.5-3M8 7.75v6.5"/></svg>';
for (const fb of document.querySelectorAll('.fr-body')) {{
  const e = JSON.parse(fb.dataset.edits);
  const rows = fb.querySelectorAll('.candidate-step-row');
  for (const [k,v] of Object.entries(e)) {{
    if (k==='title') {{ const t=fb.querySelector('.candidate-receipt-title span:last-child'); t.textContent='Landing blocked · Sandbox couldn’t run a check'; t.classList.add('markt'); continue; }}
    const r = rows[+k];
    if (v.chip) {{ const c=r.querySelector('.candidate-step-kind'); c.classList.add('is-sandbox'); c.classList.add('markt'); continue; }}
    const b=document.createElement('span'); b.className='candidate-sandbox-badge mark';
    const short = v.img ? v.img.split('/').pop() : '';
    b.title = v.img ? `Runs in a fresh Orbit sandbox: ${{v.img}}${{v.cpu?` · ${{v.cpu}} CPU`:''}}` : 'Runs in a fresh Orbit sandbox (default image).';
    b.innerHTML = CUBE + '<span>Sandbox</span>' + (short||v.cpu ? `<span class="sbx-image">· ${{[short, v.cpu?v.cpu+' CPU':''].filter(Boolean).join(' · ')}}</span>` : '');
    r.querySelector('.candidate-step-name').appendChild(b);
  }}
}}
</script></body></html>'''
open('/mnt/tmp/sbx-badge/board.html','w').write(board)
