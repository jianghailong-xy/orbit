// Draws the iOS, macOS and Android frames of the board from one set of rows, so the words cannot differ by client.
(() => {
  const M = 'macOS · macos26-dev';
  const LOCKED = 'The Mac that runs macOS sandboxes is locked. Unlock it, then create the sandbox again';
  const STOP = 'Stopping this macOS sandbox deletes its files and installed programs.';
  const QUEUE = 'Reproduce the launchd restart loop on macOS 26', BUILD = 'Build OrbitKit on macOS 26', SAFARI = 'Check the Safari login page', GO = 'Run the runner-go tests on macOS', PKG = 'Try the pkg postinstall script';
  const gone = (name, why, ago) => ({ name, gone: 1, state: `Stopped${why ? `: ${why}` : ''} · Files deleted ${ago}` });
  const running = { name: BUILD, state: 'Running', act: 'Stop', sub: '1h 15m left' };
  const G = [gone(SAFARI, 'stopped by you', '45m ago'), gone(GO, 'its time ran out', '1h ago'), gone(PKG, '', '2h ago')];
  const STRIP = {
    running: { count: '1 running · 1 queued', fold: QUEUE, rows: [{ name: QUEUE, state: 'Queued', act: 'Stop waiting', sub: 'Waiting for room · position 2 · since 17:26' }, running, ...G] },
    resetting: { count: '2 running', rows: [{ name: QUEUE, state: 'Resetting' }, { name: BUILD, state: 'Stopping' }, G[0], G[1]] },
    locked: { count: '1 running', rows: [running, { name: QUEUE, state: 'Failed', sub: LOCKED }, G[0]] },
  };
  const BILL = {
    running: [{ name: BUILD, dot: 'live', state: 'Running · 1h 15m left', ch: '3 core-hours', pct: 100, stop: 1, meters: 1 }, { name: QUEUE, dot: 'wait', state: 'Queued · position 2', ch: '0 core-hours', pct: 0 }],
    resetting: [{ name: BUILD, dot: 'wait', state: 'Stopping', ch: '2.4 core-hours', pct: 100 }, { name: QUEUE, dot: 'wait', state: 'Resetting', ch: '1.27 core-hours', pct: 53 }],
  };
  const old = (name, why, ch, ran) => ({ name, dot: 'gone', gone: 1, state: `Stopped${why ? `: ${why}` : ''} · Files deleted on Dec 10, 2026`, ch, ran });
  const RUN = { name: BUILD, dot: 'live', state: 'Running · 1h 15m left', ch: '3 core-hours', ran: ['Started', '17:05'] };
  const HIST = {
    history: [{ name: QUEUE, dot: 'wait', state: 'Queued: waiting for room since 17:26', ch: '0 core-hours' }, RUN, old(SAFARI, 'stopped by you', '1 core-hour', ['Started', '16:50']), old(GO, 'its time ran out', '2 core-hours', ['Started', '16:20']), old(PKG, '', '1 core-hour', ['Started', '15:20'])],
    locked: [{ name: QUEUE, dot: 'bad', bad: `Failed: ${LOCKED}`, ch: '0 core-hours', ran: ['Made', '17:26'] }, RUN, old(SAFARI, 'stopped by you', '1 core-hour', ['Started', '16:50'])],
  };
  const svg = (d, s = 14, c = 'var(--t2)') => `<svg width="${s}" height="${s}" viewBox="0 0 16 16" fill="none" stroke="${c}" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  const rack = svg('<rect x="1.5" y="2.5" width="13" height="3.4" rx=".8"/><rect x="1.5" y="6.3" width="13" height="3.4" rx=".8"/><rect x="1.5" y="10.1" width="13" height="3.4" rx=".8"/>');
  const cloud = svg('<path d="M4.5 12.5h7a2.8 2.8 0 0 0 .4-5.6A4 4 0 0 0 4.2 7 2.8 2.8 0 0 0 4.5 12.5z"/>');
  const down = svg('<path d="M4 6l4 4 4-4"/>', 12), right = svg('<path d="M6 4l4 4-4 4"/>', 12), spin = svg('<path d="M8 2a6 6 0 1 1-5.2 3"/>', 12, 'var(--link)');
  const cross = '<svg width="13" height="13" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="var(--red)"/><path d="M5.6 5.6l4.8 4.8m0-4.8l-4.8 4.8" stroke="var(--bg)" stroke-width="1.6"/></svg>';
  const line = (...parts) => parts.filter(Boolean).join(' · ');

  const strip = (p, s) => {
    const icon = p === 'and' ? cloud : rack;
    const rows = s.rows.map((r) => {
      // iOS and Android put a discarded row's state on its second line (W10 board Q4); the Mac keeps it beside the name.
      const below = r.gone && p !== 'mac';
      return `<div class="br${r.gone ? ' gone' : ''}${r.act ? ' act' : ''}"><div class="hd"><span class="nm">${r.name}</span>${below ? '' : `<span class="s2">${r.state}</span>`}${r.act ? `<span class="lk">${r.act}</span>` : ''}</div><div class="sub">${line(M, r.sub, below && r.state)}</div></div>`;
    }).join('');
    const folded = s.fold ? `<div class="band"><div class="bh">${icon}<b>Sandboxes</b><span class="grow el lk">${s.fold}</span><span class="cnt">${s.count}</span>${spin}${right}</div></div>` : '';
    return `<div class="st">${folded}<div class="band"><div class="bh">${icon}<b>Sandboxes</b><span class="grow cnt">${s.count}</span>${down}</div>${rows}</div></div>`;
  };
  const meters = (ran, two) => `<div class="mt${two ? ' two' : ''}">${two ? '' : `<span>${ran ? `${ran[0]}<b>${ran[1]}</b>` : ''}</span>`}<span>CPU<b>4 cores</b></span><span>Memory<b>6 GB</b></span></div>`;
  const bar = (r, w) => `<span class="bar" style="${w}"><i style="width:${r.pct}%"></i></span>`;
  const bill = (p, rows) => `<div class="pg"><div class="sec">Running and pending</div><div class="cd">${rows.map((r) => {
    const btn = r.stop ? '<span class="btn">Stop</span>' : '';
    if (p === 'mac') return `<div class="it"><span class="dot ${r.dot}"></span><div><div class="ti el">${r.name}</div><div class="fa">${line(M, r.state)} · for <span class="u">a session</span></div></div><div class="row" style="align-items:center">${bar(r, 'width:56px')}<span class="ch" style="width:88px;text-align:right">${r.ch}</span><span style="width:46px;text-align:right">${btn}</span></div>${r.meters ? `<div style="grid-column:2/-1">${meters(null, 1)}</div>` : ''}</div>`;
    if (p === 'ios') return `<div class="it"><span class="dot ${r.dot}"></span><div style="grid-column:2/-1"><div class="ti">${r.name}</div><div class="fa">${line(M, r.state)} · for <span class="u">a session</span></div></div><div class="ft">${bar(r, 'width:46px')}<span class="ch grow">${r.ch}</span>${btn}</div></div>`;
    return `<div class="it"><span class="dot ${r.dot}"></span><div><div class="ti">${r.name}</div><div class="fa">${line(M, r.state)}</div><div class="se">for a session</div></div><div>${btn}</div><div style="grid-column:1/-1">${r.meters ? meters(null, 1) : ''}<div class="ft" style="margin-top:9px">${bar(r, 'flex:1')}<span class="ch">${r.ch}</span></div></div></div>`;
  }).join('')}</div></div>`;
  const history = (p, rows) => `<div class="pg"><div class="sec">History</div><div class="cd"><div class="it" style="display:flex;align-items:center;gap:9px">${p === 'and' ? '' : down}<span class="grow ti" style="font-weight:400">All sandboxes</span><span class="s2">${rows.length}</span>${p === 'and' ? down : ''}</div>${rows.map((r) => {
    const state = r.bad ? `<span class="bad">${r.bad}</span>` : r.state;
    if (p === 'and') return `<div class="it${r.gone ? ' gone' : ''}"><span class="dot ${r.dot}"></span><div><div class="ti">${r.name}</div><div class="fa">${state}</div><div class="fa" style="font-size:11px;margin:0">${M}</div>${meters(r.ran)}<div class="se" style="margin-top:3px">for a session</div><div class="se" style="font-weight:500;margin-top:5px">History</div></div><span class="dots">${r.gone ? '' : '⋮'}</span></div>`;
    const facts = `<div class="ti">${r.name}</div><div class="fa">${state} · ${M}</div>${meters(r.ran)}`;
    if (p === 'mac') return `<div class="it${r.gone ? ' gone' : ''}"><span class="dot ${r.dot}"></span><div>${facts}</div><span class="ch" style="width:92px;text-align:right">${r.ch}</span></div>`;
    return `<div class="it${r.gone ? ' gone' : ''}"><span class="dot ${r.dot}"></span><div style="grid-column:2/-1">${facts}</div><div class="ft"><span class="grow"></span><span class="se">History</span>${r.gone ? '' : '<span class="dots">···</span>'}</div></div>`;
  }).join('')}</div></div>`;
  const ask = (p, under, body) => `${under}<div class="scrim"></div><div class="al"><h5>Stop this sandbox?</h5><p>${body}</p><div class="bs"><span class="no">Cancel</span><span class="go">Stop</span></div></div>`;
  const refused = () => `<div class="cv"><div class="me">Build OrbitKit on macOS 26 in a sandbox.</div><div class="us">Used 1 tool <i>· 1 failed</i></div><div class="tool"><div class="th">${down}orbit · sandbox_create<small>macos</small>${cross}</div><div class="err"><em>ERROR</em>CONSOLE_LOCKED: ${LOCKED}.</div><div class="kv"><span>kind</span><span>macos</span><span>profile</span><span>macos26-dev</span><span>purpose</span><span>${BUILD}</span></div></div><div class="say">No macOS sandbox was created: the Mac that runs them is locked. Unlock it and tell me, and I will create the sandbox again.</div></div>`;

  const SCENES = {
    'panel-running': (p) => strip(p, STRIP.running), 'panel-resetting': (p) => strip(p, STRIP.resetting), 'panel-locked': (p) => strip(p, STRIP.locked),
    'panel-stop': (p) => ask(p, strip(p, { ...STRIP.running, fold: null }), STOP),
    'settings-running': (p) => bill(p, BILL.running), 'settings-resetting': (p) => bill(p, BILL.resetting),
    'settings-stop': (p) => ask(p, bill(p, BILL.running), `It stops adding core-hours. ${STOP}`),
    'settings-history': (p) => history(p, HIST.history), 'settings-locked': (p) => history(p, HIST.locked),
    'create-refused': refused,
  };
  const frame = (scene, p, theme) => `<div class="n ${p} ${theme}" data-frame="${scene}-${p}-${theme}">${SCENES[scene](p)}</div>`;
  for (const part of document.querySelectorAll('[data-scene]')) {
    const s = part.dataset.scene;
    const pair = (label, cells) => `<div class="b-lab">${label}</div>${cells}`;
    const web = ['light', 'dark'].map((t) => `<figure class="b-web ${t}"><img src="web/${s}-${t}.png"></figure>`).join('');
    const mac = ['light', 'dark'].map((t) => `<div class="b-cell">${frame(s, 'mac', t)}</div>`).join('');
    const phones = (p) => ['light', 'dark'].map((t) => frame(s, p, t)).join('');
    part.querySelector('h2').insertAdjacentHTML('afterend', `<div class="b-two">${pair('Web', web)}${pair('macOS', mac)}</div><div class="b-phones"><div><div class="b-lab">iOS</div><div class="b-ph">${phones('ios')}</div></div><div><div class="b-lab">Android</div><div class="b-ph">${phones('and')}</div></div></div>`);
  }
})();
