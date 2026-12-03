/* The board's pages, drawn with the console's own class names (AdminModelTiersPage, SettingsBlocks, ui/*) so the
   linked stylesheets paint them. mt- classes are what the design adds. All figures are sample data. */
'use strict';

const I = (name) => window.ICONS[name];
const SIZES = ['S', 'M', 'L', 'XL'];

/* ---- shipped pieces ---- */
const btn = (label, { variant = 'default', size = 'small', icon, aria, disabled, cls = '', id } = {}) =>
  `<button type="button" class="orbit-button orbit-button-${variant} orbit-button-${size}${label ? '' : ' orbit-button-icon-only'} ${cls}"${aria ? ` aria-label="${aria}"` : ''}${disabled ? ' disabled' : ''}${id ? ` id="${id}"` : ''}>${icon ? `<span class="orbit-button-icon">${I(icon)}</span>` : ''}${label ? `<span>${label}</span>` : ''}</button>`;
const sw = (on, { disabled, label } = {}) =>
  `<span role="switch" class="orbit-switch" data-size="middle" aria-label="${label}" aria-checked="${on}" ${on ? 'data-checked' : 'data-unchecked'}${disabled ? ' data-disabled aria-disabled="true"' : ''}><span class="orbit-switch-thumb" ${on ? 'data-checked' : 'data-unchecked'}${disabled ? ' data-disabled' : ''}></span></span>`;

/* ---- the three switches and the tier lines ---- */
const SWITCHES = [
  ['Adaptive tiers', 'Judges each model by how its first runs go and changes this table. Off: nothing is judged or drawn, and routing uses the table as it stands.'],
  ['Tier trials', 'Tries a model one tier above its top on 1 in 10 eligible tasks of that tier.'],
  ['Own-tier exploration', 'Gives 1 in 10 eligible tasks of an explored tier to a model that holds the tier, so every model gets judged.'],
];
function switchCard([adaptive, trials, explore], ids = false) {
  const on = [adaptive, trials, explore];
  return `<div class="settings-card">${SWITCHES.map(([title, text], i) => `
    <div class="settings-row"${ids ? ` id="sw-${i}"` : ''}><div class="settings-row-text"><div class="settings-row-title">${title}</div>
    <div class="settings-row-description">${text}</div></div>
    <div class="settings-row-control">${sw(on[i], { label: title, disabled: i > 0 && !adaptive })}</div></div>`).join('')}</div>`;
}
const TIER_LINES = [
  ['Tier S', '8.3 eligible first runs a day; explored', 'No model is being tried at S'],
  ['Tier M', '30.8 eligible first runs a day; explored', 'No model is being tried at M'],
  ['Tier L', '26.9 eligible first runs a day; explored', 'Trying Gemini 4 Hydrogen at L'],
  ['Tier XL', '1.2 eligible first runs a day; not explored below 4', 'No model is being tried at XL'],
];
function tierStrip({ trials = true, explore = true, id } = {}) {
  return `<div class="mt-tiers"${id ? ` id="${id}"` : ''}>${TIER_LINES.map(([tier, runs, trial], i) => `
    <div class="mt-tier${i === 3 || !explore ? ' is-out' : ''}"><b>${tier}: ${explore || i === 3 ? runs : runs.replace('; explored', '; exploration is off')}</b>
    <span>${trials ? trial : (i === 2 ? 'Tier trials is off: no new trial runs' : 'Tier trials is off')}</span></div>`).join('')}</div>`;
}

/* ---- table rows ---- */
const ST = {
  below: (n) => ({ cls: '', html: `${n} of 20`, say: `${n} of the 20 first runs it needs` }),
  share: (p, n) => ({ cls: 'is-share', html: `${I('check')}${p} of ${n}`, say: `Holds its own: ${p} of ${n} first runs passed` }),
  worse: (p, n, tier) => ({ cls: 'is-worse', html: `${I('down')}${p} of ${n}`, say: `Below the other tier ${tier} models: ${p} of ${n} first runs passed` }),
  unreached: () => ({ cls: 'is-unreached', html: `${I('warn')}Not reached`, say: 'No eligible task could run on it in 14 days' }),
  after: (n) => ({ cls: 'is-worse', html: `${n} of 20 · last`, say: `${n} of the 20 first runs it needs` }),
  none: () => ({ cls: '', html: 'Not judged yet', say: 'Not judged yet' }),
};

/** One tier cell. v: null | [effort, standing, flag] where flag is 'added' | 'removed' | 'trial'. */
function cell(size, v, standings) {
  if (!v) return `<td data-size="${size}"><span class="model-tiers-effort model-tiers-effort--off">—</span></td>`;
  const [effort, standing, flag] = v;
  const kind = size === 'S' || size === 'M' ? 'small' : 'large';
  const cls = flag === 'removed' ? 'is-removed' : flag === 'trial' ? 'is-trial' : `model-tiers-effort--${kind}${flag === 'added' ? ' is-added' : ''}`;
  const st = standing && standings ? `<span class="mt-st ${standing.cls}" title="${standing.say}">${standing.html}</span>` : '';
  const trial = flag === 'trial' ? `<span class="mt-st is-trial">${I('experiment')}trial</span>` : '';
  return `<td data-size="${size}"><span class="model-tiers-effort ${cls}">${effort}</span>${st}${trial}</td>`;
}

const B = {
  added: (text, id) => `<span class="mt-badge is-added"${id ? ` id="${id}"` : ''}>${I('up')}${text}</span>`,
  removed: (tier, text, id) => `<span class="mt-badge is-removed"${id ? ` id="${id}"` : ''}><s>${tier}</s>· ${text}</span>`,
  trial: (text, id) => `<span class="mt-badge is-trial"${id ? ` id="${id}"` : ''}>${I('experiment')}${text}</span>`,
  locked: (id) => `<span class="mt-badge is-locked"${id ? ` id="${id}"` : ''}>${I('lock')}Locked</span>`,
  benched: (text, id) => `<span class="mt-badge is-bad"${id ? ` id="${id}"` : ''}>${I('stop')}${text}</span>`,
  worse: (text, id) => `<span class="mt-badge is-bad"${id ? ` id="${id}"` : ''}>${I('down')}${text}</span>`,
};
const note = (text) => `<span class="mt-state-note">${text}</span>`;
const undo = (id) => btn('Undo', { icon: 'undo', id });

const ROWS = {
  sonnet: {
    name: 'Claude Sonnet 5.5', ids: ['claude-sonnet-5-5'], measured: 'Nov 21', by: 'Initial table', locked: true,
    tiers: { S: ['low'], M: ['medium'] },
    state: [`${B.locked('mk-locked')} ${note('Locked by Alex on Mar 4. Orbit neither tries nor moves it.')} ${btn('Unlock', { icon: 'unlock', id: 'mk-unlock' })}`],
  },
  fable: {
    name: 'Claude Fable 5.2', ids: ['claude-fable-5-2'], measured: 'Nov 21', by: 'Initial table',
    tiers: { L: ['high', ST.share(88, 104)], XL: ['max', ST.below(3)] },
  },
  kimi: {
    name: 'Kimi K3', ids: ['kimi-k3', 'kimi-code/k3'], measured: '—', by: 'Initial table',
    tiers: { S: ['low', ST.below(7)], M: ['high', ST.share(24, 27)], L: ['high', ST.share(31, 37)], XL: ['max', null, 'removed'] },
    state: [`${B.removed('XL', 'removed by performance, 8 of 16', 'mk-removed')} ${note('Mar 11')} ${undo('mk-undo-removed')}`],
  },
  deepseek: {
    name: 'DeepSeek V4.1 Flash', ids: ['deepseek-flash', 'deepseek-v4.1-flash'], measured: '—', by: 'Initial table',
    tiers: { S: ['low', ST.below(12)], M: ['medium', ST.share(43, 50)], L: ['high', ST.share(27, 32), 'added'] },
    state: [`${B.added('L · by performance, 27 of 32', 'mk-added')} ${note('Mar 12')} ${undo('mk-undo')}`],
  },
  hydrogen: {
    name: 'Gemini 4 Hydrogen', added: 'Nov 28', source: 'blog.google/…', ids: ['gemini-4-hydrogen'], measured: 'Not measured', by: 'Daily new-model check', open: true,
    tiers: { S: ['low', ST.below(0)], M: ['medium', ST.share(19, 21)], L: ['high', null, 'trial'] },
    state: [`${B.trial('Tried at tier L: 12 runs, 30 to 50 needed', 'mk-trial')} ${note('9 passed so far · opened Mar 13, ends by May 12')}`],
    cells: [
      ['S', 'low', ST.below(0).say, '8th of 8 in tier S’s queue'],
      ['M', 'medium', ST.share(19, 21).say, 'against 83 % for the other tier M models (250 of 300) · in the share since Mar 2 · 1 run still open · 4th in tier M’s queue'],
    ],
  },
  g38: {
    name: 'Gemini 3.8 Flash', ids: ['gemini-3.8-flash'], measured: '—', by: 'Initial table',
    tiers: { S: ['low', ST.share(18, 22)], M: ['medium', ST.unreached()] },
  },
  neon: {
    name: 'Gemini 4 Neon', added: 'Nov 28', source: 'blog.google/…', ids: ['gemini-4-neon'], measured: 'Not measured', by: 'Daily new-model check',
    tiers: { L: ['high', ST.share(19, 21)], XL: ['max', ST.below(2)] },
  },
  carbon: {
    name: 'Gemini 4 Carbon', added: 'Nov 28', source: 'blog.google/…', ids: ['gemini-4-carbon'], measured: 'Not measured', by: 'Daily new-model check',
    tiers: { L: ['high', ST.worse(7, 16, 'L')], XL: ['max', ST.after(0)] },
    state: [`${B.worse('Below the other tier L models: 7 of 16 first runs passed', 'mk-worse')} ${note('Ranks last at L and XL. Only a model’s top tier is changed automatically.')}`],
  },
  haiku: {
    name: 'Claude Haiku 5.5', ids: ['claude-haiku-5-5'], measured: '—', by: 'Initial table', benched: true,
    tiers: { S: ['low'] },
    state: [`${B.benched('Not routed: below the other tier S models', 'mk-benched')} ${note('6 of 21 first runs passed · Mar 3. Can still be chosen by name.')} ${btn('Put back', { icon: 'undo', id: 'mk-putback' })}`],
  },
  astra: {
    name: 'GPT-6.2 Astra', added: 'Dec 3', source: 'openai.com/…', ids: ['gpt-6.2-astra'], measured: 'Not measured', by: 'Daily new-model check',
    tiers: { L: ['high', ST.below(4)], XL: ['max', ST.below(0)] },
  },
};

function rowHtml(r, { standings = true, state = true, marks = false } = {}) {
  const subs = [];
  if (state && r.state) subs.push(...r.state.map((s) => `<div class="mt-state">${s}</div>`));
  if (standings && r.open) {
    subs.push(`<dl class="mt-cells"${marks ? ' id="mk-cells"' : ''}>${r.cells.map(([t, e, say, more]) => `<dt>${t} <span>· ${e}</span></dt><dd>${say}<small>${more}</small></dd>`).join('')}</dl>`);
  }
  const judged = standings && !r.locked && !r.benched;
  const main = `<tr class="mt-main${subs.length ? ' has-sub' : ''}${r.benched ? ' is-benched' : ''}">
    <td class="model-tiers-handle-cell"><button type="button" class="model-tiers-handle" aria-label="Reorder ${r.name}">${I('holder')}</button></td>
    <td class="model-tiers-name"><div class="mt-name"><span class="mt-fold"${marks && r.open ? ' id="mk-fold"' : ''}>${I(r.open && standings ? 'downc' : 'right')}</span><span class="mt-name-text">${r.name}</span></div></td>
    ${SIZES.map((s) => cell(s, r.tiers[s], judged)).join('')}
    <td><div class="model-tiers-ids">${r.ids.map((id) => `<span class="model-tiers-chip model-tiers-chip--mono">${id}</span>`).join('')}</div></td>
    <td class="model-tiers-muted model-tiers-measured-cell">${r.measured}</td>
    <td class="model-tiers-muted model-tiers-source">${r.by === 'Daily new-model check' ? `Daily check<small>${r.added} · <a>${r.source}</a></small>` : r.by}</td>
    <td class="model-tiers-more">${btn('', { variant: 'text', icon: r.locked ? 'lock' : 'unlock', aria: `${r.locked ? 'Unlock' : 'Lock'} ${r.name}`, cls: r.locked ? 'mt-on' : '', id: marks && r.name === 'Claude Fable 5.2' ? 'mk-lock' : '' })}${btn('', { variant: 'text', icon: 'history', aria: `History of ${r.name}`, id: marks && r.name === 'Claude Fable 5.2' ? 'mk-history' : '' })}${btn('', { variant: 'text', icon: 'more', aria: `More for ${r.name}` })}</td></tr>`;
  return main + subs.map((s) => `<tr class="mt-sub${r.benched ? ' is-benched' : ''}"><td></td><td colspan="9">${s}</td></tr>`).join('');
}

function table(rows, opts = {}) {
  return `<div class="orbit-table-frame"><table class="orbit-table model-tiers-table" aria-label="Models">
    <thead><tr><th aria-label="Order"></th><th>Model</th>${SIZES.map((s) => `<th>${s}</th>`).join('')}<th>IDs</th><th>Measured</th><th>Added by</th><th aria-label="Actions"></th></tr></thead>
    <tbody>${rows.map((r) => rowHtml(r, opts)).join('')}</tbody></table></div>`;
}

/* ---- the Admin window ---- */
function adminNav() {
  const row = (icon, label, meta = '', active = false) =>
    `<a class="settings-nav-row${active ? ' active' : ''}"><span class="settings-nav-icon">${I(icon)}</span><span class="settings-nav-label">${label}</span>${meta ? `<span class="settings-nav-meta">${meta}</span>` : ''}</a>`;
  const group = (title, rows) => `<div class="settings-nav-group"><div class="settings-nav-heading">${title}</div>${rows}</div>`;
  return `<nav class="settings-nav" aria-label="Admin"><button type="button" class="settings-back">${I('left')}<span>Back to Orbit</span></button><h1 class="settings-title">Admin</h1><div class="settings-nav-groups">
    ${group('Accounts', row('team', 'Users', '6') + row('login', 'Sign-in'))}
    ${group('Server', row('mail', 'Email') + row('list', 'Model tiers', '19', true) + row('help', 'Help feedback'))}
    ${group('Integrations', row('api', 'Feishu bots') + row('github', 'GitHub App'))}</div></nav>`;
}
const section = (title, body, { description, action, id } = {}) =>
  `<section class="settings-section"><div class="settings-section-head"><h2 class="settings-section-title"${id ? ` id="${id}"` : ''}>${title}</h2>${action ? `<div class="settings-section-action">${action}</div>` : ''}</div>${description ? `<p class="settings-section-description">${description}</p>` : ''}${body}</section>`;

function adminWindow() {
  const rows = ['sonnet', 'fable', 'kimi', 'deepseek', 'hydrogen', 'g38', 'neon', 'carbon', 'haiku', 'astra'].map((k) => ROWS[k]);
  return `<div class="settings-shell">${adminNav()}<main class="settings-main"><div class="settings-column"><div class="settings-page settings-page--wide model-tiers-page">
    <header class="settings-header"><div class="settings-header-text"><h1 class="settings-header-title">Model tiers</h1>
      <p class="settings-header-description">Which model routing picks for each task size. Within a size, models higher in the list go first. A person’s own tiers in Providers come before this table.</p></div>
      <div class="settings-header-action">${btn('Add model', { variant: 'primary', size: 'middle', icon: 'plus' })}</div></header>
    ${section('Adaptive tiers', switchCard([true, true, true], true) + tierStrip({ id: 'mk-tiers' }), { action: '<span class="mt-adaptive-head">Checked once a day · last checked 6 hours ago</span>' })}
    ${section('Models', table(rows, { marks: true }), { description: 'Under each tier: first runs that passed there. A tick holds its own, an arrow is below the other models, “n of 20” still needs runs.' })}
    <p class="model-tiers-hint">… 9 more models. “On this server now” follows, unchanged.</p>
  </div></div></main></div>`;
}

/* ---- history ---- */
const KIND = {
  PROMOTE: ['is-added', 'up', 'Promoted'], DEMOTE: ['is-removed', 'down', 'Demoted'], BENCH: ['is-bad', 'stop', 'Benched'],
  TRIAL_OPENED: ['is-trial', 'experiment', 'Trial opened'], TRIAL_FAILED: ['is-trial', 'experiment', 'Trial failed'],
  TRIAL_NOT_PROVEN: ['is-trial', 'experiment', 'Trial not proven'], SKIPPED: ['is-locked', 'warn', 'Skipped: engines disagree'],
  SHOWN_WORSE: ['is-bad', 'down', 'Shown worse'], UNDO: ['', 'undo', 'Undone'], LOCK: ['is-locked', 'lock', 'Locked'],
  UNLOCK: ['', 'unlock', 'Unlocked'], PUT_BACK: ['', 'undo', 'Put back'],
};
function ev(kind, when, who, text, { tiers, extra = '', row } = {}) {
  const [cls, icon, label] = KIND[kind];
  return `<div class="mt-ev"><div class="mt-ev-head"><span class="mt-badge ${cls}">${I(icon)}${label}</span>${row ? `<b>${row}</b>` : ''}<time>${when} · ${who}</time></div><p>${text}</p>${tiers ? `<div class="mt-ev-tiers">${tiers}</div>` : ''}${extra}</div>`;
}
const NUMBERS = `<span class="mt-more">${I('downc')} Numbers</span><div class="mt-numbers">
  <table><tr><th></th><th>Passed</th><th>Weighted</th><th>Effective size</th><th>Rate</th></tr>
  <tr><td>This model, trial runs</td><td>27 of 32</td><td>27 of 32</td><td>32</td><td>84 %</td></tr>
  <tr><td>Control arm</td><td>96 of 120</td><td>96 of 120</td><td>120</td><td>80 %</td></tr></table>
  <dl><dt>Difference</dt><dd>+4.4 points · one-sided 90 % bounds −6.4 to +12.6 · margin 10 points</dd>
  <dt>Window</dt><dd>This trial, Feb 20 – Mar 12 (no decay) · 1 owner</dd>
  <dt>Strata</dt><dd>Used: evidence judgment × coordinator’s hint, acceptance command × coordinator’s hint. Left out: evidence judgment × mode minimum (3 control runs)</dd>
  <dt>By engine and ID</dt><dd>claude · deepseek · deepseek-flash 19 of 22<br>opencode · deepseek · deepseek-flash 8 of 10</dd>
  <dt>Rules</dt><dd>version 1</dd></dl></div>`;
const drawer = (title, body) => `<div class="orbit-overlay orbit-drawer b-drawer" data-placement="right"><div class="orbit-overlay-header"><span class="orbit-overlay-close" style="position:static">${I('close')}</span><h2 class="orbit-overlay-title">${title}</h2></div><div class="orbit-overlay-body">${body}</div></div>`;

function historyOne() {
  return drawer('History · DeepSeek V4.1 Flash', [
    ev('UNLOCK', 'Mar 15', 'Alex', 'Orbit judges it again, with the runs gathered meanwhile.'),
    ev('LOCK', 'Mar 14', 'Alex', 'Orbit neither tries nor moves it.'),
    ev('PROMOTE', 'Mar 12', 'Orbit', 'Now also serves tier L. In its tier trial, 27 of 32 tier L tasks passed first time (84 %), against 80 % for the other models on the same kind of task (96 of 120).',
      { tiers: 'Before: S low · M medium — After: S low · M medium · L high', extra: `<div style="margin-top:6px">${btn('Undo', { icon: 'undo' })}</div>${NUMBERS}` }),
    ev('TRIAL_OPENED', 'Feb 20', 'Orbit', 'Tried at tier L. At tier M, 43 of 50 first runs passed, against 83 % for the other tier M models (300 of 360).', { extra: `<span class="mt-more">${I('right')} Numbers</span>` }),
    ev('UNDO', 'Jan 20', 'Alex', 'Undid the demotion of Jan 18. Orbit waits 30 days and counts only new runs.', { tiers: 'Before: S low — After: S low · M medium' }),
    ev('DEMOTE', 'Jan 18', 'Orbit', 'Stopped serving tier M. 7 of 16 first runs at tier M passed (44 %), against 83 % for the other tier M models (250 of 300).',
      { tiers: 'Before: S low · M medium — After: S low', extra: `<span class="mt-undone">Undone by Alex on Jan 20</span> · <span class="mt-more">${I('right')} Numbers</span>` }),
    ev('SKIPPED', 'Jan 9', 'Orbit', 'Not moved: its results differ by engine. At tier M, 4 of 14 first runs passed on opencode and 31 of 36 on claude.', { extra: `<span class="mt-more">${I('right')} Numbers</span>` }),
  ].join(''));
}
function historyKinds() {
  return drawer('Every kind of entry', [
    ev('DEMOTE', 'Mar 11', 'Orbit', 'Stopped serving tier XL. 8 of 16 first runs at tier XL passed (50 %), against 82 % for the other tier XL models (90 of 110).', { row: 'Kimi K3', tiers: 'Before: S low · M high · L high · XL max — After: S low · M high · L high' }),
    ev('SHOWN_WORSE', 'Mar 10', 'Orbit', 'Below the other tier L models: 7 of 16 first runs passed (44 %), against 83 % (400 of 480). It keeps L and XL, ranks last at both and gets no more exploration runs at L.', { row: 'Gemini 4 Carbon' }),
    ev('TRIAL_FAILED', 'Mar 8', 'Orbit', 'Trial at tier M ended: 9 of 20 passed, against 96 of 120 in the control arm. Nothing changed. Not tried at M again before May 7.', { row: 'GPT-5.6 Terra' }),
    ev('BENCH', 'Mar 3', 'Orbit', 'No longer routed automatically. At tier S, its only tier, 6 of 21 first runs passed (29 %), against 83 % for the other tier S models (250 of 300).', { row: 'Claude Haiku 5.5', tiers: 'Tiers kept: S low' }),
    ev('TRIAL_NOT_PROVEN', 'Feb 19', 'Orbit', 'Trial at tier L ended after 60 days: 33 of 44 passed, neither shown no worse nor worse. Nothing changed. Not tried at L again before Apr 20.', { row: 'Claude Sonnet 5.5' }),
    ev('PUT_BACK', 'Jan 30', 'Alex', 'Routed automatically again. Orbit waits 30 days and counts only new runs.', { row: 'Claude Haiku 5.5' }),
    `<div class="mt-ev"><p class="mt-undone">Promoted, Trial opened, Undone, Locked, Unlocked and Skipped are in the drawer on the left. A model with no entry reads: “No changes yet. Orbit checks once a day.”</p></div>`,
  ].join(''));
}

/* ---- cell standings ---- */
function standingCards() {
  const card = (title, text, size, v, full, more) => `<div class="b-card" style="width:396px"><h4>${title}</h4><p>${text}</p>
    <div class="b-stage" style="display:grid;grid-template-columns:96px 1fr;gap:12px;align-items:start">
    <table class="model-tiers-table" style="border-collapse:collapse"><tr>${cell(size, v, true)}</tr></table>
    <dl class="mt-cells" style="grid-template-columns:1fr;margin:0;background:var(--bg-raised)"><dd>${full}<small>${more}</small></dd></dl></div></div>`;
  return [
    card('Below the minimum', 'Fewer than 20 own-tier first runs. The cell is owed exploration runs.', 'M', ['medium', ST.below(7)], ST.below(7).say, '5 passed · 1 run still open · 2nd in tier M’s queue · since Mar 2'),
    card('Holds its own (in the share)', '20 or more and not shown worse. Keeps a share of its tier.', 'M', ['medium', ST.share(19, 21)], ST.share(19, 21).say, 'against 83 % for the other tier M models (250 of 300) · 4th in tier M’s queue · since Mar 2'),
    card('Shown worse', 'The demotion test holds at this tier. No exploration run; ranks last here.', 'L', ['high', ST.worse(7, 16, 'L')], ST.worse(7, 16, 'L').say, 'against 83 % for the other tier L models (400 of 480) · not in the queue · since Mar 10'),
    card('Above a tier shown worse', 'Fewer than 15 runs of its own here, so it ranks last by the same presumption.', 'XL', ['max', ST.after(0)], ST.after(0).say, 'Ranks last at XL because it is below the others at L'),
    card('No task reaches it', 'Head of its tier’s queue for 14 days while cells behind it got runs.', 'M', ['medium', ST.unreached()], ST.unreached().say, '0 of the 20 first runs it needs · no runner with eligible work offers it at M'),
    card('Tier not explored', 'The tier has under 4 eligible first runs a day. Cells are still counted.', 'XL', ['max', ST.below(3)], ST.below(3).say, 'Tier XL: 1.2 eligible first runs a day; not explored below 4'),
    card('Being tried (a tier it does not hold)', 'The open trial draws in its own dashed cell until it ends.', 'L', ['high', null, 'trial'], 'Tried at tier L: 12 runs, 30 to 50 needed', '9 passed so far · at the effort a promotion would write'),
    card('Not judged yet', 'Before the first daily check has written a standing.', 'S', ['low', ST.none()], 'Not judged yet', 'The first check runs within a day of deployment'),
    `<div class="b-card" style="width:396px"><h4>Locked and benched rows</h4><p>They have no standing: their tier cells show the effort only, and the row line says why.</p><div class="b-stage"><div class="mt-state">${B.locked()} ${note('no counts under its cells')}</div><div class="mt-state" style="margin-top:8px">${B.benched('Not routed: below the other tier S models')}</div></div></div>`,
  ].join('');
}

/* ---- row states and actions ---- */
function rowCard(title, text, rows, opts, after = '') {
  return `<div class="b-card" style="width:1120px"><h4>${title}</h4><p>${text}</p><div class="b-stage" style="background:var(--bg-raised);padding:0">${table(rows, opts)}</div>${after}</div>`;
}
const toast = (title, text, error) => `<div class="b-toast${error ? ' is-error' : ''}">${I(error ? 'warn' : 'check')}<div>${title}<small>${text}</small></div></div>`;
const side = (title, text, body) => `<div class="b-card" style="width:532px"><h4>${title}</h4><p>${text}</p><div class="b-stage" style="display:flex;flex-direction:column;gap:12px">${body}</div></div>`;
const pair = (left, right) => `<div class="b-cols" style="margin-bottom:18px;flex-wrap:nowrap;align-items:stretch">${left}${right}</div>`;

function menu(items) {
  return `<div class="orbit-menu b-menu"><div class="orbit-menu-list">${items.map((i) => (i === '-' ? '<div class="orbit-menu-separator" role="separator"></div>' : `<div class="orbit-menu-item${i[2] ? ' orbit-menu-item-danger' : ''}"${i[2] ? ' data-danger' : ''}><span class="orbit-menu-icon">${I(i[0])}</span><span class="orbit-menu-label">${i[1]}</span></div>`)).join('')}</div></div>`;
}

function actions() {
  const restored = { ...ROWS.deepseek, state: null, tiers: { S: ['low', ST.below(12)], M: ['medium', ST.share(43, 50)] } };
  const twice = {
    ...ROWS.kimi,
    tiers: { S: ['low', ST.below(7)], M: ['high', ST.share(24, 27)], L: ['high', null, 'removed'], XL: ['max', null, 'removed'] },
    state: [`${B.removed('L', 'removed by performance, 9 of 19')} ${note('Mar 16')} ${undo()}`, `${B.removed('XL', 'removed by performance, 8 of 16')} ${note('Mar 11 · change it by editing the row’s tiers')}`],
  };
  const back = { ...ROWS.haiku, benched: false, state: null, tiers: { S: ['low', ST.below(0)] } };
  const lockedNow = { ...ROWS.fable, locked: true, state: [`${B.locked()} ${note('Locked by you just now. Orbit neither tries nor moves it.')} ${btn('Unlock', { icon: 'unlock' })}`] };
  return [
    pair(rowCard('Added by the job, with Undo', 'The added tier is ringed in its cell and named under the row, with the trial runs it rests on. Undo shows while the row’s tiers are still what that change left.', [ROWS.deepseek]),
      side('After Undo (one click, no confirm)', 'Tiers go back, the mark goes, and the job waits 30 days with fresh evidence.', toast('Undid the promotion of DeepSeek V4.1 Flash', 'It serves S and M again. Orbit won’t change it for 30 days.') + `<div style="background:var(--bg-raised);border-radius:8px;zoom:.82"><table class="orbit-table model-tiers-table"><tbody><tr class="mt-main"><td class="model-tiers-name">DeepSeek V4.1 Flash</td>${SIZES.map((s) => cell(s, restored.tiers[s], true)).join('')}</tr></tbody></table></div>`)),
    pair(rowCard('Removed by the job, twice', 'A removed tier stays in its cell, struck through. Only the newest change has Undo; older ones are changed with Edit. Editing the row’s tiers, efforts or IDs clears every mark.', [twice]),
      side('When Undo is not offered', 'The mark goes with the edit; History keeps the entry, without a button.', `<div class="mt-state">${note('After Edit → Save, the row reads like a hand-set one: no ring, no struck tier, no Undo.')}</div>` + toast('Couldn’t undo the change', 'Alex edited Kimi K3 a moment ago. Its tiers are theirs now.', true))),
    pair(rowCard('Not routed (benched), with Put back', 'The row is greyed and keeps its tiers. No standings. Put back is the undo of a bench.', [ROWS.haiku]),
      side('After Put back', 'Routed again, judged on new runs only.', toast('Put back Claude Haiku 5.5', 'It is routed again. Orbit counts only new runs and waits 30 days.') + `<div style="background:var(--bg-raised);border-radius:8px;zoom:.82"><table class="orbit-table model-tiers-table"><tbody><tr class="mt-main"><td class="model-tiers-name">Claude Haiku 5.5</td>${SIZES.map((s) => cell(s, back.tiers[s], true)).join('')}</tr></tbody></table></div>`)),
    pair(rowCard('Locked, with Unlock', 'Lock ends any open trial, takes the row’s cells out of the queues and hides their counts. Marks already on the row stay, and so does Undo.', [lockedNow]),
      side('Lock and Unlock', 'Both from the padlock on the row, or from ⋯.', toast('Locked Claude Fable 5.2', 'Orbit won’t try or move it until you unlock it.') + toast('Unlocked Claude Fable 5.2', 'Orbit judges it again, with the runs gathered meanwhile.'))),
    pair(rowCard('Tried one tier up', 'The tier being tried is dashed. Nothing to undo: a trial changes nothing until it passes. Lock ends it.', [{ ...ROWS.hydrogen, open: false }]),
      side('Row menu', '⋯ repeats Lock and History beside Edit and Delete.', `<div style="display:flex;gap:16px;align-items:flex-start">${menu([['edit', 'Edit'], ['lock', 'Lock'], ['history', 'History'], '-', ['del', 'Delete', true]])}${menu([['edit', 'Edit'], ['unlock', 'Unlock'], ['history', 'History'], '-', ['del', 'Delete', true]])}</div>`)),
  ].join('');
}

/* ---- switches ---- */
function switchStates() {
  const off = { ...ROWS.deepseek, tiers: { S: ['low'], M: ['medium'], L: ['high', null, 'added'] } };
  const card = (title, text, on, body, width = 825) => `<div class="b-card" style="width:${width}px"><h4>${title}</h4><p>${text}</p><div class="b-stage">${switchCard(on)}${body}</div></div>`;
  return [
    card('All three on (as deployed)', 'No observe-only mode: each switch is an emergency stop, one click, no confirm.', [true, true, true], tierStrip()),
    card('Tier trials off', 'No new trial run. The job still measures and still applies what its evidence already supports.', [true, false, true], tierStrip({ trials: false })),
    card('Own-tier exploration off', 'No exploration run. Counts still update from the runs the router makes by itself.', [true, true, false], tierStrip({ explore: false })),
    `<div class="b-card" style="width:825px"><h4>Switch feedback</h4><p>The switch spins while saving and returns if the save fails.</p><div class="b-stage" style="display:flex;gap:12px;flex-wrap:wrap">${toast('Adaptive tiers is off', 'Routing uses the table as it stands.')}${toast('Couldn’t change Tier trials', 'The server didn’t answer. It is still on.', true)}</div></div>`,
    card('Adaptive tiers off', 'The other two are disabled and keep their value. No tier lines, no counts, no trial; the table and its marks stay, and Undo and Put back still work.', [false, true, true],
      `<div class="mt-notice">${I('pause')}<span>Adaptive tiers is off. Orbit isn’t judging runs; routing uses the table as it stands.</span></div><div style="margin-top:10px;background:var(--bg-raised);border-radius:8px">${table([off], { standings: false })}</div>`, 1668),
  ].join('');
}

/* ---- the owner's own view ---- */
const learned = (text, inline) => `<span class="model-learned${inline ? ' is-inline' : ''}">${text}</span>`;
function ownerWeb() {
  const set = (text) => `<button type="button" class="model-tiers-set">${text}</button>`;
  const row = ({ model, provider, tier, price, quality = '—', runs, done, open, account }) => `<tr class="${account ? 'model-routing-account' : open ? 'is-open' : ''}">
    <td>${account ? `<span class="model-routing-account-name">${account}</span>` : `<span class="model-routing-open${open ? '' : ' model-routing-no-open'}"><span aria-hidden="true">${open ? '▾' : '▸'}</span><span class="routing-report-model">${model}</span></span><span class="routing-report-provider">${provider}</span>`}</td>
    <td>${tier}</td><td class="model-tiers-quality">${account ? '' : quality}</td><td class="model-tiers-price">${price}</td><td class="is-num">${runs}</td><td class="is-num">${done}</td></tr>`;
  return `<div class="settings-page settings-page--wide routing-report-page"><header class="settings-header"><div class="settings-header-text"><h1 class="settings-header-title">Model routing</h1><p class="settings-header-description">Which tier each model takes SubAgent work at, and how that work went.</p></div></header>
    ${section('Models', `<div class="routing-report-scroll"><table class="routing-report-table model-routing-table"><thead><tr><th>Model</th><th>Tier</th><th>Quality</th><th>Price / M out</th><th class="is-num">Runs</th><th class="is-num">Done</th></tr></thead><tbody>
      <tr class="model-routing-section"><td colspan="6">Routed by tier</td></tr>
      ${row({ model: 'DeepSeek Flash', provider: 'DeepSeek', tier: set('M · L') + learned('L · learned from 32 runs'), price: '$0.60', quality: '82% first pass · 91 tasks', runs: 41, done: '88%' })}
      ${row({ model: 'Kimi K3.1 Pro', provider: 'Moonshot', tier: set('M') + learned('M · learned from 16 runs'), price: '$3.00', quality: '74% first pass · 38 tasks', runs: 12, done: '75%' })}
      ${row({ model: 'Claude Sonnet 5.5', provider: 'Claude', tier: set('S · M') + '<span class="model-tiers-yours">Yours</span>', price: 'Subscription', quality: 'Rated 4.2 (31) · 86% first pass', runs: 96, done: '94%' })}
      ${row({ model: 'Gemini 4 Neon', provider: 'Antigravity', tier: set('L · XL'), price: 'Subscription', quality: 'Not enough data', runs: 4, done: '75%' })}
      ${row({ model: 'Kimi K3', provider: '2 accounts', tier: '<span class="model-tiers-muted">Varies</span>', price: 'Varies', quality: '79% first pass · 54 tasks', runs: 22, done: '82%', open: true })}
      ${row({ account: 'Kimi Code', tier: set('S · M · L') + learned('XL removed · learned from 16 runs'), price: 'Subscription', runs: 17, done: '82%' })}
      ${row({ account: 'Moonshot', tier: set('S'), price: '$2.50', runs: 5, done: '80%' })}
    </tbody></table></div>`)}</div>`;
}
function phone(android) {
  const model = (name, prov, tier, price, mark, quality) => `<div class="b-model"><div class="b-model-name"><span style="visibility:hidden;font-size:10px;margin-right:7px">${I('right')}</span>${name}</div>
    <div class="b-model-line"><span class="b-prov">${prov}</span><span class="b-tier is-menu">${tier}</span><span>${price}</span></div>${mark ? `<div class="b-learned">${mark}</div>` : ''}<div class="b-model-sub">${quality}</div></div>`;
  return `<div class="b-phone${android ? ' is-android' : ''}"><div class="b-status"><span>9:41</span><span>●●●</span></div><div class="b-navbar">${android ? '← ' : '‹ '}Model routing</div><div class="b-sechead">Routed by tier</div><div class="b-group">
    ${model('DeepSeek Flash', 'DeepSeek', 'M · L', '$0.60', 'L · learned from 32 runs', '82% first pass · 91 tasks')}
    ${model('Kimi K3.1 Pro', 'Moonshot', 'M', '$3.00', 'M · learned from 16 runs', '74% first pass · 38 tasks')}
    ${model('Claude Sonnet 5.5', 'Claude', 'S · M · Yours', 'Subscription', '', 'Rated 4.2 (31) · 86% first pass')}
  </div></div>`;
}
function mac() {
  const r = (name, prov, tier, price, mark) => `<div class="b-macrow"><div><span class="b-model-name">${name}</span> <span style="color:#85858a">${prov}</span></div><div><span class="b-popup">${tier} ⌃</span>${mark ? ` <span style="color:#1f5fae;font-size:12px;margin-left:6px">${mark}</span>` : ''}</div><div style="text-align:right">${price}</div></div>`;
  return `<div class="b-mac"><div class="b-macbar"><i></i><i></i><i></i><b>Model routing</b></div><div class="b-group" style="margin:0 12px 12px">
    <div class="b-macrow" style="color:#85858a;font-size:12px"><div>Model</div><div>Tier</div><div style="text-align:right">Price</div></div>
    ${r('DeepSeek Flash', 'DeepSeek', 'M · L', '$0.60', 'L · learned from 32 runs')}
    ${r('Kimi K3.1 Pro', 'Moonshot', 'M', '$3.00', 'M · learned from 16 runs')}
    ${r('Claude Sonnet 5.5', 'Claude', 'S · M', 'Subscription', '<span style="color:#85858a">Yours</span>')}
  </div></div>`;
}

/* ---- put it together ---- */
function fill(id, html) { document.getElementById(id).innerHTML = html; }
fill('admin', adminWindow());
fill('standings', standingCards());
fill('actions', actions());
fill('history', historyOne() + historyKinds());
fill('switches', switchStates());
fill('owner-web', `<div class="settings-shell" style="height:auto"><main class="settings-main" style="overflow:visible"><div class="settings-column">${ownerWeb()}</div></main></div>`);
fill('owner-native', [['iPhone', phone(false)], ['Android', phone(true)], ['Mac', mac()]].map(([n, h]) => `<div><h4 style="margin:0 0 8px;font-size:13px">${n}</h4>${h}</div>`).join(''));

/* Numbered marks, placed after layout: render.mjs and the page itself call this. */
window.drawMarks = () => {
  document.querySelectorAll('.b-mark').forEach((m) => m.remove());
  document.querySelectorAll('[data-marks]').forEach((win) => {
    const origin = win.getBoundingClientRect();
    win.dataset.marks.split(',').forEach((spec) => {
      const [n, id, dx = '-24', dy = '0'] = spec.split(':');
      const target = document.getElementById(id);
      if (!target) throw new Error(`no mark target ${id}`);
      const r = target.getBoundingClientRect();
      const mark = document.createElement('span');
      mark.className = 'b-mark';
      mark.textContent = n;
      mark.style.left = `${r.left - origin.left + Number(dx)}px`;
      mark.style.top = `${r.top - origin.top + r.height / 2 - 10 + Number(dy)}px`;
      win.appendChild(mark);
    });
  });
};
window.addEventListener('load', () => document.fonts.ready.then(window.drawMarks));
