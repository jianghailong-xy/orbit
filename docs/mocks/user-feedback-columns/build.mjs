// Writes board.html. Render it with ../guide-in-ask/capture/render.mjs.
import { writeFileSync } from 'node:fs';
const nav = [['账号',['用户|42','登录|on']],['支持',['用户反馈|n3','帮助反馈|']],['服务器',['邮件|on','模型分级|6','沙箱|','应用|']],['集成',['飞书机器人|on','钉钉机器人|on','GitHub App|on']]];
const navHtml = `<nav><div class="bk">‹&ensp;返回 Orbit</div><h1>Admin</h1>${nav.map(([g, rows]) => `<h6>${g}</h6>${rows.map((r) => { const [l, m] = r.split('|'); return `<div class="nr${l === '用户反馈' ? ' on' : ''}"><i></i><span>${l}</span>${m === 'on' ? '<u></u>' : m[0] === 'n' ? `<b>${m.slice(1)}</b>` : `<small>${m}</small>`}</div>`; }).join('')}`).join('')}</nav>`;
const kind = (k) => `<span class="k ${k}">${k === 'bug' ? '问题' : '功能需求'}</span>`;
const ST = { new: '新反馈', planned: '已计划', resolved: '已解决', declined: '不处理' };
const seg = (on, n) => `<div class="seg">${[...Object.entries(ST), ['all', '全部']].map(([k, l], i) => `<span class="${k === on ? 'on' : ''}">${l}<em>${n[i]}</em></span>`).join('')}</div>`;
const row = (sel, k, title, meta, st) => `<div class="row${sel ? ' sel' : ''}"><div class="rt">${kind(k)}${title}</div><div class="rm"><span>${meta}</span>${st ? `<span class="st ${st}">${ST[st]}</span>` : ''}</div></div>`;
const list = (on, n, rows, mk = '') => `<section class="list">${mk}<div class="lh"><h2>用户反馈</h2>${seg(on, n)}</div><div class="rows">${rows}</div></section>`;
const newRows = [
  ['request', '钉钉助手支持换模型、流式回复和接收图片', 'Mia Chen · 2 小时前 · 1 个会话'],
  ['bug', '会话列表滚动到底部后不再加载更早的会话', 'Leo Wang · 5 小时前 · 2 张截图'],
  ['request', '希望任务列表可以按负责人筛选', 'Nora Lin · 昨天'],
];
const composer = (name, note, mk = '') => `<div class="cmp">${mk}<div class="ta${note ? ' has' : ''}">${note || '写一条进展…'}</div><div class="cb"><span class="hint">${name} 会看到每条进展。</span><span class="btn${note ? '' : ' off'}">发送进展</span></div></div>`;
const detail = ({ k, title, meta, body, sess, ups, name, cur, note, back, menu, mk = {} }) => `<section class="det"><div class="ds"><div class="dc">
${back ? '<div class="bk">‹&ensp;用户反馈</div>' : ''}<div class="dh">${mk.head ?? ''}<div><h2>${kind(k)}${title}</h2><p>${meta}</p></div><div class="ac"><span class="sb ${cur}"><i></i>${ST[cur]}<em>▾</em></span><span class="btn">新建会话</span>${menu ? `<div class="mn">${Object.entries(ST).map(([k, l]) => `<div class="${k === cur ? 'on' : ''}"><i class="${k}"></i>${l}<em>${k === cur ? '✓' : ''}</em></div>`).join('')}</div>` : ''}</div></div>
<div class="body">${body}</div>
<div class="sec">${mk.sess ?? ''}<h3>会话</h3>${sess}</div>
<div class="sec">${mk.ups ?? ''}<h3>发给 ${name} 的进展</h3>${ups}</div></div></div>
<div class="dc">${composer(name, note, mk.cmp)}</div></section>`;
const ses = (t, m, s, c) => `<div class="se"><i class="${c}"></i><div><b>${t}</b><small>${m}</small></div><span class="${c}">${s}</span><em>›</em></div>`;
const up = (t, m) => `<div class="up">${t}<small>${m}</small></div>`;
const body1 = '<b>目前的困难</b>钉钉助手只能用默认模型，想换成公司账号的模型；回复不能边生成边显示；在钉钉上发图片会收到 “Orbit reads text messages only for now, so this one was not sent to any session.”<b>我想要的</b>能换成公司账号的模型；回复能边生成边显示；能接收我发的图片';
const m = (n, s) => `<span class="mk" style="${s}">${n}</span>`;
const d1 = { k: 'request', title: newRows[0][1], meta: 'Mia Chen · mia@example.com · 2026年12月30日 11:41 · Sessions · web/0.2.5-beta.7', body: body1, name: 'Mia Chen', cur: 'new',
  sess: ses('钉钉助手模型与图片支持', '你 · orbit-ws01 · 2026年12月30日 11:45', '运行中', 'run'), ups: '<p class="none">还没有。</p>' };
const f1 = `<div class="win" style="width:1680px;height:900px">${navHtml}${list('new', [3, 2, 18, 1, 24], newRows.map((r, i) => row(i === 0, ...r)).join(''), m(1, 'left:96px;top:25px'))}${detail({ ...d1, mk: { head: m(2, 'left:-34px;top:2px'), ups: m(3, 'left:-34px;top:16px'), cmp: m(4, 'left:-34px;top:12px') } })}</div>`;
const f2 = `<div class="win" style="width:1160px;height:830px">${list('all', [3, 2, 18, 1, 24], [
  row(false, ...newRows[0], 'new'), row(false, ...newRows[1], 'new'), row(false, ...newRows[2], 'new'),
  row(true, 'bug', '助手读不到我贴的图片', 'Mia Chen · 昨天 · 1 个会话', 'planned'), row(false, 'request', '云盘文件支持批量下载', 'Omar Diaz · 2 天前', 'planned'),
  row(false, 'bug', '深色模式下代码块看不清', 'Leo Wang · 3 天前 · 1 张截图 · 1 个会话', 'resolved'), row(false, 'request', '支持导出会话为 PDF', 'Nora Lin · 4 天前', 'declined')].join(''))}${detail({
  k: 'bug', title: '助手读不到我贴的图片', meta: 'Mia Chen · mia@example.com · 2026年12月29日 14:20 · Sessions · web/0.2.5-beta.6', body: '<b>发生了什么</b>在助手里贴了一张报错截图，它说看不到图片。<b>期望的结果</b>能读到图片，并根据图片回答。', name: 'Mia Chen', cur: 'planned', menu: true, note: '修复今天会发布，发布后告诉你。',
  sess: ses('Assistant image reading', '你 · orbit-ws01 · 2026年12月29日 14:32', '已合并', 'ok'),
  ups: up('收到，已经复现，安排在这周修。', '你 · 2026年12月29日 14:35 · 已读') + up('', '你 · 2026年12月29日 14:36 · 标记为已计划 · 已读') + up('找到原因了，修复正在测试。', '你的智能体 · <a>Assistant image reading</a> · 2026年12月29日 16:09 · 未读') })}</div>`;
const f3 = `<div class="win nar" style="width:460px;height:830px">${detail({ ...d1, back: true })}</div>`;
const note = (n, t, d) => `<div class="it"><span class="mk s">${n}</span><div><b>${t}</b>${d}</div></div>`;
writeFileSync(new URL('board.html', import.meta.url), `<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>User feedback: list and detail</title><style>
:root{--b:#dee0e3;--bs:#eceef1;--t1:#1f2329;--t2:#646a73;--t3:#8f959e;--t4:#a8acb3;--br:#3370ff;--bt:#eaf1ff}
*{box-sizing:border-box}body{margin:0;background:#e9ebef;color:var(--t1);font:14px/1.5 -apple-system,"PingFang SC",Inter,"Liberation Sans","WenQuanYi Zen Hei",sans-serif}
.board{width:1760px;padding:36px 40px 44px}.board>h1{margin:0 0 6px;font-size:27px}.lede{margin:0 0 22px;color:var(--t2);font-size:15px}.cap{margin:30px 0 10px;font-size:17px;font-weight:600}.cap small{margin-left:10px;color:var(--t2);font-size:13.5px;font-weight:400}
.two{display:flex;gap:40px}.win{display:flex;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 2px 14px #0002}
nav{flex:0 0 250px;padding:18px 12px;border-right:1px solid var(--bs)}.bk{color:var(--t2);font-size:13px;padding:4px 8px}nav h1{margin:10px 8px 8px;font-size:15px}nav h6{margin:12px 8px 4px;font-size:13px;color:var(--t2)}
.nr{display:flex;align-items:center;gap:10px;height:36px;padding:0 8px;border-radius:6px}.nr i{width:14px;height:14px;border:1.5px solid var(--t3);border-radius:4px}.nr span{flex:1}.nr small{color:var(--t3);font-size:12px}.nr u{width:7px;height:7px;margin-right:4px;border-radius:50%;background:#2ea121}.nr b{min-width:18px;border-radius:9px;background:var(--br);color:#fff;font-size:11px;line-height:18px;text-align:center}.nr.on{background:var(--bt);color:var(--br)}.nr.on i{border-color:var(--br)}
.list{position:relative;flex:0 0 400px;display:flex;flex-direction:column;border-right:1px solid var(--bs)}.lh{padding:22px 16px 14px;border-bottom:1px solid var(--bs)}.lh h2{margin:0 0 12px;font-size:18px}
.seg{display:inline-flex;padding:2px;border-radius:8px;background:#f1f1f4;color:var(--t2);font-size:13px}.seg span{padding:3px 8px;border-radius:6px;white-space:nowrap}.seg em{margin-left:4px;color:var(--t3);font-style:normal}.seg .on{background:#fff;color:var(--t1);box-shadow:0 1px 3px #0002}
.row{padding:12px 16px;border-bottom:1px solid var(--bs)}.row.sel{background:var(--bt)}.rt{font-weight:600;line-height:1.5}.rm{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:4px;color:var(--t3);font-size:12.5px;min-height:22px}
.k{display:inline-block;margin-right:7px;padding:1px 7px;border-radius:5px;font-size:11.5px;font-weight:400;line-height:1.5;vertical-align:1px;background:#fdeceb;color:#cf3b35}.k.request{background:var(--bt);color:var(--br)}.row.sel .k.request{background:#fff}
.st{padding:1px 9px;border-radius:10px;background:var(--bt);color:var(--br);font-size:12px;white-space:nowrap}.st.planned{background:#fff4e6;color:#c2710c}.st.resolved{background:#e8f6ec;color:#1a7f37}.st.declined{background:#f5f6f7;color:var(--t2)}
.det{flex:1;min-width:0;display:flex;flex-direction:column}.ds{flex:1;overflow:hidden}.dc{width:100%;max-width:840px;margin:0 auto;padding:0 40px}.ds .dc{padding-top:24px}
.dh{position:relative;display:flex;justify-content:space-between;align-items:flex-start;gap:20px}.dh h2{margin:0;font-size:20px;line-height:1.4}.dh h2 .k{vertical-align:3px}.dh p{margin:5px 0 0;color:var(--t2);font-size:12.5px}
.btn{flex:none;padding:5px 14px;border-radius:8px;background:var(--br);color:#fff;white-space:nowrap}.btn.off{background:#f5f6f7;color:var(--t4);box-shadow:inset 0 0 0 1px var(--b)}
.body{margin-top:18px;line-height:1.65}.body b{display:block;color:var(--t2);font-size:12px}.body b+b,.body b:not(:first-child){margin-top:9px}
.sec{position:relative;margin-top:22px;padding-top:16px;border-top:1px solid var(--bs)}.sec h3{margin:0 0 8px;font-size:13px}.none{margin:0;color:var(--t3);font-size:13px}
.se{display:flex;align-items:center;gap:12px;padding:6px 0}.se div{flex:1}.se b{display:block;font-weight:500}.se small,.up small{display:block;color:var(--t3);font-size:12.5px}.se i{width:8px;height:8px;border-radius:50%;background:var(--br)}.se i.ok{background:#1a7f37}.se .run{color:var(--br);font-size:12.5px}.se .ok{color:#1a7f37;font-size:12.5px}.se i.run,.se i.ok{font-size:0}.se em{color:var(--t3);font-style:normal}
.up{margin-bottom:13px;padding-left:12px;border-left:2px solid var(--b)}.up small{margin-top:2px}.up a{color:var(--br)}
.cmp{position:relative;margin:12px 0 22px;border:1px solid var(--b);border-radius:12px;padding:12px 14px}.ta{min-height:48px;color:var(--t4)}.ta.has{color:var(--t1)}.cb{display:flex;align-items:center;gap:14px;flex-wrap:wrap}.ac{position:relative;flex:none;display:flex;gap:8px}.sb{display:flex;align-items:center;gap:7px;padding:4px 11px;border:1px solid var(--b);border-radius:8px;white-space:nowrap}.sb em,.mn em{color:var(--t3);font-style:normal}.sb i,.mn i{width:8px;height:8px;border-radius:50%;background:var(--br)}.sb.planned i,.mn i.planned{background:#fa8c16}.mn i.resolved{background:#2ea121}.mn i.declined{background:var(--t4)}
.mn{position:absolute;z-index:3;left:0;top:38px;width:150px;padding:5px;border:1px solid var(--b);border-radius:10px;background:#fff;box-shadow:0 6px 20px #0002}.mn div{display:flex;align-items:center;gap:9px;padding:6px 9px;border-radius:6px}.mn .on{background:#f5f6f7}.mn em{margin-left:auto}
.hint{flex:1;color:var(--t3);font-size:12px;white-space:nowrap}
.nar .dc{padding-left:18px;padding-right:18px}.nar .bk{padding:0 0 10px}.nar .dh{flex-direction:column;gap:12px}
.mk{position:absolute;z-index:2;display:grid;place-items:center;width:22px;height:22px;border-radius:50%;background:#e5484d;color:#fff;font-size:12px;font-weight:700}.mk.s{position:static;flex:none}
.notes{display:grid;grid-template-columns:repeat(4,1fr);gap:24px;margin-top:18px}.it{display:flex;gap:10px;color:var(--t2);font-size:13.5px}.it b{display:block;color:var(--t1)}
</style></head><body><div class="board"><h1>用户反馈：左边列表，右边详情</h1><p class="lede">Admin → 用户反馈。Web，浅色主题。人名和邮箱是虚构的。</p>
<div class="cap">1 · 打开页面<small>默认选中第一条</small></div>${f1}
<div class="notes">${note(1, '问题列表', '按状态筛选，点一条就在右边打开，不离开页面。列表和详情各自滚动。')}${note(2, '问题详情', '标题、原文、截图和会话依次往下排，不再套卡片。状态在标题右边，点开就能改，选了立即生效。')}${note(3, '评论区在下面', '发给提交人的进展接在会话后面，按时间从旧到新。')}${note(4, '输入框固定在底部', '只写进展，不带状态。反馈再长也不用滚到底才能回复。')}</div>
<div class="two"><div><div class="cap">2 · 已有进展，正在改状态<small>筛选“全部”时，列表显示每条的状态；此处省略左侧导航</small></div>${f2}</div><div><div class="cap">3 · 窄窗口<small>一次只显示一列</small></div>${f3}</div></div>
</div></body></html>`);
