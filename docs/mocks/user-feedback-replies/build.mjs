// Writes board.html (the three ways) and final.html (the one chosen: boxes, and the sender can reply). Render each with ../guide-in-ask/capture/render.mjs.
import { writeFileSync } from 'node:fs';
const ST = { new: '新反馈', planned: '已计划', resolved: '已解决', declined: '不处理' };
const BOT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="8" width="16" height="11" rx="3"/><path d="M12 8V4.5M9 13v1.5M15 13v1.5"/><circle cx="12" cy="3.6" r="1"/></svg>';
const TRASH = '<svg class="tr" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 7h16M9 7V4h6v3M6.5 7l.8 13h9.4l.8-13"/></svg>';
const WHO = {
  mia: ['Mia Chen', '<i class="av mia">M</i>'],
  me: ['你', '<i class="av me">J</i>'],
  bot: ['你的智能体', `<i class="av bot">${BOT}</i>`],
  bo: ['Leo Wang', '<i class="av leo">L</i>'],
};
const S1 = '<a>钉钉助手模型与图片支持</a>';
const long1 = `你提的三项里，“换成公司账号的模型”已经上线，另外两项还没做。

怎么换：先确认公司账号的 API 密钥或账号池已经加到 Orbit，再打开“设置 → 集成 → 钉钉”，在“新会话使用的模型”里选它。之后机器人新发起的会话都会用它，正在进行的会话不变。

还没做的：边生成边显示、接收图片。目前发图片仍会收到“只能读取文字”的提示。`;
const long2 = `“在钉钉上发图片”现在也可以用了。

怎么用：私聊里直接发图片，或者图片和文字一起发，机器人会看着图片回复你。在已连接的群里，@机器人 并在同一条消息里带上图片即可。

限制：一条消息最多 9 张图片，每张不超过 25 MB。文件、语音和视频暂时还不支持。`;
const two = [
  { who: 'bot', at: '12月31日 11:03', from: S1, st: 'planned', text: long1 },
  { who: 'bot', at: '12月31日 13:29', from: S1, text: long2 },
];
const chip = (s) => `<span class="st ${s}">${ST[s]}</span>`;
const mk = (n, s) => `<span class="mk" style="${s}">${n}</span>`;
const report = '<div class="body"><b>目前的困难</b>钉钉助手目前用的是默认模型，想换成公司账号的模型；回复不能边生成边显示；在钉钉上发图片会收到 “Orbit reads text messages only for now…”<b>我想要的</b>能换成公司账号的模型；回复能边生成边显示；能接收我发的图片</div>';
const head = (meta) => `<div class="hd"><div><h2><span class="k">功能需求</span>钉钉助手支持换公司账号模型、流式回复和接收图片</h2>${meta}</div><span class="sel ${'planned'}">已计划<em>▾</em></span><span class="btn">新建会话</span></div>`;
const oldMeta = '<p class="meta">Mia Chen · mia@example.com · 2026年12月30日 11:41 · Sessions · web/0.2.5-beta.7</p>';
const sess = '<div class="sec"><h3>会话</h3><div class="se"><u></u><div><b>钉钉助手模型与图片支持</b><small>你 · orbit-ws01 · 2026年12月30日 11:45</small></div><span>运行中</span><em>›</em></div></div>';
const cmp = (hint = 'Mia Chen 会看到每条进展。', ph = '写一条进展…') => `<div class="cmp"><div class="ta">${ph}</div><div class="cb"><span>${hint}</span><span class="btn off">发送进展</span></div></div>`;
const win = (inner, foot = cmp(), style = '') => `<div class="win" style="${style}"><div class="scroll">${inner}</div>${foot}</div>`;

// A: forum replies
const post = ({ who, at, from, st, text, hover, extra = '' }) => `<article class="po${hover ? ' hov' : ''}">${WHO[who][1]}<div class="pb"><header><b>${WHO[who][0]}</b><time>${at}</time>${from ? `<span class="fr">来自 ${from}</span>` : ''}${st ? chip(st) : ''}${hover ? TRASH : ''}</header><div class="tx">${text}</div></div>${extra}</article>`;
const event = ({ who, at, st }) => `<div class="ev">${WHO[who][1]}<span><b>${WHO[who][0]}</b> 标记为 ${chip(st)}<time>${at}</time></span></div>`;
const seen = (t) => `<div class="seen"><span>${t}</span></div>`;
const op = (m = '') => `<div class="op">${WHO.mia[1]}<div><b>Mia Chen</b><small>mia@example.com · 2026年12月30日 11:41 · Sessions · web/0.2.5-beta.7</small></div>${m}</div>`;
const secA = (n, inner, right = '') => `<div class="sec th"><h3>进展<small>${n}</small>${right}</h3>${inner}</div>`;

const now = win(head(oldMeta) + report + sess + `<div class="sec"><h3>发给 Mia Chen 的进展</h3>${two.map((u) => `<div class="old"><div>${u.text}<small>你的智能体 · ${u.from} · 2026年${u.at}${u.st ? ' · 标记为已计划' : ''} · 未读</small></div>${TRASH}</div>`).join('')}</div>`);
const A = win(head(op(mk(1, 'left:-38px;top:5px'))) + report + sess + secA(2, mk(2, 'left:-38px;top:56px') + two.map((u) => post(u)).join(''), `<span class="un">${mk(3, 'left:-30px;top:-3px')}Mia Chen 还没看</span>`));

// B: boxed comments on a timeline
const box = (u) => `<div class="bx"><header>${WHO[u.who][1]}<b>${WHO[u.who][0]}</b><time>${u.at}</time><span class="fr">来自 ${u.from}</span>${TRASH}</header><div class="tx">${u.text}</div></div>`;
const evB = (u) => `<div class="eb"><i class="dot ${u.st}"></i><b>${WHO[u.who][0]}</b> 标记为 ${chip(u.st)}<time>${u.at}</time></div>`;
const B = win(`<div class="sec first"><h3>进展<small>2</small></h3><div class="rail">${box(two[0])}${evB(two[0])}${box(two[1])}</div></div>`);
// C: chat
const bub = (u) => `<div class="bu"><small>${WHO[u.who][0]} · ${u.at}${u.st ? ' · 标记为已计划' : ''}</small><div>${u.text}</div></div>`;
const C = win(`<div class="sec first"><h3>进展<small>2</small></h3>${two.map(bub).join('')}<p class="rd">未读</p></div>`);

// A, a longer thread
const mixed = win(secA(5, [
  post({ who: 'me', at: '12月30日 11:52', text: '收到，三项我们分开做，先做换模型。' }),
  event({ who: 'me', at: '12月30日 11:53', st: 'planned' }),
  post({ who: 'bot', at: '12月31日 11:03', from: S1, text: '“换成公司账号的模型”已经上线。打开“设置 → 集成 → 钉钉”，在“新会话使用的模型”里选它。', hover: true, extra: mk(4, 'right:-38px;top:12px') }),
  `<div class="rel">${mk(5, 'left:-38px;top:-2px')}${seen('Mia Chen 看到这里')}</div>`,
  post({ who: 'bot', at: '12月31日 13:29', from: S1, text: '“在钉钉上发图片”现在也可以用了。一条消息最多 9 张图片，每张不超过 25 MB。' }),
  post({ who: 'bo', at: '12月31日 14:10', text: '“边生成边显示”排在下周。' }),
].join('')).replace('sec th', 'sec th first'));
const two_way = win(secA(4, [
  post({ who: 'bot', at: '12月31日 13:29', from: S1, text: '“在钉钉上发图片”现在也可以用了。一条消息最多 9 张图片，每张不超过 25 MB。' }),
  post({ who: 'mia', at: '12月31日 14:02', text: '图片可以了，谢谢！群里发图片还是没有反应，我 @ 了机器人。' }).replace('</b>', '</b><span class="tag">提交人</span>'),
  post({ who: 'me', at: '12月31日 14:20', text: '图片要和 @ 在同一条消息里。分开发的情况我们也会支持。' }),
  event({ who: 'me', at: '12月31日 14:21', st: 'resolved' }),
].join('')).replace('sec th', 'sec th first'), cmp('Mia Chen 会看到，也可以回复。', '回复 Mia Chen…').replace('发送进展', '回复'));
const phone = win(`<h2 class="ph"><span class="k">功能需求</span>钉钉助手支持换公司账号模型、流式回复和接收图片</h2>${op()}<div class="gap"></div>` + secA(2, two.map((u, i) => post({ ...u, text: i ? '“在钉钉上发图片”现在也可以用了。一条消息最多 9 张图片，每张不超过 25 MB。' : '“换成公司账号的模型”已经上线，另外两项还没做。打开“设置 → 集成 → 钉钉”，在“新会话使用的模型”里选它。' })).join(''), '<span class="un">Mia Chen 还没看</span>'), cmp(), 'padding-inline:18px');

const css = `*{box-sizing:border-box}body{margin:0;background:#e9ebef;color:#1f2329;font:14px/1.6 Inter,"Noto Sans CJK SC","Noto Sans SC","PingFang SC",sans-serif}
.board{width:1760px;padding:44px 48px 56px}h1{margin:0;font-size:28px;font-weight:600}.lead{margin:6px 0 0;color:#646a73;font-size:15px}
.row{display:grid;gap:32px;margin-top:36px}.r2{grid-template-columns:1fr 1fr}.r3{grid-template-columns:1fr 1fr 400px}
.cap{margin:0 0 12px;font-size:17px;font-weight:600}.cap small{margin-left:10px;color:#646a73;font-size:14px;font-weight:400}.cap .rec{margin-left:10px;padding:2px 9px;border-radius:10px;background:#1a7f37;color:#fff;font-size:12px;font-weight:500;vertical-align:2px}
.col{display:flex;flex-direction:column}.win{flex:1;display:flex;flex-direction:column;padding:24px 48px 22px;border-radius:12px;background:#fff;box-shadow:0 2px 12px #1f232918}.scroll{flex:1}
.hd{display:flex;align-items:flex-start;gap:8px;margin-bottom:16px}.hd>div:first-child{flex:1}h2{margin:0;font-size:20px;line-height:1.4;font-weight:600}.ph{font-size:18px;margin-bottom:12px}
.k{display:inline-block;margin-right:8px;padding:1px 7px;border-radius:5px;background:#eaf1ff;color:#3370ff;font-size:11.5px;font-weight:400;line-height:1.5;vertical-align:3px}
.meta{margin:4px 0 0;color:#646a73;font-size:12.5px}.btn{flex:none;padding:4px 15px;border:1px solid #3370ff;border-radius:7px;background:#3370ff;color:#fff}.btn.off{border-color:#dee0e3;background:#f5f6f7;color:#a8acb3}
.sel{flex:none;display:flex;align-items:center;gap:8px;padding:4px 11px;border:1px solid #dee0e3;border-radius:7px}.sel:before{content:"";width:8px;height:8px;border-radius:50%;background:#fa8c16}.sel em{color:#8f959e;font-style:normal;font-size:11px}
.body{line-height:1.65}.body b{display:block;margin-top:6px;color:#646a73;font-size:12px}.sec{position:relative;margin-top:20px;padding-top:15px;border-top:1px solid #eceef1}.sec.first{margin:0;padding:0;border:0}
h3{display:flex;align-items:baseline;margin:0 0 8px;font-size:13px;font-weight:600}h3 small{margin-left:6px;color:#8f959e;font-size:13px;font-weight:400}.un{position:relative;margin-left:auto;color:#8f959e;font-size:12.5px;font-weight:400}
.se{display:flex;align-items:center;gap:12px}.se u{width:8px;height:8px;border-radius:50%;background:#3370ff}.se div{flex:1}.se b{display:block;font-weight:500}.se small{color:#8f959e;font-size:12.5px}.se span{color:#3370ff;font-size:12.5px}.se em{color:#8f959e;font-style:normal}
a{color:#3370ff}.tr{flex:none;width:15px;height:15px;color:#8f959e}
.old{display:flex;gap:6px;margin-bottom:12px;padding:1px 0 1px 11px;border-left:2px solid #dee0e3;line-height:1.5}.old>div{flex:1;white-space:pre-wrap}.old small{display:block;margin-top:3px;color:#8f959e;font-size:12px;white-space:normal}
.cmp{margin-top:20px;padding:10px 14px 12px;border:1px solid #dee0e3;border-radius:12px}.ta{height:42px;color:#a8acb3}.cb{display:flex;align-items:center;justify-content:space-between;gap:12px;color:#8f959e;font-size:12px}.cb .btn{font-size:14px}
.av{flex:none;display:grid;place-items:center;width:32px;height:32px;border-radius:50%;color:#fff;font:600 13px/1 Inter,sans-serif}.av.mia{background:#8a63d2}.av.me{background:#3370ff}.av.leo{background:#0f8f7e}.av.bot{border-radius:9px;background:#eaf1ff;color:#3370ff}.av svg{width:19px}
.op{position:relative;display:flex;align-items:center;gap:10px;margin-top:10px}.op b{display:block;line-height:1.4;font-weight:600}.op small{display:block;color:#8f959e;font-size:12.5px;line-height:1.4}.gap{height:2px}
.po{position:relative;display:flex;gap:12px;padding:14px 0}.po+.po,.ev+.po{border-top:1px solid #eceef1}.th h3{margin-bottom:0}.pb{flex:1;min-width:0}.pb header{display:flex;align-items:center;flex-wrap:wrap;gap:0 8px;min-height:22px;line-height:22px}.pb header b{font-weight:600}time,.fr{color:#8f959e;font-size:12.5px}.pb header .tr{margin-left:auto}
.tx{margin-top:4px;white-space:pre-wrap;line-height:1.65}.st{display:inline-flex;align-items:center;gap:5px;padding:0 8px;border-radius:9px;background:#fff4e6;color:#c2710c;font-size:12px;line-height:19px;font-weight:500}.st.resolved{background:#e8f6ec;color:#1a7f37}
.ev{display:flex;align-items:center;gap:12px;padding:11px 0;border-top:1px solid #eceef1;color:#646a73;font-size:13px}.ev .av{width:22px;height:22px;margin:0 5px;font-size:10px}.ev b{color:#1f2329;font-weight:600}.ev time{margin-left:8px}
.hov{margin:0 -12px;padding-inline:12px!important;border-radius:8px;background:#f7f8f9}.rel{position:relative}.seen{display:flex;align-items:center;gap:12px;color:#8f959e;font-size:12px}.seen:before,.seen:after{content:"";flex:1;height:1px;background:#dee0e3}
.tag{padding:0 7px;border-radius:5px;background:#f0f1f3;color:#646a73;font-size:11.5px;line-height:18px}
.rail{position:relative}.rail:before{content:"";position:absolute;left:20px;top:0;bottom:0;width:2px;background:#eceef1}.bx{position:relative;overflow:hidden;border:1px solid #dee0e3;border-radius:9px;background:#fff}.bx header{display:flex;align-items:center;gap:8px;padding:7px 12px;border-bottom:1px solid #eceef1;background:#f7f8f9}.bx .av{width:22px;height:22px;border-radius:6px}.bx .av svg{width:14px}.bx .tr{margin-left:auto}.bx .tx{margin:0;padding:12px 14px}
.eb{position:relative;display:flex;align-items:center;gap:7px;padding:14px 0 14px 40px;color:#646a73;font-size:13px}.eb b{color:#1f2329}.dot{position:absolute;left:15px;width:12px;height:12px;border:2px solid #fff;border-radius:50%;background:#fa8c16}
.bu{max-width:84%;margin:0 0 16px auto}.bu small{display:block;margin-bottom:4px;color:#8f959e;font-size:12px;text-align:right}.bu div{padding:10px 14px;border-radius:12px 12px 3px;background:#eaf1ff;white-space:pre-wrap}.rd{margin:-10px 0 0;color:#8f959e;font-size:12px;text-align:right}
.mk{position:absolute;z-index:2;display:grid;place-items:center;width:22px;height:22px;border-radius:50%;background:#e5484d;color:#fff;font:600 12px/1 Inter,sans-serif}
.notes{display:grid;grid-template-columns:repeat(5,1fr);gap:28px;margin-top:26px}.notes div{position:relative;padding-left:32px;color:#646a73;font-size:13.5px}.notes b{display:block;color:#1f2329}.notes .mk{left:0;top:0}
.why{margin:12px 0 0;color:#646a73;font-size:13.5px}`;
const col = (cap, sub, w, why = '', rec = '') => `<div class="col"><p class="cap">${cap}${rec}<small>${sub}</small></p>${w}${why && `<p class="why">${why}</p>`}</div>`;
const note = (n, b, t) => `<div><span class="mk">${n}</span><b>${b}</b>${t}</div>`;
writeFileSync(new URL('board.html', import.meta.url), `<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>User feedback: replies</title><style>${css}</style></head><body><div class="board">
<h1>用户反馈：进展改成论坛回帖</h1><p class="lead">Admin → 用户反馈的详情栏。Web，浅色主题。人名和邮箱是虚构的。</p>
<div class="row r2">${col('现在', '竖线加正文，谁写的排在最后', now)}${col('方案 A · 论坛回帖', '先看到谁、什么时候，再看内容', A, '', '<span class="rec">推荐</span>')}</div>
<div class="notes">${note(1, '原帖有作者', '提交人的头像和名字放在标题下，反馈就是第一帖。')}${note(2, '每条是一帖', '头像、名字、时间在上，正文在下，帖子之间一条细线。人是圆头像，智能体是方图标。改状态的那条带状态标签。')}${note(3, '已读只说一次', '不再每条写“未读”。全没看时写在标题右边。')}${note(4, '删除平时不显示', '鼠标移上去或键盘选中时才出现；触屏上一直显示。')}${note(5, '看到哪里', '看过一部分时，在已读和未读之间画一条线。')}</div>
<div class="row r3">${col('A · 较长的讨论', '多人、只改状态、看过一部分', mixed)}${col('A+ · 提交人也能回复', '可选，要改服务端', two_way, '现在提交人只能看，不能回。要做到这样，提交人的反馈卡片也要加回复框，管理员这边要有新回复提醒。')}${col('A · 窄窗口', '', phone)}</div>
<div class="row r2">${col('方案 B · GitHub 评论框', '每条一个带标题栏的框，状态变化串在时间线上', B, '边界最清楚，适合很长的讨论；但框多，和这页不套卡片的样子不一致。')}${col('方案 C · 聊天气泡', '管理员在右，提交人在左', C, '像对话；但进展常是长段说明，气泡窄、读着累，而且现在只有一边在说话。')}</div>
</div></body></html>`);

// The chosen way: B, with the sender replying.
const bx = ({ who, at, from, text, name, tag = '', trash = true, sender = who === 'mia', dot = '' }) => `<div class="bx${sender ? ' from' : ''}"><header>${WHO[who][1]}<b>${name ?? WHO[who][0]}</b>${tag}<time>${at}</time>${from ? `<span class="fr">来自 ${from}</span>` : ''}${dot}${trash ? TRASH : ''}</header><div class="tx">${text}</div></div>`;
const ev = (who, at, st, name) => `<div class="eb"><i class="dot ${st}"></i><b>${name ?? WHO[who][0]}</b> 标记为 ${chip(st)}<time>${at}</time></div>`;
const tag = '<span class="tag">提交人</span>';
const gap = '<div class="g"></div>';
const wrote = '“在钉钉上发图片”现在也可以用了。私聊里直接发图片；在群里 @机器人 并在同一条消息里带上图片。一条消息最多 9 张，每张不超过 25 MB。';
const asks = '私聊发图片可以了，谢谢！群里还是没有反应：我先发图片，再 @ 机器人问它，它说没看到图。';
const says = '群里要把图片和 @ 放在同一条消息里。分开发的情况我们记下了，会一起支持。';
const RED = '<s class="red"></s>';
const lrow = (sel, k, title, meta, dot) => `<div class="lr${sel ? ' on' : ''}"><div>${dot ? RED : ''}<span class="k${k === '问题' ? ' bug' : ''}">${k}</span>${title}</div><small>${meta}</small></div>`;
const list = `<aside class="ls"><h4>用户反馈</h4><h6>新反馈</h6>${lrow(0, '问题', '会话列表滚动到底部后不再加载', 'Leo Wang · 5 小时前 · 2 张截图')}<h6>已计划</h6>${lrow(1, '功能需求', '钉钉助手支持换公司账号模型、流式回复和接收图片', 'Mia Chen · 昨天 · 1 个会话')}${lrow(0, '功能需求', '云盘文件支持批量下载', 'Omar Diaz · 2 天前')}<h6>已解决</h6><div class="rel">${mk(1, 'left:-32px;top:10px')}${lrow(0, '问题', '深色模式下代码块看不清', '<em>新回复</em> · Nora Lin · 3 天前', 1)}</div></aside>`;
const nav = '<nav><h4>Admin</h4><h6>账号</h6><p>用户<small>42</small></p><p>登录</p><h6>支持</h6><p class="on">用户反馈<b>2</b></p><p>帮助反馈</p><h6>服务器</h6><p>邮件</p><p>沙箱</p><p>应用</p></nav>';
const thread = `<div class="sec"><h3>讨论<small>4</small></h3><div class="rail">${bx({ who: 'bot', at: '12月31日 11:03', from: S1, text: '“换成公司账号的模型”已经上线，另外两项还没做。打开“设置 → 集成 → 钉钉”，在“新会话使用的模型”里选它。' })}${ev('bot', '12月31日 11:03', 'planned')}${bx({ who: 'bot', at: '12月31日 13:29', from: S1, text: wrote })}${gap}<div class="rel">${mk(2, 'left:-34px;top:7px')}${bx({ who: 'mia', at: '12月31日 14:02', text: asks, tag, trash: false, dot: '<span class="nw">新</span>' })}</div>${gap}<div class="rel">${mk(3, 'left:-34px;top:7px')}${bx({ who: 'me', at: '12月31日 14:20', text: says })}</div><p class="rd2">Mia Chen 还没看</p></div></div>`;
const adminCmp = cmp('Mia Chen 会看到，也可以回复。', '回复 Mia Chen…').replace('发送进展', '回复');
const full = `<div class="app">${nav}${list}<main><div class="scroll">${head(oldMeta)}${report}${sess}${thread}</div>${adminCmp}</main></div>`;

const line = (mine, at, text, fresh = '') => `<div class="bx sm${mine ? ' from' : ''}"><header><b>${mine ? '你' : '管理员'}</b><time>${at}</time>${fresh ? '<span class="nw">新</span>' : ''}</header><div class="tx">${text}</div></div>`;
const evs = (at, st) => `<div class="eb sm"><i class="dot ${st}"></i>标记为 ${chip(st)}<time>${at}</time></div>`;
const card = (body, reply, st = 'planned') => `<div class="card"><div class="ct"><div><small>你提的功能需求</small><b>钉钉助手支持换公司账号模型、流式回复和接收图片</b></div>${chip(st)}</div><div class="cd">${body}</div>${reply}<div class="cf"><span>12月30日 11:41 发送</span><a>查看发送的内容</a></div></div>`;
const panel = (inner) => `<div class="pn"><div class="pt"><i>✦</i><b>Orbit 助手</b><span>＋&ensp;◷&ensp;✕</span></div><div class="pi">${inner}</div><div class="ask">继续提问…</div></div>`;
const small = '<div class="rp">回复…</div>';
const typing = `<div class="rp open">${asks}<div><span>管理员会看到</span><span class="btn">回复</span></div></div>`;
const more = '<a class="mo">查看更早的 2 条</a>';
const p1 = panel(card(`<div class="rel">${mk(4, 'left:-46px;top:-2px')}${more}</div>${line(false, '13:29', wrote, 1)}`, `<div class="rel">${mk(5, 'left:-46px;top:6px')}${small}</div>`));
const p2 = panel(card(more + line(false, '13:29', wrote), typing));
const p3 = panel(card(`<a class="mo">查看更早的 3 条</a>${line(true, '14:02', asks)}${gap}${line(false, '14:20', says, 1)}${evs('14:21', 'resolved')}`, small, 'resolved'));
const me = (t) => `<div class="q">${t}</div>`;
const ai = (t) => `<div class="an">${t}</div>`;
const title = '钉钉助手支持换公司账号模型、流式回复和接收图片';
const said = '私聊发图片可以了。群里先发图片、再 @ 机器人提问时，机器人说没看到图片。';
const draftCard = `<div class="card"><div class="ch"><b>回复管理员</b><span>由助手起草</span></div><small class="re">关于：${title}</small><p class="dt">${said}</p><div class="cf act"><span>不发送</span><span>编辑</span><span class="btn">确认并发送</span></div></div>`;
const c1 = panel(me('跟他们说一下，私聊发图可以了，但群里先发图再 @ 它，它说没看到') + ai('我起草了一条回复，确认后才会发给管理员。') + `<div class="rel">${mk(6, 'left:-32px;top:9px')}${draftCard}</div>`);
const c2 = panel(me('跟他们说一下，私聊发图可以了，但群里先发图再 @ 它，它说没看到') + ai('我起草了一条回复，确认后才会发给管理员。') + `<div class="rel">${mk(7, 'left:-32px;top:9px')}<div class="card"><div class="ch ok"><b>✓ 已回复管理员</b><span>14:02</span></div><small class="re">关于：${title}</small><p class="dt">${said}</p><div class="cf"><span></span><a>查看讨论</a></div></div></div>`);
const c3 = panel(me('帮我回复管理员：还是不行') + `<div class="rel">${mk(8, 'left:-32px;top:0')}${ai('你有两条反馈，要回复哪一条？')}</div><div class="op2">${title}<small>已计划 · 13:29 有新进展</small></div><div class="op2">助手读不到我贴的图片<small>已解决 · 昨天</small></div>`);
const css2 = `.q{width:fit-content;max-width:86%;margin:0 0 14px auto;padding:8px 12px;border-radius:12px 12px 3px;background:#eaf1ff}.an{margin-bottom:10px}.ch{display:flex;justify-content:space-between;margin:-12px -14px 10px;padding:8px 14px;border-bottom:1px solid #eceef1;border-radius:10px 10px 0 0;background:#f7f8f9}.ch span{color:#8f959e;font-size:12px}.ch.ok b{color:#1a7f37}.re{color:#8f959e;font-size:12px}.dt{margin:4px 0 0;line-height:1.55}.cf.act{justify-content:flex-end;align-items:center;gap:16px}.act .btn{padding:3px 12px;font-size:13px}.op2{margin-bottom:8px;padding:9px 13px;border:1px solid #dee0e3;border-radius:9px}.op2 small{display:block;color:#8f959e;font-size:12px}
.app{display:flex;border-radius:12px;background:#fff;box-shadow:0 2px 12px #1f232918;overflow:hidden}.app nav{width:210px;padding:22px 12px;border-right:1px solid #eceef1}.app h4{margin:0 8px 10px;font-size:18px;font-weight:600}.app h6{margin:14px 8px 4px;color:#8f959e;font-size:12.5px;font-weight:400}.app nav p{display:flex;align-items:center;justify-content:space-between;margin:0;padding:6px 10px;border-radius:7px}.app nav p.on{background:#eaf1ff;color:#3370ff}.app nav p b{display:grid;place-items:center;min-width:19px;height:19px;border-radius:10px;background:#3370ff;color:#fff;font-size:11.5px}.app nav small{color:#8f959e}
.ls{width:400px;padding:22px 14px 22px 36px;border-right:1px solid #eceef1}.lr{padding:9px 10px;border-bottom:1px solid #f5f6f7;border-radius:6px}.lr.on{background:#eaf1ff}.lr.on .k{background:#fff}.lr small{color:#8f959e;font-size:12.5px}.lr em{color:#cf3b35;font-style:normal}.k.bug{background:#fdeceb;color:#cf3b35}.lr .k{vertical-align:1px}.red{display:inline-block;width:8px;height:8px;margin-right:7px;border-radius:50%;background:#e5484d;vertical-align:1px}
.app main{flex:1;display:flex;flex-direction:column;padding:24px 80px 22px}.g{height:14px}.bx.from{border-color:#bcd0ff}.bx.from header{border-color:#d6e2ff;background:#eaf1ff}.bx .av.mia,.bx .av.me{border-radius:50%;font-size:10px}.bx .tr{margin-left:auto}.nw{padding:0 6px;border-radius:5px;background:#e5484d;color:#fff;font-size:11px;line-height:17px}.rd2{position:relative;margin:0;padding:6px 0 0;background:#fff;color:#8f959e;font-size:12px;text-align:right}.dot.resolved{background:#2ea121}
.pn{display:flex;flex-direction:column;flex:1;border-radius:12px;background:#fff;box-shadow:0 2px 12px #1f232918}.pt{display:flex;align-items:center;gap:8px;padding:13px 18px;border-bottom:1px solid #eceef1}.pt i{color:#3370ff;font-style:normal}.pt span{margin-left:auto;color:#646a73}.pi{flex:1;padding:18px 26px 18px 34px}.ask{margin:0 18px 16px;padding:10px 15px;border:1px solid #dee0e3;border-radius:14px;color:#a8acb3}
.card{padding:12px 14px 0;border:1px solid #dee0e3;border-radius:10px;font-size:13px}.ct{display:flex;align-items:flex-start;gap:10px}.ct>div{flex:1}.ct small{display:block;color:#8f959e;font-size:12px}.ct b{font-size:14px;font-weight:600;line-height:1.4}.ct .st{flex:none}.cd{position:relative;margin-top:10px}.mo{display:block;margin-bottom:8px;font-size:12px}.bx.sm header{padding:4px 10px}.bx.sm .tx{padding:8px 10px;line-height:1.5}.eb.sm{padding:10px 0 0 22px;font-size:12px}.eb.sm .dot{left:2px}
.rp{margin-top:10px;padding:7px 11px;border:1px solid #dee0e3;border-radius:8px;color:#a8acb3}.rp.open{border-color:#3370ff;color:#1f2329}.rp.open div{display:flex;align-items:center;justify-content:space-between;margin-top:10px;color:#8f959e;font-size:12px}.rp .btn{padding:2px 12px}.cf{display:flex;justify-content:space-between;margin:12px -14px 0;padding:8px 14px;border-top:1px solid #eceef1;color:#8f959e;font-size:12px}
.notes{row-gap:22px}.p3{grid-template-columns:repeat(3,1fr)}.rules{width:100%;margin-top:36px;border-collapse:collapse;border-radius:12px;background:#fff;overflow:hidden}.rules td{padding:11px 20px;border-top:1px solid #eceef1;color:#646a73}.rules td:first-child{width:220px;color:#1f2329;font-weight:600}`;
const rule = (a, b) => `<tr><td>${a}</td><td>${b}</td></tr>`;
writeFileSync(new URL('final.html', import.meta.url), `<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>User feedback: a discussion</title><style>${css}${css2}</style></head><body><div class="board">
<h1>用户反馈：评论框，提交人也能回复</h1><p class="lead">方案 B 的完整设计。Web，浅色主题。人名和邮箱是虚构的。</p>
<div class="row">${col('管理员 · 用户反馈', '打开的这条已回答；下面 Nora Lin 的还没打开', full)}</div>
<div class="row r3 p3">${col('提交人 · 收到新进展', '方式一：在卡片上回复', p1)}${col('提交人 · 正在回复', '点一下回复框就展开', p2)}${col('提交人 · 又收到回答', '两边的话按时间排', p3)}</div>
<div class="row r3 p3">${col('提交人 · 在聊天里说', '方式二：让助手代写', c1)}${col('提交人 · 确认后', '', c2)}${col('提交人 · 有好几条反馈', '分不清时先问', c3)}</div>
<div class="notes">${note(1, '新回复提醒', '列表里有红点和“新回复”。左侧导航的数字 = 新反馈 + 有新回复的反馈。')}${note(2, '提交人的框是蓝色', '名字后写“提交人”，和管理员、智能体的灰框分开。')}${note(3, '一条线串起来', '改状态是线上的一行。提交人看到哪里，就在那条下面写一次。')}${note(4, '从旧到新', '卡片原来是新的在上；有来有回后改成新的在下，早的收起。')}${note(5, '回复框常在', '已解决、不处理的反馈也能回复。')}${note(6, '确认后才发出', '助手按聊天内容起草，写明回复的是哪条反馈。可以改，也可以不发。')}${note(7, '进同一个讨论', '发出后和卡片上写的回复一样，管理员那边看不出区别。')}${note(8, '不猜', '有好几条反馈又没说清时，助手先问；在哪个对话里说都可以。')}</div>
<table class="rules">${[
  rule('新回复何时消失', '任一管理员打开这条反馈后，对所有管理员都消失'),
  rule('回复会改状态吗', '不会。已解决的反馈收到回复后仍是已解决，靠红点提醒；要不要重新处理由管理员决定'),
  rule('提交人看到谁', '只写“管理员”，不写名字，也不写是不是智能体，和现在一样'),
  rule('什么时候起草', '提交人要求转告管理员，或明显在回应某条进展时。普通提问照常回答，不起草'),
  rule('能写什么', '只有文字，每条最多 1000 字'),
  rule('删除', '管理员能删管理员和智能体写的，不能删提交人的回复'),
  rule('智能体', '从反馈新建会话时，把讨论一起带上；已经在运行的会话不会自动收到新回复'),
  rule('这次不做', '回复里带图片、邮件和手机通知、Mac / iPhone / Android（它们还没有助手）'),
].join('')}</table>
</div></body></html>`);
