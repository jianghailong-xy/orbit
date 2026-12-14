#!/usr/bin/env node
// Writes one spec sheet per foundation and component (NN-slug.html) plus index.html, all drawn with spec.css.
//   node docs/mocks/ui-spec/build.mjs && node docs/mocks/ui-spec/render.mjs
import { writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

// ---------- icons (24-unit strokes) ----------
const P = {
  plus: 'M12 5v14M5 12h14', close: 'M6 6l12 12M18 6L6 18', check: 'M5 12.5l4.5 4.5L19 7.5',
  down: 'M6 9l6 6 6-6', up: 'M6 15l6-6 6 6', right: 'M9 6l6 6-6 6', left: 'M15 6l-6 6 6 6',
  search: 'M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14M20 20l-4-4',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6',
  info: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 11v6M12 7.6v.4',
  warn: 'M12 3.5L21.5 20h-19zM12 10v4.5M12 17.2v.3',
  error: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M9 9l6 6M15 9l-6 6',
  ok: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M8 12.5l3 3 5-6',
  more: 'M5 12h.01M12 12h.01M19 12h.01', folder: 'M3 6.5h6l2 2h10V19H3z',
  send: 'M5 12h13M13 6l6 6-6 6', copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  gear: 'M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1',
  eye: 'M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12zM12 9.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5',
  inbox: 'M3 13l3-8h12l3 8v6H3zM3 13h5l1.5 2.5h5L16 13h5', user: 'M12 4a4 4 0 1 0 0 8a4 4 0 1 0 0-8M4 21c1-4.5 4.5-6.5 8-6.5s7 2 8 6.5',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4', share: 'M12 3v12M7 8l5-5 5 5M5 13v7h14v-7', play: 'M7 4.5v15l12-7.5z',
  task: 'M4 5h16v14H4zM8 10l2 2 4-4', filter: 'M4 5h16l-6 8v6l-4-2v-4z', branch: 'M6 3v12M6 15a3 3 0 1 0 0 6a3 3 0 1 0 0-6M18 9a3 3 0 1 0 0-6a3 3 0 1 0 0 6M18 9c0 5-12 3-12 6',
  bell: 'M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 20.5h4', stop: 'M7 7h10v10H7z', refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6',
};
const I = (n, extra = '') => `<svg class="ic${n === 'check' ? ' chk' : ''}" viewBox="0 0 24 24" ${extra}><path d="${P[n]}"/></svg>`;

const PENDING = `<b>Draft.</b> <b>Decided 12-13:</b> B, ink first; status without hues (S2); ink focus; phones keep pure black. iOS sets the touch look; one set of names (primary / secondary / text / link + destructive; small / medium / large; no <code>dashed</code>). Still open: scope (README §6). Desktop = web and Mac at the web's shipped values; touch = iOS and Android.`;

const stage = (theme, density, label, sub, inner, cls = '') => `
<div class="sb-stage ${theme === 'dark' ? 'dark' : ''}">
  <div class="sb-stage-head">${label}<span>${sub}</span></div>
  <div class="sb-canvas t-${theme}${theme === 'dark' && density === 'd-touch' ? ' t-black' : ''} ink st-ink ${density} ${cls}">${inner}</div>
</div>`;
const pair = (density, label, sub, fn, cls) => `<div class="sb-grid">${stage('light', density, `${label} · light`, sub, fn('light'), cls)}${stage('dark', density, `${label} · dark`, sub, fn('dark'), cls)}</div>`;

const table = (head, rows) => `<table><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</table>`;

function sheet(s) {
  const desk = s.desk ? pair('d-desk', 'Desktop', 'web · macOS', s.desk, s.deskCls) : '';
  const touch = s.touch ? pair('d-touch', 'Touch', 'iOS · Android', s.touch, s.touchCls) : '';
  const foot = s.foot ?? `
<div class="sb-foot">
  <div class="sb-box"><h3>Measurements</h3>${table(['', 'Desktop', 'Touch'], s.measure)}</div>
  <div class="sb-box"><h3>Rules</h3><ul>${s.rules.map((r) => `<li>${r}</li>`).join('')}</ul></div>
  <div class="sb-box"><h3>One implementation per client</h3>${table(['', ''], [
    ['Web', s.impl.web], ['macOS + iOS', s.impl.apple], ['Android', s.impl.android],
    ['Replaces', s.impl.replaces], ['Stays native', s.impl.native ?? '—'],
  ])}</div>
</div>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${s.num} ${s.title}</title><link rel="stylesheet" href="spec.css"></head>
<body><div class="board">
<div class="sb-head"><div><div class="sb-num">Orbit UI spec · ${s.num} · ${s.group}</div><h1 class="sb-title">${s.title}</h1><p class="sb-sub">${s.sub}</p></div><div class="sb-pending">${PENDING}</div></div>
${s.extraTop ?? ''}${desk}${touch}${s.extra ?? ''}${foot}
</div></body></html>`;
}

const btn = (label, cls = '', icon, end) => `<span class="o-btn ${cls}">${icon && !end ? I(icon) : ''}${label ? `<span>${label}</span>` : ''}${icon && end ? I(icon) : ''}</span>`;
const spin = (cls = 's14') => `<span class="o-spin ${cls}"></span>`;

const S = [];

// ======================= FOUNDATIONS =======================
const COLOURS = [];
// The contrast check's own results, so the sheet shows what contrast.mjs measured from spec.css.
const CONTRAST = JSON.parse(execFileSync(process.execPath, [join(here, 'contrast.mjs'), '--json'], { encoding: 'utf8' }));
const DECIDED = CONTRAST.filter((r) => r.theme.startsWith('B ink status '));
const contrastBox = () => {
  const themes = [...new Set(DECIDED.map((r) => r.theme))];
  const whats = [...new Set(DECIDED.map((r) => r.what))];
  const cell = (w, t) => { const r = DECIDED.find((x) => x.what === w && x.theme === t); return `<span style="color:${r.ok ? '#1a7f37' : '#c73933'};font-weight:600">${r.worst.toFixed(2)}</span> <span style="color:#8a909b">on ${r.on}</span>`; };
  return `<div class="sb-box" style="margin-top:20px"><h3>Contrast check · the decided palette, worst pair per role (contrast.mjs: ${DECIDED.filter((r) => r.ok).length} of ${DECIDED.length} pass; ${CONTRAST.filter((r) => r.ok).length} of ${CONTRAST.length} across every option)</h3>${table(['Role', 'Minimum', ...themes.map((t) => t.replace('B ink status ', ''))], whats.map((w) => [w, `${DECIDED.find((x) => x.what === w).min}:1`, ...themes.map((t) => cell(w, t))]))}</div>`;
};
const sw = (name, note, light, dark) => (COLOURS.push([name, note, light, dark]), `<div class="sw"><div class="pair"><i style="background:${light};color:${/^#(f|e|d)/i.test(light) || light.includes('rgba') ? '#1f2329' : '#fff'}">${light}</i><i style="background:linear-gradient(${dark},${dark}),#202023;color:${/^#(1|2|3|4)/.test(dark) || dark.includes('rgba') ? '#e6e8eb' : '#16171a'}">${dark}</i></div><div class="nm">${name}<span>${note}</span></div></div>`);
S.push({
  slug: 'F1-colour', num: 'F1', group: 'Foundations', title: 'Colour roles',
  sub: 'Decided 12-13: B, ink first, and status without hues (S2). Controls, selection, links and focus are ink; state is carried by icon, words and fill vs outline. Colour is left for three things: the logo, the delete button, and avatars. Each swatch is light | dark. Source: web index.css + components/ui/foundation.css; a generator writes Swift (Mac and iPhone) and Kotlin from it.',
  extraTop: `
<div class="sb-box" style="margin-top:24px"><h3>Today → decided</h3>
<div class="row" style="gap:28px">
${[['Web', '#3370ff', '#5b8cff', 'source'], ['macOS', '#3370ff', '#5b8cff', 'generated'], ['iOS', '#2e6bff', 'system', 'asset accent'], ['Android', '#0066be', '#8ac6ff', 'OrbitTheme.kt']].map(([c, l, d, w]) => `<div><div class="note" style="color:#4b5260;font-weight:600">${c}</div><div class="row" style="gap:6px;margin-top:6px"><span style="width:44px;height:28px;border-radius:6px;background:${l}"></span><span style="width:44px;height:28px;border-radius:6px;background:${d === 'system' ? 'repeating-linear-gradient(45deg,#ccc 0 4px,#eee 4px 8px)' : d}"></span></div><div class="note" style="margin-top:4px">${l} / ${d} · ${w}</div></div>`).join('')}
<div style="font:600 28px Inter;color:#8a909b">→</div>
<div><div class="note" style="color:#4b5260;font-weight:600">All four clients</div><div class="row" style="gap:6px;margin-top:6px"><span style="width:44px;height:28px;border-radius:6px;background:#1f2329"></span><span style="width:44px;height:28px;border-radius:6px;background:#e6e8eb;box-shadow:inset 0 0 0 1px #dee0e3"></span><span style="width:44px;height:28px;border-radius:6px;background:linear-gradient(135deg,#5b8bff,#3370ff)"></span></div><div class="note" style="margin-top:4px">ink #1F2329 / #E6E8EB for every control · #3370FF only in the logo</div></div>
</div></div>`,
  extra: `
<div class="sb-box" style="margin-top:20px"><h3>Surfaces and lines</h3><div class="sw-grid">
${sw('bg', 'page canvas', '#ffffff', '#202023')}${sw('raised', 'cards, rows, popovers', '#ffffff', '#2b2b2e')}${sw('sunken', 'grouped page behind cards (touch)', '#f7f8fa', '#17171a')}${sw('subtle', 'quiet panels, read-only fields', '#fafbfc', '#252528')}
${sw('hover', 'row hover', '#f5f6f7', '#343437')}${sw('hover-strong', 'pressed row, tinted button hover', '#e3e6eb', '#424246')}${sw('muted', 'tracks, chips, quiet badges, status tints', '#f1f1f4', '#38383c')}${sw('elevated', 'menus, dialogs, sheets', '#ffffff', '#343437')}
${sw('border', 'button frames, card edges', '#dee0e3', '#424246')}${sw('border-subtle', 'dividers, card edges', '#eceef1', '#343437')}${sw('scrim', 'behind modals', 'rgba(0,0,0,.45)', 'rgba(0,0,0,.6)')}${sw('control border', 'fields, checkboxes, switch off · ≥ 3:1', '#8b8f95', '#7d7d7f')}
</div></div>
<div class="sb-box" style="margin-top:20px"><h3>Text</h3><div class="sw-grid">
${sw('text-1', 'titles, body, values', '#1f2329', '#c9ced5')}${sw('text-2', 'secondary body, descriptions, quiet status', '#646a73', '#aeb4bd')}${sw('text-3', 'meta, captions, placeholders · ≥ 4.5', '#6d7178', '#9a9fa8')}${sw('text-4', 'icons and chevrons only · ≥ 3', '#8b8f95', '#858a93')}
</div></div>
<div class="sb-box" style="margin-top:20px"><h3>Ink · controls, selection, links, focus</h3><div class="sw-grid">
${sw('ink fill', 'primary button, switch on, checkbox · words in page colour', '#1f2329', '#e6e8eb')}${sw('ink fill hover / pressed', 'lighter in light, brighter in dark · pressed #000 / #C9CED5', '#3a3f47', '#ffffff')}${sw('ink text', 'links (underlined), selected titles, secondary button words', '#1f2329', '#e6e8eb')}${sw('selected tint', 'selected rows, options, chips', '#eceef1', 'rgba(255,255,255,.08)')}
${sw('focus line', '2 px, 1-px gap inside · ≥ 3:1', '#1f2329', '#e6e8eb')}${sw('focus halo', 'soft, outside the line', 'rgba(31,35,41,.16)', 'rgba(230,232,235,.22)')}
</div></div>
<div class="sb-box" style="margin-top:20px"><h3>State · no hues: the icon, the words and the shape say it</h3><div class="row" style="gap:28px;align-items:flex-start">
${[['Needs you', 'solid ink badge, ! icon; banner with an ink edge'], ['Failed', 'outlined ink badge, × icon'], ['Working', 'ink spinner, quiet badge'], ['Done', 'quiet grey badge, ✓ icon'], ['Invalid field', '2-px ink border, ! icon and the message']].map(([n, d]) => `<div style="max-width:190px"><div style="font:600 13px Inter;color:#1f2329">${n}</div><div class="note" style="margin-top:4px">${d}</div></div>`).join('')}
${sw('destructive fill', 'the one red: Delete buttons only, behind white', '#aa4941', '#a7463e')}
</div></div>
<div class="sb-box" style="margin-top:20px"><h3>Avatar palette · identity, not state · the same on every theme, white initials ≥ 4.5</h3><div class="row" style="gap:10px">${['#2e64e4', '#1a7f37', '#a5600a', '#c73933', '#5b4bd6', '#0f766e', '#646a73', '#b8327d'].map((c, i) => `<span style="display:inline-grid;place-items:center;width:36px;height:36px;border-radius:50%;background:${c};color:#fff;font:600 14px Inter">${i}</span>`).join('')}<span class="note">index = FNV-1a 32-bit of the stable id, mod 8 (sheet 20)</span></div></div>
${contrastBox()}`,
  foot: `
<div class="sb-foot">
  <div class="sb-box"><h3>Rules</h3><ul>
  <li><b>Roles, never raw colours.</b> A view names a role (<code>text-2</code>, <code>ink fill</code>); a hex literal outside the generated file fails the colour check.</li>
  <li><b>Readable by construction.</b> Text ≥ 4.5:1 and icons, control borders and the focus line ≥ 3:1 on every surface they sit on, in light, desktop dark and phone black. <code>contrast.mjs</code> composites each colour over the surface it really sits on and fails below that.</li>
  <li><b>State never rests on colour.</b> Every state has its icon and its words; "needs you" is the only solid badge, so it is the one thing a glance finds.</li>
  <li><b>One red.</b> Only the destructive fill is red, because deleting is the one thing that can't be undone. Red words, red borders and red icons are gone.</li>
  <li><b>Blue is the logo.</b> #3370FF stays in the app icon and the mark; no control uses it.</li>
  <li><b>Dark surfaces by density.</b> Desktop dark is #202023; touch dark is pure black (#000 page, #1C1C1E cards). Everything else in dark is shared.</li></ul></div>
  <div class="sb-box"><h3>What changes per client</h3><ul>
  <li><b>Web</b> (the source): buttons, switches, checkboxes, selection, links and focus go ink; status tints go quiet; red words go ink with their icon. Before and after on board F1c.</li>
  <li><b>macOS</b>: regenerated. <code>MacWebButtonStyle</code>'s blue fill becomes ink; <code>.tint</code> and accent read the ink role.</li>
  <li><b>iOS</b>: the accent asset becomes ink, so system controls (switches, nav-bar buttons) follow; destructive alert buttons keep the system red.</li>
  <li><b>Android</b>: <code>OrbitTheme.kt</code>'s primary becomes ink from the generated <code>OrbitTokens.kt</code>; 151 colour literals go through the check. Menus (#252527) and <code>surfaceVariant</code> (#292B2F) move to the phone-black values.</li></ul></div>
  <div class="sb-box"><h3>Decided</h3><ul>
  <li><b>12-13:</b> B, ink first (board F1d), and status without hues, S2 (board F1e).</li>
  <li><b>12-13:</b> focus is ink with a soft halo; it replaces the earlier "brand at 55%" ring.</li>
  <li><b>12-13:</b> phones keep pure black (board F1b): page #000, cards #1C1C1E, sheets and menus #2C2C2E.</li></ul></div>
</div>`,
});

const TY = [
  ['Page title', 'page header, nav bar', [20, 28, 600], [22, 28, 700], 'Mac <code>orbitPageTitle</code> (Mac only) · iOS <code>.title2</code> bold · Android <code>headlineMedium</code> 22/28 600 → 700'],
  ['Section title', 'card and dialog titles', [16, 24, 600], [17, 22, 600], 'iOS <code>.headline</code> · Android <code>titleMedium</code> 17/24 → 17/22'],
  ['Body', 'text, list titles, controls', [14, 22, 400], [17, 22, 400], '<code>orbitProse</code> (iOS <code>.body</code>) · Android <code>bodyLarge</code> 17/24 → 17/22'],
  ['Subtext', 'row second lines, descriptions', [13, 20, 400], [15, 20, 400], '<code>orbitSubtext</code> (iOS <code>.subheadline</code>) · Android <code>bodyMedium</code> 15/21 → 15/20'],
  ['Label', 'small buttons, badges, field help', [12, 20, 500], [13, 18, 500], '<code>orbitLabel</code> (iOS <code>.footnote</code>) · Android <code>labelMedium</code> 13/18, unchanged'],
  ['Meta', 'times, counts, captions', [12, 18, 400], [12, 16, 400], '<code>orbitMeta</code> is iOS <code>.caption2</code> (11) today → <code>.caption</code> (12) · Android <code>bodySmall</code> 13/18 → 12/16'],
  ['Overline', 'group headers', [11, 16, 500], [13, 18, 400], '<code>orbitSectionLabel</code> (iOS <code>.caption2</code>) → grouped-list header (<code>.footnote</code>) · Android <code>labelSmall</code> 11/16 → 13/18'],
  ['Mono', 'paths, branches, commands', [12, 18, 400], [13, 18, 400], '<code>orbitMono</code> (iOS <code>.footnote</code> mono) · Android <code>Mono</code>'],
];
S.push({
  slug: 'F2-type', num: 'F2', group: 'Foundations', title: 'Type scale',
  sub: 'Eight named steps, each with a desktop size and a touch size. Clients draw them in the system font (SF Pro, Roboto, the web\'s system stack); Inter stands in here. Touch sizes follow Dynamic Type / font scale. Desktop sizes are base sizes: the web follows browser zoom, and the Mac scales them with View ▸ Bigger / Smaller (<code>OrbitTextScale</code>).',
  extraTop: `<div class="sb-box" style="margin-top:24px"><div class="ty-head"><div>Step</div><div>Desktop · web, macOS</div><div>Touch · iOS, Android</div><div>Apple · Android name</div></div>
${TY.map(([k, use, d, t, n]) => `<div class="ty-row"><div class="k">${k}<span>${use}</span></div><div><div style="font:${d[2]} ${d[0]}px/${d[1]}px ${k === 'Mono' ? "'JetBrains Mono'" : 'Inter'}${k === 'Overline' ? ';text-transform:uppercase;letter-spacing:.04em;color:#8f959e' : ''}">Fix login redirect</div><div class="m">${d[0]}/${d[1]} · ${d[2]}</div></div><div><div style="font:${t[2]} ${t[0]}px/${t[1]}px ${k === 'Mono' ? "'JetBrains Mono'" : 'Inter'}${k === 'Overline' ? ';text-transform:uppercase;letter-spacing:.02em;color:#8f959e' : ''}">Fix login redirect</div><div class="m">${t[0]}/${t[1]} · ${t[2]}</div></div><div class="m">${n}</div></div>`).join('')}
</div>`,
  foot: `
<div class="sb-foot">
  <div class="sb-box"><h3>Rules</h3><ul>
  <li><b>Name the step, never a size.</b> The <code>font-tokens</code> check already bans <code>system(size:)</code> on Apple; the same check comes to Android's 121 <code>fontSize =</code> literals and to web CSS.</li>
  <li><b>Two weights in body copy</b>: 400 and 600. Use 500 only for labels and buttons; 700 only for touch page titles.</li>
  <li><b>Numbers that change in place</b> (counts, timers) use tabular figures.</li></ul></div>
  <div class="sb-box"><h3>What changes per client</h3><ul>
  <li><b>Web</b>: new <code>--type-*</code> variables. Existing CSS moves to them as each page migrates.</li>
  <li><b>Apple</b>: <code>Typography.swift</code> has most steps already; on iOS each maps to a text style (right-hand column), on the Mac to a size scaled by <code>OrbitTextScale</code>. Changes: iOS <code>orbitMeta</code> moves from <code>.caption2</code> to <code>.caption</code>; iOS gets a page-title step (today <code>orbitPageTitle</code> exists on the Mac only).</li>
  <li><b>Android</b>: the <code>Typography</code> in <code>OrbitTheme.kt</code> is close to the iOS ramp. Changes: line heights 24 → 22 for body and section title, 21 → 20 for subtext, <code>bodySmall</code> 13 → 12, <code>labelSmall</code> 11 → 13, page title weight 600 → 700. Literal sizes go through the check.</li></ul></div>
  <div class="sb-box"><h3>Question for you</h3><ul>
  <li>Touch body is 17 (iOS default); the web on a phone today draws 14–15. Should mobile web move to the touch column?</li></ul></div>
</div>`,
});

S.push({
  slug: 'F3-shape-space-motion', num: 'F3', group: 'Foundations', title: 'Space, shape, elevation, size, motion, icons',
  sub: 'The non-colour values every component on later sheets is measured in.',
  foot: `
<div class="sb-grid" style="grid-template-columns:1fr 1.4fr">
<div class="sb-box"><h3>Spacing · 4-pt steps</h3>${[[2, 'hairline gaps'], [4, 'icon ↔ text in badges'], [8, 'control gap, icon ↔ label'], [12, 'row padding, list gaps'], [16, 'card padding, touch page margin'], [20, 'dialog padding, desktop page margin'], [24, 'section gap'], [32, 'page section gap'], [40, 'empty-state padding']].map(([v, u]) => `<div class="sp-bar"><span style="width:28px">${v}</span><i style="width:${v * 6}px"></i><span style="font-family:Inter;color:#8a909b">${u}</span></div>`).join('')}</div>
<div class="sb-box"><h3>Radius</h3><div class="rad-grid">${[[4, 'xs', 'badges (small), code'], [6, 'sm', 'small buttons and fields'], [10, 'md', 'buttons, fields, selects, segmented, cards (desktop)'], [12, 'lg', 'large controls, popovers, toasts'], [14, 'card (touch)', 'touch cards'], [16, 'sheet (touch)', 'system sheet corners (about 16)'], [18, 'pop', 'menus, select lists, dialogs'], [999, 'pill', 'chips, switches, avatars']].map(([r, n, u]) => `<div class="rad"><i style="border-radius:${Math.min(r, 32)}px"></i>${n} · ${r === 999 ? '∞' : r}<span>${u}</span></div>`).join('')}</div>
<p class="note" style="margin-top:12px;color:#6b7280">Today the web already matches: buttons, fields and selects are 10 (small 6, large 12), menus 18, popovers 12. Apple uses 10 different literals and Android 8 everywhere; both move to these steps.</p></div>
</div>
<div class="sb-grid" style="grid-template-columns:1.4fr 1fr">
<div class="sb-box"><h3>Elevation · three levels, no others</h3><div class="elev-grid">
<div class="elev" style="border:1px solid #eceef1">0 · Flat<span>Page and rows. Separation by colour and 1px lines.</span></div>
<div class="elev" style="border:1px solid #eceef1;box-shadow:0 1px 2px rgba(0,0,0,.04)">1 · Raised<span>Cards. Border-subtle and a 1px shadow (light only).</span></div>
<div class="elev" style="box-shadow:0 12px 32px rgba(0,0,0,.08),0 2px 6px rgba(0,0,0,.04);border:1px solid #eceef1">2 · Floating<span>Menus, popovers, dialogs, toasts, sheets. Shadow plus scrim when modal.</span></div></div>
<p class="note" style="margin-top:10px;color:#6b7280">Android turns off Material tonal elevation (<code>surfaceTint</code>), so a raised surface keeps the same colour as on the other clients.</p></div>
<div class="sb-box"><h3>Control size and hit target</h3>${table(['', 'Desktop', 'Touch'], [['small', '24', '30'], ['medium (default)', '32', '36'], ['large', '40', '50'], ['minimum hit target', 'the control itself', '44 pt iOS · 48 dp Android, never overlapping a neighbour\'s'], ['list row', '52', '60 (44 pt / 48 dp minimum)'], ['menu item', '38', '44 pt / 48 dp'], ['text field', '32', '44 pt / 48 dp']])}
<p class="note" style="margin-top:8px;color:#6b7280">On touch, a control drawn smaller than the hit target keeps its look. Its tappable area grows invisibly (dashed outline on later sheets).</p></div>
</div>
<div class="sb-grid">
<div class="sb-box"><h3>Motion</h3>${table(['Token', 'Value', 'Use'], [['fast', '120 ms ease-out', 'hover, press, colour changes'], ['base', '200 ms ease-out', 'switch, checkbox, segmented slide, fold'], ['slow', '300 ms cubic(.2,.8,.2,1)', 'dialogs, drawers, sheets, toasts'], ['reduced motion', 'see right', 'all clients honour the system setting']])}</div>
<div class="sb-box"><h3>Reduced motion · what each moving thing does instead</h3>${table(['Thing', 'Normally', 'With reduced motion'], [['spinner', 'turns', 'keeps turning (it is the only sign of work)'], ['progress bar', 'fills; indeterminate slides', 'fills; indeterminate pulses opacity'], ['skeleton', 'shimmer 1.4 s', 'still grey, no shimmer'], ['segmented, switch, checkbox', 'slide 200 ms', 'change at once'], ['toast', 'slides in', 'fades in'], ['dialog, sheet, drawer', 'scale or slide 300 ms', 'fade 150 ms']])}</div>
<div class="sb-box"><h3>Icons · glyph sets stay native, meaning is shared</h3>${table(['Meaning', 'Web', 'Apple (SF Symbol)', 'Android'], [['add', 'PlusOutlined', 'plus', 'Add'], ['more actions', 'MoreOutlined', 'ellipsis', 'MoreVert → MoreHoriz'], ['delete', 'DeleteOutlined', 'trash', 'Delete'], ['close', 'CloseOutlined', 'xmark', 'Close'], ['settings', 'SettingOutlined', 'gearshape', 'Settings'], ['sizes', '14 / 16 / 20', '13 / 15 / 17 pt (text-relative)', '16 / 20 / 24 dp']])}
<p class="note" style="margin-top:8px;color:#6b7280">The full map (about 60 meanings) is a table in the spec. Android moves its ⋮ to ⋯ so the "more" glyph matches the other clients.</p></div>
</div>`,
});

// ======================= WAVE 1 =======================
const VARS = [['Primary', 'primary'], ['Secondary', 'secondary'], ['Text', 'text'], ['Link', 'link'], ['Primary · destructive', 'primary destructive'], ['Secondary · destructive', 'secondary destructive'], ['Text · destructive', 'text destructive']];
S.push({
  slug: '01-button', num: '01', group: 'Wave 1 · actions and status', title: 'Button',
  sub: 'A labelled action. Four kinds by emphasis, plus a destructive flag that works on any kind. At most one primary button per surface.',
  desk: () => `<table class="mx"><tr><th></th><th>Default</th><th>Hover</th><th>Pressed</th><th>Focus</th><th>Disabled</th><th>Loading</th></tr>
${VARS.map(([n, c]) => `<tr><td class="rl">${n}</td>${['', 'is-hover', 'is-active', 'is-focus', 'is-disabled'].map((st) => `<td>${btn(n.includes('destr') ? 'Delete' : 'Save', `${c} ${st}`, n.includes('destr') && !c.startsWith('primary') ? 'trash' : undefined)}</td>`).join('')}<td><span class="o-btn ${c} is-loading">${spin(c.startsWith('primary') ? 's14 mono' : 's14')}<span>${n.includes('destr') ? 'Delete' : 'Save'}</span></span></td></tr>`).join('')}
</table>
<p class="cap gap">Sizes · with icon · icon after</p>
<div class="row">${btn('Small', 'secondary sm')}${btn('Medium', 'secondary')}${btn('Large', 'secondary lg')}${btn('New task', 'primary', 'plus')}${btn('Run now', 'secondary', 'play')}${btn('Branch', 'text', 'down', true)}${btn('New task', 'primary sm', 'plus')}</div>`,
  touch: () => `<div class="row" style="align-items:flex-start;gap:20px">
<div class="phone"><p class="cap">Kinds · default and pressed</p>
<div class="col" style="gap:10px">${VARS.slice(0, 4).map(([n, c]) => `<div class="row" style="gap:10px">${btn('Save', c)}${btn('Save', `${c} is-active`)}${btn('Save', `${c} is-disabled`)}</div>`).join('')}
<div class="row" style="gap:10px">${btn('Delete', 'primary destructive')}${btn('Delete', 'secondary destructive', 'trash')}${btn('Delete', 'text destructive', 'trash')}</div></div>
<p class="cap gap">Sizes</p><div class="row" style="gap:10px">${btn('Small', 'secondary sm')}${btn('Medium', 'secondary')}${btn('Large', 'secondary lg')}</div></div>
<div class="phone"><p class="cap">Page action · full width, large</p>
<div class="col" style="gap:10px">${btn('Start task', 'primary lg block')}${btn('Start task', 'primary lg block is-active')}<span class="o-btn primary lg block is-loading">${spin('s20 mono')}<span>Starting…</span></span>${btn('Not now', 'text lg block')}</div>
<p class="cap gap">Small button · hit area 44 pt iOS, 48 dp Android</p><div class="row"><span class="hit" style="width:auto;padding:7px 0">${btn('Retry', 'secondary sm')}</span><span class="hit dp" style="width:auto;padding:9px 0">${btn('Retry', 'secondary sm')}</span><span class="note">dashed = tappable area</span></div></div></div>`,
  measure: [['Height s / m / l', '24 / 32 / 40', '30 / 36 / 50'], ['Padding (side)', '7 / 15 / 15', '12 / 16 / 20'], ['Radius s / m / l', '6 / 10 / 12', '8 / 10 / 14'], ['Label', '14 / 14 / 16 · 400 (the web today)', '15 / 15 / 17 · 500 (proposed)'], ['Hit target', 'the button', '44 pt iOS · 48 dp Android'], ['Icon ↔ label', '8', '6'], ['Focus', '2-px ink line, 1-px gap, soft halo', 'system (keyboard only)'], ['Loading', 'spinner replaces icon; 65%', 'same; label may change']],
  rules: ['<b>One primary per surface</b> (a page, card, dialog or sheet). Use secondary for the rest; text for low-weight actions in toolbars and rows.', '<b>Destructive is a flag, not a kind.</b> In a dialog the destructive action is primary + destructive, the one red fill. In a row it is text + destructive: ink words with the trash icon, no red.', '<b>Order:</b> desktop footer right-aligned, Cancel then confirm. Touch stacks full-width, primary on top.', '<b>Labels are verbs</b> ("Delete project"), never "OK" or "Yes".', '<b>Loading</b> keeps the width, blocks a second press, and announces busy.', '<span class="dont">Don\'t</span> use link for actions that change data; link is for navigation.'],
  impl: { web: '<code>components/ui/Button</code>: one set of names (primary / secondary / text / link + <code>destructive</code>; small / medium / large); <code>dashed</code> dropped; <code>default</code> / <code>middle</code> stay as counted aliases', apple: '<code>OrbitButtonStyle(.primary, size:)</code> grows from <code>MacWebButtonStyle</code>; density by platform', android: '<code>OrbitButton(kind, size, destructive)</code> over Material <code>Button</code>', replaces: 'Web <code>*-btn</code> classes · Apple <code>.bordered</code>, <code>.borderedProminent</code>, <code>.borderless</code>, <code>.link</code>, 12 private styles · Android <code>TextButton</code>, <code>Button</code>, <code>OutlinedButton</code>, <code>FilledTonalButton</code>', native: 'press feedback (Android ripple, iOS highlight), haptics, keyboard and VoiceOver/TalkBack' },
});

const IB = [['Text (plain)', 'text'], ['Secondary', 'secondary'], ['Tinted circle', 'tinted circle'], ['Primary circle', 'primary circle'], ['Destructive', 'text destructive']];
S.push({
  slug: '02-icon-button', num: '02', group: 'Wave 1 · actions and status', title: 'Icon button',
  sub: 'A button with only an icon. It always has an accessible name, which also shows as the tooltip on desktop. It comes in Button\'s kinds plus a circle shape for floating and header actions.',
  desk: () => `<table class="mx"><tr><th></th><th>Default</th><th>Hover</th><th>Pressed</th><th>Focus</th><th>Disabled</th><th>Small</th><th>Large</th></tr>
${IB.map(([n, c]) => `<tr><td class="rl">${n}</td>${['', 'is-hover', 'is-active', 'is-focus', 'is-disabled'].map((st) => `<td>${btn('', `icon-only ${c} ${st}`, c.includes('destr') ? 'trash' : c.includes('primary') ? 'send' : 'more')}</td>`).join('')}<td>${btn('', `icon-only sm ${c}`, c.includes('destr') ? 'trash' : c.includes('primary') ? 'send' : 'more')}</td><td>${btn('', `icon-only lg ${c}`, c.includes('destr') ? 'trash' : c.includes('primary') ? 'send' : 'more')}</td></tr>`).join('')}
</table>
<p class="cap gap">With a badge · in a toolbar · with its tooltip</p>
<div class="row"><span class="o-btn icon-only text">${I('bell')}<i class="o-dotbadge"></i></span><span class="o-btn icon-only text">${I('search')}</span><span class="o-btn icon-only text">${I('filter')}</span><span class="o-vdiv"></span><span class="o-btn icon-only text is-hover">${I('share')}</span><span class="o-tip" style="margin-left:4px">Share link<span class="k">⌘⇧C</span></span></div>`,
  touch: () => `<div class="row" style="align-items:flex-start;gap:20px"><div class="phone"><p class="cap">Header actions · 44-pt hit area (48 dp on Android)</p>
<div class="row" style="justify-content:space-between"><span class="hit">${btn('', 'icon-only tinted circle sm', 'left')}</span><span style="font:600 17px Inter">Project</span><span class="row" style="gap:0"><span class="hit">${btn('', 'icon-only tinted circle sm', 'search')}</span><span class="hit">${btn('', 'icon-only tinted circle sm', 'more')}</span></span></div>
<p class="cap gap">Kinds · default and pressed</p>${IB.map(([n, c]) => `<div class="row" style="margin-bottom:10px"><span class="rl note" style="width:110px">${n}</span>${btn('', `icon-only ${c}`, c.includes('destr') ? 'trash' : c.includes('primary') ? 'send' : 'more')}${btn('', `icon-only ${c} is-active`, c.includes('destr') ? 'trash' : c.includes('primary') ? 'send' : 'more')}${btn('', `icon-only ${c} is-disabled`, c.includes('destr') ? 'trash' : c.includes('primary') ? 'send' : 'more')}</div>`).join('')}</div>
<div class="phone"><p class="cap">Composer send · large primary circle</p><div class="row" style="justify-content:flex-end">${btn('', 'icon-only primary circle', 'send')}${btn('', 'icon-only primary circle is-disabled', 'send')}${btn('', 'icon-only tinted circle', 'stop')}</div>
<p class="note" style="margin-top:14px">On touch there is no tooltip: the accessible name is read by VoiceOver/TalkBack, and long-press shows it as a hint on iOS.</p></div></div>`,
  measure: [['Size s / m / l', '24 / 32 / 40 square', '30 / 36 / 50 square'], ['Glyph', '14 / 16 / 18', '15 / 17 / 20'], ['Shape', 'Button radius; circle for floating', 'circle in headers and composer'], ['Hit target', 'the button', '≥ 44 pt / 48 dp'], ['Badge dot', '8, 2-px ring in bg', '8, 2-px ring']],
  rules: ['<b>Every icon button has a name</b>: it is the desktop tooltip and the screen-reader label. The build fails without it (a lint on each client).', '<b>Only for well-known actions</b> (more, close, search, send, copy). If a person would have to guess, use a Button with a label.', '<b>Toolbars use text kind</b>; framed icon buttons only beside framed buttons.', '<b>"More" is ⋯ everywhere.</b> Android\'s ⋮ moves to ⋯.'],
  impl: { web: '<code>Button</code> with <code>icon</code> and no children (exists); <code>shape="circle"</code> added', apple: '<code>OrbitIconButton(symbol, label:, kind:)</code>', android: '<code>OrbitIconButton(icon, label, kind)</code>', replaces: 'Apple <code>.plain</code> + <code>Image</code> buttons, <code>CirclePress</code> · Android <code>IconButton</code>, <code>FilledIconButton</code>, <code>SessionHeaderCircleButton</code>, <code>SheetCircleIconButton</code>', native: 'toolbar placement (macOS toolbar, iOS nav bar)' },
});

const TONES = [['Neutral', 'neutral', 'Draft'], ['Working', 'brand', 'Running'], ['Done', 'success', 'Done'], ['Needs you', 'warning', 'Waiting'], ['Failed', 'error', 'Failed'], ['Fixing', 'purple', 'Fixing']];
S.push({
  slug: '03-badge', num: '03', group: 'Wave 1 · actions and status', title: 'Badge, count and chip',
  sub: 'Badge: a short, read-only status label. Count: a number on an icon or tab. Chip: a pressable filter or choice. These three cover all of today\'s pills, tags and chips.',
  desk: () => `<table class="mx"><tr><th></th><th>Tinted (default)</th><th>With icon</th><th>With dot</th><th>Outline</th><th>Solid</th><th>Small</th></tr>
${TONES.map(([n, t, w]) => `<tr><td class="rl">${n}</td><td><span class="o-badge tone-${t}">${w}</span></td><td><span class="o-badge tone-${t}">${I(t === 'success' ? 'check' : t === 'error' ? 'close' : t === 'warning' ? 'warn' : t === 'brand' ? 'play' : t === 'purple' ? 'refresh' : 'edit')}${w}</span></td><td><span class="o-badge tone-${t}"><i class="dot"></i>${w}</span></td><td><span class="o-badge outline tone-${t}">${w}</span></td><td><span class="o-badge solid tone-${t}">${w}</span></td><td><span class="o-badge sm tone-${t}">${w}</span></td></tr>`).join('')}</table>
<p class="cap gap">Count</p><div class="row"><span class="o-count">1</span><span class="o-count">12</span><span class="o-count">99+</span><span class="o-count muted">3</span><span class="o-seg"><span class="on">Open <span class="o-count muted">4</span></span><span>Done</span></span></div>
<p class="cap gap">Chip · filter and choice</p><div class="row"><span class="o-chip">All</span><span class="o-chip sel">${I('check')}Running</span><span class="o-chip is-hover">Waiting</span><span class="o-chip sel">Label: infra ${I('close')}</span><span class="o-chip is-disabled">Archived</span><span class="o-chip">${I('plus')}Add filter</span></div>`,
  touch: () => `<div class="row" style="align-items:flex-start;gap:20px"><div class="phone"><p class="cap">Badges in rows</p>
${TONES.map(([n, t, w]) => `<div class="row" style="margin-bottom:8px"><span class="o-badge tone-${t}">${w}</span><span class="o-badge tone-${t}"><i class="dot"></i>${w}</span><span class="o-badge sm tone-${t}">${w}</span></div>`).join('')}</div>
<div class="phone"><p class="cap">Filter chips · scroll sideways</p><div class="row" style="flex-wrap:nowrap;overflow:hidden"><span class="o-chip sel">${I('check')}Running</span><span class="o-chip">Waiting</span><span class="o-chip">Done</span><span class="o-chip">Failed</span></div>
<p class="cap gap">Count</p><div class="row"><span class="o-count">1</span><span class="o-count">12</span><span class="o-count">99+</span><span class="o-count muted">3</span></div></div></div>`,
  measure: [['Badge height', '22 (small 18)', '24 (small 18)'], ['Badge text', '12 · 500', '13 · 500'], ['Badge radius', '6 (small 5)', '7'], ['Count', '18 high, pill, 11 · 600', '20 high, 12 · 600'], ['Chip', '28 high, pill, 13', '32 high, pill, 15'], ['Chip selected', 'neutral tint + ink border + check', 'same']],
  rules: ['<b>Tinted is the default.</b> Use solid only for one state that must stand out in a dense list (Failed). Outline is for tags a person added.', '<b>Words carry the state</b>; colour backs them up. "Done" not "✓".', '<b>Badges are not pressable.</b> If it filters or opens something, it is a Chip.', '<b>Count shows 99+</b> above 99, and nothing at 0.', '<b>Status has no hue</b> (owner 12-13): needs you is solid ink, failed is outlined, the rest is quiet grey with its icon. The web\'s blue/green/orange/gold presets all map onto these six.'],
  impl: { web: '<code>Badge</code> (exists; tones collapse to six), <code>Count</code>, <code>Chip</code> new', apple: '<code>OrbitBadge(tone:)</code>, <code>OrbitCount</code>, <code>OrbitChip</code>', android: '<code>OrbitBadge</code>, <code>OrbitCount</code>, <code>OrbitChip</code>', replaces: 'Apple ~33 private <code>*Pill/*Chip/*Badge/*Tag</code> views · Android <code>Badge</code>, <code>FilterChip</code>, <code>AssistChip</code> · web per-page tag CSS', native: 'tab-bar badges (system)' },
});

S.push({
  slug: '04-progress', num: '04', group: 'Wave 1 · actions and status', title: 'Spinner and progress',
  sub: 'Spinner: something is happening and we can\'t say how much is left. Progress bar: we can. Only one spinner per region at a time.',
  desk: () => `<p class="cap">Spinner · 14 inline · 20 block · 32 page</p><div class="row" style="gap:24px">${spin('s14')}${spin('s20')}${spin('s32')}<span class="row" style="gap:8px">${spin('s14 ink')}<span class="note" style="font-size:14px;color:var(--t2)">Loading sessions…</span></span>${btn('Saving', 'primary is-loading', null).replace('<span>Saving', spin('s14 mono') + '<span>Saving')}</div>
<p class="cap gap">Progress bar · determinate</p><div class="col" style="gap:12px">${[[0, ''], [40, ''], [100, 'ok'], [70, 'err']].map(([v, c]) => `<div class="row"><div class="o-bar ${c}"><i style="width:${v}%"></i></div><span class="note">${c === 'ok' ? 'Done' : c === 'err' ? 'Upload failed' : `${v}%`}</span></div>`).join('')}<div class="row"><div class="o-bar indet"><i></i></div><span class="note">indeterminate (moves left → right)</span></div></div>
<p class="cap gap">Ring · determinate, for uploads in a row</p><div class="row">${[25, 60, 100].map((v) => `<svg class="o-ring" viewBox="0 0 40 40"><circle cx="20" cy="20" r="16" fill="none" stroke="var(--muted)" stroke-width="4"/><circle cx="20" cy="20" r="16" fill="none" stroke="${v === 100 ? 'var(--success-solid)' : 'var(--brand)'}" stroke-width="4" stroke-linecap="round" stroke-dasharray="${(v / 100) * 100.5} 200" transform="rotate(-90 20 20)"/></svg>`).join('')}</div>`,
  touch: () => `<div class="row" style="align-items:flex-start;gap:20px"><div class="phone"><p class="cap">Inline · block · page</p><div class="row" style="gap:20px">${spin('s14 ink')}${spin('s20')}${spin('s32')}</div>
<p class="cap gap">Pull-to-refresh and list footer stay native</p><div class="row" style="justify-content:center;padding:10px">${spin('s20 ink')}</div>
<p class="cap gap">Progress bar</p><div class="col" style="gap:10px"><div class="o-bar" style="width:100%"><i style="width:40%"></i></div><div class="o-bar ok" style="width:100%"><i style="width:100%"></i></div></div></div>
<div class="phone"><p class="cap">Page loading · centred, words after 1 s</p><div class="col" style="align-items:center;padding:40px 0">${spin('s32')}<span class="note" style="font-size:15px">Loading your workspace…</span></div></div></div>`,
  measure: [['Spinner sizes', '14 / 20 / 32', '14 / 20 / 32 (system glyph)'], ['Stroke', '2 / 2.5 / 3', 'system'], ['Colour', 'ink (text-1); text-2 inline', 'same'], ['Bar height', '6, radius 3', '4, radius 2'], ['Delay before showing', '300 ms', '300 ms'], ['Words after', '1 s for page loads', '1 s']],
  rules: ['<b>Wait 300 ms before showing</b> any spinner, so quick loads don\'t flash.', '<b>Use a skeleton</b> (sheet 21) when the shape of the result is known. Use a spinner when it isn\'t.', '<b>A busy button keeps its width</b> and swaps its icon for the spinner; never a spinner beside a button.', '<b>Error ends progress</b>: the bar turns destructive and words say what failed and offer Retry.', 'The web\'s four-dot spinner becomes the ring, so all clients spin alike.', '<b>Reduced motion</b>: the spinner keeps turning (it is the only sign of work); an indeterminate bar pulses instead of sliding.'],
  impl: { web: '<code>Spinner</code> (ring), <code>Progress</code> new', apple: '<code>OrbitSpinner(size:)</code>, <code>OrbitProgress(value:)</code> over <code>ProgressView</code>', android: '<code>OrbitSpinner</code>, <code>OrbitProgress</code> over Material indicators', replaces: 'direct <code>ProgressView</code> (249), <code>CircularProgressIndicator</code> (114), <code>LinearProgressIndicator</code> (36) with ad hoc size/tint', native: 'iOS activity-indicator glyph, pull-to-refresh' },
});

S.push({
  slug: '05-divider', num: '05', group: 'Wave 1 · actions and status', title: 'Divider',
  sub: 'A 1-px line that separates groups. It has a colour and an inset, and nothing else. Use a divider only when spacing alone can\'t separate the groups.',
  desk: () => `<div class="col" style="max-width:520px"><p class="cap">Full width</p><div class="o-div"></div><p class="cap gap">Strong (between page regions)</p><div class="o-div strong"></div><p class="cap gap">With label</p><div class="o-div-label">Earlier</div><p class="cap gap">Vertical (toolbar groups)</p><div class="row"><span class="o-btn icon-only text">${I('edit')}</span><span class="o-btn icon-only text">${I('copy')}</span><span class="o-vdiv"></span><span class="o-btn icon-only text">${I('trash')}</span></div></div>`,
  touch: () => `<div class="phone grouped"><p class="cap">Inset under text, not under the icon</p><div class="o-group">${['Notifications', 'Language', 'Appearance'].map((t) => `<div class="o-grow">${I('gear')}<span class="grow">${t}</span>${I('right')}</div>`).join('')}</div></div>`,
  measure: [['Weight', '1 px', '1 px (hairline allowed)'], ['Colour', 'border-subtle; strong = border', 'same'], ['Inset in lists', 'none (rows are rounded)', 'to the text start'], ['Label', '12 · 500 · text-3', '13']],
  rules: ['<b>Prefer space over lines.</b> A divider between items that are already 16 px apart is noise.', '<b>Inset dividers</b> on touch lists start where the text starts.', '<span class="dont">Don\'t</span> stack a divider against a card edge or a section header.'],
  impl: { web: 'CSS <code>.orbit-divider</code>', apple: '<code>OrbitDivider(inset:)</code>', android: '<code>OrbitDivider(inset)</code>', replaces: 'tokens only; no check (270 Apple and 234 Android calls keep working)', native: 'List separators on iOS/Android' },
});

// ======================= WAVE 2 =======================
const field = (cls, inner) => `<span class="o-field ${cls}">${inner}</span>`;
S.push({
  slug: '06-text-field', num: '06', group: 'Wave 2 · inputs', title: 'Text field',
  sub: 'One line of text. Password, number and search are forms of it, not separate components. The label and messages around it come from Field (sheet 13).',
  desk: () => `<table class="mx">
<tr><td class="rl">Empty · filled · hover</td><td>${field('', '<span class="ph">Project name</span>')}</td><td>${field('', '<span class="val">orbit-web</span>')}</td><td>${field('is-hover', '<span class="val">orbit-web</span>')}</td></tr>
<tr><td class="rl">Focus · invalid · warning</td><td>${field('is-focus', '<span class="val">orbit-web<i class="caret"></i></span>')}</td><td>${field('is-invalid', '<span class="val">orbit web</span>')}<div class="o-msg err">Use letters, digits and dashes</div></td><td>${field('is-warning', '<span class="val">main</span>')}<div class="o-msg warn">Pushes straight to main</div></td></tr>
<tr><td class="rl">Disabled · read-only</td><td>${field('is-disabled', '<span class="val">orbit-web</span>')}</td><td>${field('is-readonly', '<span class="val">ws01.orbit.local</span>' + I('copy'))}</td><td></td></tr>
<tr><td class="rl">Search · password · number</td><td>${field('', I('search') + '<span class="val">deploy</span><span class="clear">' + I('close') + '</span>')}</td><td>${field('', '<span class="val">••••••••••</span>' + I('eye'))}</td><td>${field('', '<span class="val">30</span><span class="note">min</span><span class="step"><span>' + I('up') + '</span><span>' + I('down') + '</span></span>')}</td></tr>
<tr><td class="rl">Small · medium · large</td><td>${field('sm', '<span class="ph">Small</span>')}</td><td>${field('', '<span class="ph">Medium</span>')}</td><td>${field('lg', '<span class="ph">Large</span>')}</td></tr></table>`,
  touch: () => `<div class="row" style="align-items:flex-start;gap:20px"><div class="phone"><p class="cap">Standalone fields · 44 high, 17, label above</p><div class="col" style="gap:12px"><div><label class="o-flabel">Project name</label>${field('', '<span class="ph">e.g. orbit-web</span>')}</div><div><label class="o-flabel">Slug</label>${field('is-focus', '<span class="val">orbit-web<i class="caret"></i></span>')}</div><div><label class="o-flabel">Folder name</label>${field('is-invalid', '<span class="val">orbit web</span>')}<div class="o-msg err">Use letters, digits and dashes</div></div>${field('', I('search') + '<span class="val">deploy</span><span class="clear">' + I('close') + '</span>')}</div></div>
<div class="phone grouped"><p class="cap">Inside a grouped form · borderless</p><div class="o-ghead">Workspace</div><div class="o-group"><div class="o-grow"><span style="width:90px">Name</span><span class="grow">orbit-web</span></div><div class="o-grow"><span style="width:90px">Folder</span><span class="grow" style="color:var(--t3)">~/code/orbit</span></div></div><div class="o-gfoot">Inside a grouped list, a field has no frame. The row is the field.</div></div></div>`,
  measure: [['Height s / m / l', '24 / 32 / 40', '— / 44 / 50 (48 dp minimum on Android)'], ['Radius s / m / l', '6 / 10 / 12', '10'], ['Padding', '11 (small 7)', '12'], ['Text / placeholder', '14 · text-1 / text-3', '17'], ['Label', 'above, 14 · 500 (Field, sheet 13)', 'above, 15; or the grouped row'], ['Focus', '2-px ink line + soft halo', 'ink line'], ['Invalid', 'destructive border; message below', 'same'], ['Clear button', '16 circle, only when filled', 'same (iOS native clear)']],
  rules: ['<b>Every field has a visible label</b> or sits in a row that names it. Placeholder is an example, never the label.', '<b>Validate on change after the first blur</b>; never mark a field red before the person typed.', '<b>Messages are one sentence</b> that says how to fix it.', '<b>Read-only</b> looks quiet and offers Copy; disabled means it can\'t be used right now, and says why nearby.', '<b>Secrets</b> use the password form: shown masked, with a Show toggle.'],
  impl: { web: '<code>Input</code>, <code>PasswordInput</code>, <code>NumberInput</code> (exist; metrics unchanged, colours from F1)', apple: '<code>OrbitTextField(kind: .plain/.search/.secure/.number)</code>', android: '<code>OrbitTextField(kind)</code> over <code>BasicTextField</code>', replaces: 'web raw <code>&lt;input&gt;</code> (42) · Apple <code>TextField</code> (111), <code>SecureField</code> (11) with ad hoc frames · Android <code>OutlinedTextField</code> (95), <code>BasicTextField</code> (8)', native: 'keyboard types, autofill, iOS clear button, text selection' },
});

S.push({
  slug: '07-text-area', num: '07', group: 'Wave 2 · inputs', title: 'Text area',
  sub: 'Several lines of text that grow with their content up to a limit. The session composer is a composite view and is not covered here.',
  desk: () => `<div class="row" style="align-items:flex-start;gap:16px">${['', 'is-focus', 'is-invalid', 'is-disabled'].map((st, i) => `<div><span class="o-field area ${st}" style="width:220px">${i === 0 ? '<span class="ph">Describe what done looks like…</span>' : '<span>The login page sends people back to /home after sign-in instead of the page they came from.' + (st === 'is-focus' ? '<i class="caret"></i>' : '') + '</span>'}<span class="cnt">${i === 2 ? '2,140 / 2,000' : i === 0 ? '' : '96 / 2,000'}</span></span>${i === 2 ? '<div class="o-msg err">Keep it under 2,000 characters</div>' : ''}</div>`).join('')}</div>
<p class="note" style="margin-top:14px">Grows from 3 lines to 10, then scrolls. Shows a counter only when there is a limit, from 80% of it.</p>`,
  touch: () => `<div class="phone grouped"><div class="o-ghead">Description</div><div class="o-group" style="padding:12px 16px;min-height:120px;font:400 17px/1.4 Inter">The login page sends people back to /home after sign-in instead of the page they came from.<i class="caret" style="display:inline-block;width:2px;height:20px;background:var(--brand);vertical-align:-4px"></i></div><div class="o-gfoot">96 / 2,000</div></div>`,
  measure: [['Min / max lines', '3 / 10', '3 / 8'], ['Padding', '8 × 11', '12 × 16'], ['Counter', '12 · text-3, from 80% of limit', '13, below the group'], ['States', 'as Text field', 'as Text field']],
  rules: ['<b>Auto-grow</b>, then scroll inside. The page never jumps while typing.', '<b>Enter makes a new line</b>; only the composer sends on Enter.', '<b>Counter only with a limit</b>, and only near it.'],
  impl: { web: '<code>Textarea</code> (exists)', apple: '<code>OrbitTextArea</code> over <code>TextEditor</code>/<code>TextField(axis: .vertical)</code>', android: '<code>OrbitTextArea</code>', replaces: 'Apple <code>TextEditor</code> (5) · Android multi-line <code>OutlinedTextField</code> · web raw <code>&lt;textarea&gt;</code> (4)', native: 'keyboard, dictation' },
});

const pop = (inner, extra = '') => `<div class="o-pop" ${extra}>${inner}</div>`;
S.push({
  slug: '08-select', num: '08', group: 'Wave 2 · inputs', title: 'Select',
  sub: 'Pick one (or a few) from a known list. On desktop it is a field that opens a list. On touch it is a row that opens the system menu, or a full list page when there are more than about seven options.',
  desk: () => `<div class="row" style="align-items:flex-start;gap:28px"><div class="col" style="gap:12px">
${field('o-select', '<span class="ph">Choose a model</span><span class="arrow">' + I('down') + '</span>')}${field('o-select', '<span class="val">Claude Sonnet 5.5</span><span class="arrow">' + I('down') + '</span>')}${field('o-select is-hover', '<span class="val">Claude Sonnet 5.5</span><span class="arrow">' + I('down') + '</span>')}${field('o-select is-invalid', '<span class="ph">Choose a model</span><span class="arrow">' + I('down') + '</span>')}${field('o-select is-disabled', '<span class="val">Claude Sonnet 5.5</span><span class="arrow">' + I('down') + '</span>')}
<p class="cap" style="margin:6px 0 0">Free entry (Autocomplete) · typing stays free</p>${field('is-focus', '<span class="val">sam@<i class="caret"></i></span>')}
${pop(`<div class="o-grp">Suggestions · ↑↓ to pick</div><div class="o-opt"><span class="grow">sam@orbit.dev</span></div><div class="o-opt"><span class="grow">sam.lee@example.com</span></div>`, 'style="width:260px"')}
<p class="note" style="margin:0">Nothing is highlighted until ↑/↓, so Enter submits what was typed.</p>
<p class="cap" style="margin:6px 0 0">Several</p>${field('o-select', '<span class="val" style="display:flex;gap:4px"><span class="o-tag">infra' + I('close') + '</span><span class="o-tag">web' + I('close') + '</span></span><span class="arrow">' + I('down') + '</span>')}</div>
<div class="col" style="gap:6px">${field('o-select is-focus', '<span class="val">Claude Sonnet 5.5</span><span class="arrow">' + I('up') + '</span>')}
${pop(`<div class="o-grp">Anthropic</div><div class="o-opt"><span class="grow">Claude Opus 5.5</span></div><div class="o-opt sel"><span class="grow">Claude Sonnet 5.5</span>${I('check')}</div><div class="o-opt is-hover"><span class="grow">Claude Haiku 5.5</span></div><div class="o-sep"></div><div class="o-grp">OpenAI</div><div class="o-opt"><span class="grow">GPT-5.5</span></div><div class="o-opt dis"><span class="grow">GPT-5.5 Pro</span><span class="sub">No key</span></div>`, 'style="width:260px"')}</div></div>`,
  touch: () => `<div class="row" style="align-items:flex-start;gap:20px"><div class="phone grouped"><p class="cap">Few options · row opens a menu</p><div class="o-group"><div class="o-grow"><span class="grow">Model</span><span class="val">Sonnet 5.5</span>${I('down')}</div><div class="o-grow"><span class="grow">Effort</span><span class="val">Medium</span>${I('down')}</div></div>
<div style="margin:10px 0 0 120px">${pop('<div class="o-opt"><span class="grow">Low</span></div><div class="o-opt"><span class="grow">Medium</span>' + I('check') + '</div><div class="o-opt"><span class="grow">High</span></div>', 'style="min-width:200px"')}</div></div>
<div class="phone grouped"><p class="cap">Many options · row pushes a list</p><div class="o-navbar"><span class="l">${I('left')}Back</span>Model<span class="r"></span></div><div class="o-ghead" style="margin-top:6px">Anthropic</div><div class="o-group">${['Claude Opus 5.5', 'Claude Sonnet 5.5', 'Claude Haiku 5.5'].map((m, i) => `<div class="o-grow"><span class="grow">${m}</span>${i === 1 ? `<span style="color:var(--brand)">${I('check')}</span>` : ''}</div>`).join('')}</div><div class="o-ghead" style="margin-top:16px">OpenAI</div><div class="o-group"><div class="o-grow"><span class="grow">GPT-5.5</span></div><div class="o-grow" style="color:var(--dis-text)"><span class="grow">GPT-5.5 Pro<span class="sub">No key</span></span></div></div></div></div>`,
  measure: [['Trigger', 'Text field metrics + chevron', 'grouped row, value in text-3'], ['List', 'radius 18, padding 8, shadow level 2', 'system menu, or pushed page'], ['Option', '38 high, 15, radius 10, padding 7 × 12', '44 pt / 48 dp high, 17'], ['Selected', 'neutral tint + check', 'check in ink'], ['Group header', '13 · text-3, padding 5 × 12', '13 · grouped-list header'], ['Sizes', 'small 24 · medium 32 (the web today); large 40 proposed', 'one size'], ['Free entry', 'Autocomplete: free text + suggestions; Enter submits unless one is picked with ↑/↓', 'text field + suggestion list']],
  rules: ['<b>2–3 short options in view?</b> Use Segmented (sheet 12) instead.', '<b>More than ~7 options</b> get a search field at the top (desktop) or a pushed page (touch).', '<b>Disabled options say why</b> ("No key") instead of disappearing.', '<b>Several values</b> show as removable tags; more than three collapse to "+N".', '<b>Free entry is Autocomplete, not Select</b> (a guest\'s email in <code>SessionGuests.tsx</code>): typing stays free, suggestions filter under the field, and nothing is highlighted until ↑/↓, so Enter still submits the form. A known list with a search box is a Combobox.'],
  impl: { web: '<code>Select</code>, <code>MultiSelect</code>, <code>Combobox</code>, <code>Autocomplete</code> (exist; Select gains <code>large</code>)', apple: '<code>OrbitSelect</code>: Mac a pop-up field; iOS a <code>Menu</code> row or a pushed list', android: '<code>OrbitSelect</code>: a row with <code>OrbitDropdownMenu</code>, or a pushed list', replaces: 'Apple <code>Picker</code> (91, non-segmented) · Android dropdowns used as pickers · web raw <code>&lt;select&gt;</code> (5)', native: 'iOS/Android menu chrome, Mac pop-up behaviour' },
});

S.push({
  slug: '09-switch', num: '09', group: 'Wave 2 · inputs', title: 'Switch',
  sub: 'Turns a setting on or off, effective at once. On every client, "on" is the ink fill (iOS default green becomes ink).',
  desk: () => `<table class="mx"><tr><th></th><th>Default</th><th>Hover</th><th>Focus</th><th>Disabled</th><th>Saving</th><th>Small</th></tr>
${['', 'on'].map((on) => `<tr><td class="rl">${on ? 'On' : 'Off'}</td>${['', 'is-hover', 'is-focus', 'is-disabled'].map((st) => `<td><span class="o-switch ${on} ${st}"></span></td>`).join('')}<td><span class="row" style="gap:8px;flex-wrap:nowrap"><span class="o-switch ${on} is-disabled"></span>${spin('s14 ink')}</span></td><td><span class="o-switch sm ${on}"></span></td></tr>`).join('')}</table>
<p class="cap gap">With label and description</p><div class="row" style="gap:14px;max-width:520px;align-items:flex-start"><div style="flex:1"><div style="font:500 14px Inter">Run tasks when ready</div><div class="note" style="margin-top:4px">Tasks start on their own when a slot is free.</div></div><span class="o-switch on"></span></div>`,
  touch: () => `<div class="phone grouped"><div class="o-ghead">Notifications</div><div class="o-group"><div class="o-grow"><span class="grow">Task finished</span><span class="o-switch on"></span></div><div class="o-grow"><span class="grow">Needs you<span class="sub">Questions and approvals</span></span><span class="o-switch on"></span></div><div class="o-grow"><span class="grow">Weekly digest<span class="sub">Saving…</span></span>${spin('s14 ink')}<span class="o-switch on"></span></div><div class="o-grow" style="color:var(--dis-text)"><span class="grow">Push on this device<span class="sub">Turn on in iOS Settings</span></span><span class="o-switch is-disabled"></span></div></div></div>`,
  measure: [['Size', '44 × 22 (small 28 × 16)', 'iOS 51 × 31 · Android 52 × 32'], ['On', 'ink fill', 'ink fill'], ['Thumb', 'white, 18', 'white, system'], ['Off track', 'control border (≥ 3:1)', 'system off colour'], ['Saving', '14 spinner, 8 before the switch', 'same'], ['Placement', 'after the label, right edge', 'row trailing edge'], ['Motion', 'thumb slides 200 ms; at once with reduced motion', 'system']],
  rules: ['<b>Applies at once.</b> If the change needs a Save button, use a Checkbox instead.', '<b>The label names the setting</b> in its on state ("Run tasks when ready"), not the action ("Enable…").', '<b>Saving</b>: the switch moves at once and holds still while a small spinner shows beside it (native switches on iOS and Android can\'t draw inside their thumb, so no client does). If it fails, the switch flips back and a toast says why.', '<b>Disabled says why</b> in the row\'s second line.'],
  impl: { web: '<code>Switch</code> (exists)', apple: '<code>Toggle</code> + <code>.orbitSwitch()</code> style (tint ink)', android: '<code>OrbitSwitch</code> over Material <code>Switch</code> with Orbit colours', replaces: 'stock <code>Toggle</code> (85) and <code>Switch</code> (36) with ad hoc tints', native: 'thumb drawing and drag physics' },
});

S.push({
  slug: '10-checkbox', num: '10', group: 'Wave 2 · inputs', title: 'Checkbox',
  sub: 'Choose any number of independent items, or agree to one thing, applied when a form is submitted. On touch, row selection uses a check in a circle instead (see List row, sheet 15).',
  desk: () => `<table class="mx"><tr><th></th><th>Default</th><th>Hover</th><th>Focus</th><th>Invalid</th><th>Disabled</th></tr>
${[['Unchecked', ''], ['Checked', 'on'], ['Mixed', 'mixed']].map(([n, c]) => `<tr><td class="rl">${n}</td>${['', 'is-hover', 'is-focus', 'is-invalid', 'is-disabled'].map((st) => `<td><span class="o-box ${c} ${st}">${c === 'on' ? I('check') : ''}</span></td>`).join('')}</tr>`).join('')}</table>
<p class="cap gap">With label · with description · disabled</p><div class="col" style="gap:12px"><span class="o-check"><span class="o-box on">${I('check')}</span>Include tasks</span><span class="o-check"><span class="o-box">${''}</span><span>Also delete the branch<span class="desc">The branch orbit/fix-login is removed from the remote.</span></span></span><span class="o-check dis"><span class="o-box is-disabled"></span>Archive sessions</span></div>`,
  touch: () => `<div class="phone"><p class="cap">Form checkboxes</p><div class="col" style="gap:16px"><span class="o-check"><span class="o-box on">${I('check')}</span>Include tasks</span><span class="o-check"><span class="o-box"></span><span>Also delete the branch<span class="desc">The branch orbit/fix-login is removed from the remote.</span></span></span><span class="o-check"><span class="o-box mixed"></span>Select all (2 of 5)</span></div>
<p class="note" style="margin-top:16px">iOS has no native checkbox; this drawn box is used on iOS and Android alike, so both match.</p></div>`,
  measure: [['Box', '16, radius 4', '22, radius 5'], ['Hit target', 'box + label', 'whole row, ≥ 44'], ['Label gap', '8', '8'], ['Check', 'page colour on ink fill', 'same'], ['Description', '12 · text-3', '13']],
  rules: ['<b>The label is clickable.</b> Clicking anywhere on the row toggles it.', '<b>Mixed</b> only for a parent that controls children.', '<b>Use a Switch</b> when the change applies immediately.', '<b>A required agreement</b> shows its error under the label when submitting.'],
  impl: { web: '<code>Checkbox</code> (exists)', apple: '<code>OrbitCheckbox</code> (Mac: native checkbox look via tokens; iOS: drawn)', android: '<code>OrbitCheckbox</code>', replaces: 'Apple <code>.toggleStyle(.checkbox)</code> (6) and drawn checkmarks · Android <code>Checkbox</code> (9)', native: 'Mac keyboard focus ring' },
});

S.push({
  slug: '11-radio', num: '11', group: 'Wave 2 · inputs', title: 'Radio group',
  sub: 'Choose exactly one from 2–5 options when each needs a sentence of explanation. For short labels, use Segmented. For long lists, use Select.',
  desk: () => `<table class="mx"><tr><th></th><th>Default</th><th>Hover</th><th>Focus</th><th>Disabled</th></tr>
${[['Off', ''], ['On', 'on']].map(([n, c]) => `<tr><td class="rl">${n}</td>${['', 'is-hover', 'is-focus', 'is-disabled'].map((st) => `<td><span class="o-box radio ${c} ${st}"></span></td>`).join('')}</tr>`).join('')}</table>
<p class="cap gap">Group with descriptions</p><div class="col" style="gap:12px;max-width:480px">${[['Ask me first', 'A card waits for your OK before each landing.', true], ['Land automatically', 'Lands when its checks pass.', false], ['Never land', 'Keeps the work on its branch.', false]].map(([t, d, on]) => `<span class="o-check"><span class="o-box radio ${on ? 'on' : ''}"></span><span>${t}<span class="desc">${d}</span></span></span>`).join('')}</div>
<p class="cap gap">Button form · outline and solid</p><div class="row"><span class="o-rbtn"><span>15 min</span><span class="on">1 hour</span><span>1 day</span></span><span class="o-rbtn solid"><span>15 min</span><span class="on">1 hour</span><span>1 day</span></span></div>`,
  touch: () => `<div class="row" style="align-items:flex-start;gap:20px"><div class="phone grouped"><p class="cap">iOS · checked row</p><div class="o-ghead">Landing</div><div class="o-group">${[['Ask me first', 'A card waits for your OK before each landing.', true], ['Land automatically', 'Lands when its checks pass.', false], ['Never land', 'Keeps the work on its branch.', false]].map(([t, d, on]) => `<div class="o-grow" style="padding:10px 16px"><span class="grow">${t}<span class="sub">${d}</span></span>${on ? `<span style="color:var(--brand)">${I('check')}</span>` : ''}</div>`).join('')}</div><div class="o-gfoot">The iOS pattern for picking one.</div></div>
<div class="phone grouped"><p class="cap">Android · Material radio, Orbit colours</p><div class="o-ghead">Landing</div><div class="o-group">${[['Ask me first', 'A card waits for your OK before each landing.', true], ['Land automatically', 'Lands when its checks pass.', false], ['Never land', 'Keeps the work on its branch.', false]].map(([t, d, on]) => `<div class="o-grow" style="padding:10px 16px"><span class="o-box radio ${on ? 'on' : ''}" style="width:20px;height:20px"></span><span class="grow">${t}<span class="sub">${d}</span></span></div>`).join('')}</div><div class="o-gfoot">Android users expect the circle. Same words, order and default as iOS.</div></div></div>`,
  measure: [['Circle', '16; on = 5-px ink ring', 'iOS: check on the row · Android: Material radio 20 dp'], ['Row gap', '12', 'row 44 pt / 48 dp+ high'], ['Semantics', 'radio group: arrow keys move, one tab stop', 'radio group (selected / not selected), whole row is the target'], ['Button form', 'Button medium metrics', 'use Segmented']],
  rules: ['<b>One option is always chosen.</b> Pre-select the safest one.', '<b>Each option is a phrase</b>, with an optional one-sentence description.', '<b>Touch follows the platform</b>: iOS shows a check on the chosen row; Android keeps Material radio circles. Both are announced as a radio group, so screen readers say "1 of 3, selected".'],
  impl: { web: '<code>RadioGroup</code> (exists; <code>button</code> variant kept)', apple: '<code>OrbitRadioGroup</code>: Mac radio circles; iOS checked rows', android: '<code>OrbitRadioGroup</code>: rows with Material <code>RadioButton</code> in Orbit colours, <code>selectableGroup</code>', replaces: 'Apple <code>Picker(.radioGroup/.inline)</code> · Android bare <code>RadioButton</code> (11)', native: 'Android radio circle' },
});

S.push({
  slug: '12-segmented', num: '12', group: 'Wave 2 · inputs', title: 'Segmented control',
  sub: 'Switch between 2–5 views or filters of the same thing, with short labels. The chosen segment is a raised block that slides.',
  desk: () => `<div class="col" style="gap:16px"><div class="row"><span class="o-seg"><span class="on">All</span><span>Running</span><span>Waiting</span><span>Done</span></span><span class="note">medium · 28 inner</span></div>
<div class="row"><span class="o-seg"><span class="on">Open <span class="o-count muted">12</span></span><span>Waiting <span class="o-count">3</span></span><span class="is-hover">Done</span><span class="dis">Archived</span></span><span class="note">counts · hover · disabled</span></div>
<div class="row"><span class="o-seg sm"><span>Day</span><span class="on">Week</span><span>Month</span></span><span class="note">small · 20 inner, in dense panels</span></div>
<div style="width:420px"><span class="o-seg full"><span class="on">Projects</span><span>Archived</span></span></div><span class="note">equal widths</span></div>`,
  touch: () => `<div class="phone"><p class="cap">Full width under the nav bar</p><span class="o-seg full"><span class="on">Open</span><span>Waiting</span><span>Done</span></span><p class="cap gap">With counts</p><span class="o-seg full"><span class="on">Open <span class="o-count muted">12</span></span><span>Waiting <span class="o-count">3</span></span></span><p class="note" style="margin-top:14px">Android draws this Orbit control too, not Material\'s outlined SegmentedButton, so both phones match.</p></div>`,
  measure: [['Track', 'muted, radius 10, padding 2', 'radius 10, padding 2'], ['Segment', '28 high, 11 side, radius 8', '30 high, 14 side'], ['Small', '20 high, 7 side, radius 4', '—'], ['Selected', 'raised surface, text-1, soft shadow', 'same'], ['Motion', 'slides 200 ms; changes at once with reduced motion', 'same']],
  rules: ['<b>2–5 segments</b> with one or two words each. More than that: Select or tabs.', '<b>Changes the view, not data.</b> It never saves anything.', '<b>Counts</b> use Count (sheet 03); muted except for needs-you.'],
  impl: { web: '<code>Segmented</code> (exists)', apple: '<code>OrbitSegmented</code> grows from <code>MacSegmented</code>, used on iOS too', android: '<code>OrbitSegmented</code>', replaces: 'Apple <code>.pickerStyle(.segmented)</code> (22), <code>MacSegmented</code> (13) · Android <code>SegmentedButton</code> (35)', native: '—' },
});

S.push({
  slug: '13-field', num: '13', group: 'Wave 2 · inputs', title: 'Field and form layout',
  sub: 'The frame around any input: label, control, help, message. Desktop forms stack the label above the control. Touch forms use grouped rows.',
  desk: () => `<div class="row" style="align-items:flex-start;gap:36px"><div style="width:300px"><label class="o-flabel">Workspace name<span class="req">*</span></label>${field('', '<span class="val">orbit-web</span>')}<div class="o-msg">Shown in the sidebar and in task links.</div>
<div style="height:20px"></div><label class="o-flabel">Branch prefix<span class="opt">Optional</span></label>${field('is-invalid', '<span class="val">orbit /</span>')}<div class="o-msg err">No spaces in a branch prefix</div>
<div style="height:20px"></div><label class="o-flabel">Model</label>${field('o-select', '<span class="val">Claude Sonnet 5.5</span><span class="arrow">' + I('down') + '</span>')}
<div class="row" style="margin-top:24px;justify-content:flex-end">${btn('Cancel', 'secondary')}${btn('Create workspace', 'primary')}</div></div>
<div class="col" style="gap:0;width:360px"><p class="cap">Settings page · label left, control right</p>${[['Language', field('o-select sm', '<span class="val">English</span><span class="arrow">' + I('down') + '</span>').replace('o-field', 'o-field" style="width:150px')], ['Run tasks when ready', '<span class="o-switch on"></span>'], ['Theme', '<span class="o-seg sm"><span>Light</span><span class="on">Auto</span><span>Dark</span></span>']].map(([l, c]) => `<div class="row" style="justify-content:space-between;min-height:48px;border-bottom:1px solid var(--border-subtle)"><span style="font:400 14px Inter">${l}</span>${c}</div>`).join('')}</div></div>`,
  touch: () => `<div class="phone grouped"><div class="o-ghead">New workspace</div><div class="o-group"><div class="o-grow"><span style="width:110px">Name</span><span class="grow">orbit-web</span></div><div class="o-grow"><span style="width:110px">Branch prefix</span><span class="grow" style="color:var(--error)">orbit /</span>${I('warn', 'style="color:var(--error)"')}</div><div class="o-grow"><span class="grow">Model</span><span class="val">Sonnet 5.5</span>${I('down')}</div><div class="o-grow"><span class="grow">Run when ready</span><span class="o-switch on"></span></div></div><div class="o-gfoot" style="color:var(--error)">No spaces in a branch prefix</div><div style="margin-top:20px">${btn('Create workspace', 'primary lg block')}</div></div>`,
  measure: [['Label', '14 · 500, 8 above control', 'row leading text, 17'], ['Required / optional', '* in text-2 / "Optional" text-3', 'mark only optional'], ['Help & message', '12, 6 below; message replaces help', 'group footer, 13'], ['Field gap', '20', 'row 44+ / group gap 32'], ['Actions', 'right-aligned under the form', 'full-width primary at bottom']],
  rules: ['<b>Mark the rarer case</b>: if most fields are required, mark only the optional ones.', '<b>One error message per field</b>; it replaces the help text while it shows.', '<b>Submitting with errors</b> scrolls to and focuses the first invalid field.', '<b>Agent-first</b>: prefer a conversation over a form. A form is for secrets and for confirming what an agent proposed.'],
  impl: { web: '<code>Field</code> + <code>useFormFields</code> (exist)', apple: '<code>OrbitField</code> (Mac stacked) · iOS <code>Form</code> grouped rows with <code>OrbitFieldMessage</code>', android: '<code>OrbitField</code>, <code>OrbitFormGroup</code>', replaces: 'ad hoc label/error stacks on every client', native: 'iOS grouped Form style' },
});

// ======================= WAVE 3 =======================
S.push({
  slug: '14-card', num: '14', group: 'Wave 3 · containers and feedback', title: 'Card',
  sub: 'A raised surface that groups one object or one decision. The card frame is shared; what goes inside belongs to each feature.',
  desk: () => `<div class="row" style="align-items:flex-start;gap:16px"><div class="o-card" style="width:300px"><div class="o-card-h"><span class="t">Landing</span>${btn('Edit', 'text sm')}</div><div class="o-card-b">Work lands on <b style="color:var(--t1);font-weight:500">main</b> when its checks pass and you approve.</div></div>
<div class="o-card" style="width:300px"><div class="o-card-b" style="color:var(--t1)"><div style="font:600 16px Inter;margin-bottom:6px">Delete 3 sessions?</div><span style="color:var(--t2)">Their transcripts move to Trash for 30 days.</span></div><div class="o-card-f">${btn('Cancel', 'secondary sm')}${btn('Delete', 'primary destructive sm')}</div></div>
<div class="col" style="gap:12px;width:300px"><div class="o-card is-hover"><div class="o-card-b">Hover (clickable card)</div></div><div class="o-card sel"><div class="o-card-b">Selected</div></div><div class="o-card tint-warning"><div class="o-card-b">${I('warn', 'style="color:var(--warning-solid);vertical-align:-2px"')} Status card · warning tint</div></div></div></div>`,
  touch: () => `<div class="phone grouped"><div class="o-card"><div class="o-card-h"><span class="t">Landing</span>${btn('Edit', 'text sm')}</div><div class="o-card-b">Work lands on <b style="color:var(--t1);font-weight:500">main</b> when its checks pass and you approve.</div></div><div style="height:12px"></div><div class="o-card"><div class="o-card-b" style="color:var(--t1)"><div style="font:600 17px Inter;margin-bottom:6px">Delete 3 sessions?</div><span style="color:var(--t2);font-size:15px">Their transcripts move to Trash for 30 days.</span></div><div class="o-card-f">${btn('Cancel', 'secondary sm')}${btn('Delete', 'primary destructive sm')}</div></div></div>`,
  measure: [['Radius', '10', '14'], ['Border', 'border-subtle 1 px', 'none on grouped bg; subtle on plain'], ['Shadow', 'level 1 (light only)', 'none'], ['Header', '14 × 16 padding, title 16 · 600', '17 · 600'], ['Body padding', '16', '16'], ['Gap between cards', '12', '12']],
  rules: ['<b>A card is one thing.</b> Never nest a card in a card; use a divider or a quiet panel.', '<b>A whole-card click</b> has a hover state and opens the object; buttons inside it keep their own action.', '<b>Status cards</b> get a quiet tint and an icon, only for states that need action.', '<span class="dont">Don\'t</span> use a card just to add a border around a page section.'],
  impl: { web: '<code>Card</code> (exists; radius 8 → 10)', apple: '<code>OrbitCard { header: footer: }</code>', android: '<code>OrbitCard</code> over <code>Surface</code>', replaces: 'Apple 46 private <code>*Card</code> frames (content stays) · Android <code>Card</code>, ad hoc <code>Surface</code> frames · web per-feature card CSS', native: '—' },
});

const row = (cls, lead, ti, su, meta, trail = '') => `<div class="o-row ${cls}"><span class="lead">${lead}</span><div class="main"><div class="ti">${ti}</div>${su ? `<div class="su">${su}</div>` : ''}</div>${meta ? `<span class="meta">${meta}</span>` : ''}${trail}</div>`;
S.push({
  slug: '15-list-row', num: '15', group: 'Wave 3 · containers and feedback', title: 'List row',
  sub: 'One item in a list: leading icon or avatar, title, optional second line, trailing meta or action. Session, task and project rows are built from this frame.',
  desk: () => `<div class="row" style="align-items:flex-start;gap:24px"><div class="o-list" style="width:400px">
${row('', I('task'), 'Fix login redirect', 'orbit-web · Running for 4m', '14:02')}${row('is-hover', I('task'), 'Hover', 'Second line in text-3', '13:40', `<span class="o-btn icon-only text sm">${I('more')}</span>`)}${row('sel', I('task'), 'Selected', 'Neutral tint, ink title', '12:15')}${row('is-active', I('task'), 'Pressed', '', '11:02')}${row('dis', I('task'), 'Disabled', 'Not available on this runner', '')}${row('one', I('folder'), 'One line · 36 high', '', '3')}</div>
<div class="col" style="width:330px;gap:6px"><p class="cap">Anatomy</p><div class="o-list" style="background:var(--raised)">${row('', `<span class="o-av" style="width:28px;height:28px;background:var(--av-4)">J</span>`, 'Leading · title · meta', 'Second line, one line, truncated', '2d')}${row('', I('folder'), 'With status dot', `<span class="row" style="gap:6px"><i class="o-sdot" style="background:var(--success-solid)"></i>Online</span>`, '', `<span class="o-badge sm tone-warning">Waiting</span>`)}</div><p class="note">Hover shows trailing actions; at rest only the meta shows.</p></div></div>`,
  touch: () => `<div class="row" style="align-items:flex-start;gap:20px"><div class="phone grouped"><div class="o-ghead">Today</div><div class="o-list">${row('', I('task'), 'Fix login redirect', 'orbit-web · Running for 4m', '14:02')}${row('is-active', I('task'), 'Pressed', 'Second line', '13:40')}${row('', I('task'), 'Ship Drive video player', 'Waiting on you', '', `<span class="chev">${I('right')}</span>`)}${row('one', I('folder'), 'One line · 48 dp / 44 pt', '', '')}</div><p class="cap gap">Largest text size · title wraps to two lines</p><div class="o-list" style="font-size:22px">${row('wrap', I('task'), 'Move the Drive video player to the shared sheet', 'Running', '')}</div></div>
<div class="phone grouped"><div class="o-ghead">Selecting</div><div class="o-list">${['Fix login redirect', 'Drive video', 'Wiki search'].map((t, i) => `<div class="o-row ${i < 2 ? 'sel' : ''}"><span class="o-box radio ${i < 2 ? '' : ''}" style="border-radius:50%;${i < 2 ? 'background:var(--fill);border-color:var(--fill);color:#fff' : ''}">${i < 2 ? I('check') : ''}</span><div class="main"><div class="ti">${t}</div></div></div>`).join('')}</div><p class="note" style="margin-top:8px">Touch selection: a check in a circle at the leading edge.</p></div></div>`,
  measure: [['Height', '52 (one line 36)', '60 (one line 44 pt iOS / 48 dp Android)'], ['Padding', '8 × 14, radius 6, no dividers', '8 × 14, inset dividers'], ['Leading', '28 square, radius 8', '28–32'], ['Title / second', '14 · 500 / 13 · text-3', '17 · 500 / 15'], ['Meta', '12 · text-3', '15'], ['Selected', 'neutral tint, ink title', 'same']],
  rules: ['<b>Whole row is the target.</b> One tap or click opens it; secondary actions sit in ⋯ or appear on hover.', '<b>Two lines at standard text sizes</b>, each truncated. At the largest text sizes (iOS accessibility sizes, Android font scale ≥ 1.5) the title may wrap to two lines and the row grows; it never clips.', '<b>Status shows once</b>: a dot or a badge, not both.', '<b>Touch-only gestures</b> (swipe, long-press) are shortcuts: every action is also in ⋯.'],
  impl: { web: '<code>ListRow</code> new (from <code>.session-row</code> metrics)', apple: '<code>OrbitListRow</code> (grows from <code>OrbitTokens.ListRow</code>)', android: '<code>OrbitListRow</code>', replaces: 'per-feature row chrome on every client (Android <code>ListItem</code> 21 + custom rows)', native: 'List/LazyColumn scrolling, swipe actions, context menus' },
});

const alert = (k, icon, t, d, act, big) => `<div class="o-alert ${k} ${big ? 'big' : ''}">${I(icon)}<div class="body">${big ? `<div class="at">${t}</div><div class="ad">${d}</div>` : t}${big && act ? `<div style="margin-top:10px">${act}</div>` : ''}</div>${!big && act ? act : ''}${big ? `<span class="x">${I('close')}</span>` : ''}</div>`;
S.push({
  slug: '16-alert', num: '16', group: 'Wave 3 · containers and feedback', title: 'Alert banner',
  sub: 'A message that stays on the page until its cause is gone: a state to know about, with at most one action. It is not for anything that just happened; that is a Toast (sheet 18).',
  desk: () => `<div class="col" style="gap:12px;max-width:720px">${alert('info', 'info', 'This workspace runs on Orbit Cloud.', '', btn('Learn more', 'link sm'))}${alert('success', 'ok', 'All checks passed on main.', '', '')}${alert('warning', 'warn', 'The runner on ws01 is updating; new tasks wait until it is back.', '', btn('Run elsewhere', 'secondary sm'))}${alert('error', 'error', 'Couldn\'t reach the server.', '', btn('Retry', 'secondary sm'))}
${alert('warning', 'warn', 'Claude usage is at 92% of this week\'s limit', 'Tasks keep running until the limit; after that they wait for the reset on Monday 09:00.', btn('Switch account', 'secondary sm'), true)}</div>`,
  touch: () => `<div class="phone"><div class="col" style="gap:10px">${alert('warning', 'warn', 'Runner ws01 is updating.', '', '')}${alert('error', 'error', 'Couldn\'t reach the server.', '', btn('Retry', 'text sm'))}${alert('warning', 'warn', 'Claude usage at 92%', 'Tasks wait for the reset on Monday 09:00.', btn('Switch account', 'secondary sm'), true)}</div></div>`,
  measure: [['Compact', '9 × 12 padding, icon 16, radius 10', 'same, 15 text'], ['With title', '14 × 16, icon 20, title 600', 'same'], ['Colours', 'quiet tint + border; the icon names the state', 'same'], ['Action', 'one, secondary small or link', 'one'], ['Close', 'only when dismissing is safe', 'same']],
  rules: ['<b>It stays until the cause is gone</b>; closable only if ignoring it is safe.', '<b>One sentence, then one action.</b> Title + description only when the consequence needs saying.', '<b>Place it where the problem is</b>: page top for page-wide, inside the card for one object.', '<span class="dont">Don\'t</span> use it for success after an action; that is a Toast.'],
  impl: { web: '<code>Alert</code> (exists; adds success)', apple: '<code>OrbitAlertBanner(kind:)</code>', android: '<code>OrbitAlertBanner</code>', replaces: 'Apple 3 <code>*Banner</code> views + ad hoc HStacks · Android ad hoc rows', native: '—' },
});

S.push({
  slug: '17-empty-state', num: '17', group: 'Wave 3 · containers and feedback', title: 'Empty state',
  sub: 'What a list or page shows when it has nothing in it: what would be here, and the one thing to do about it.',
  desk: () => `<div class="row" style="align-items:flex-start;gap:20px"><div class="o-card" style="width:330px"><div class="o-empty"><span class="art">${I('inbox')}</span><div class="et">No projects yet</div><div class="ed">A project groups tasks toward one goal. Ask an agent to start one, or create it here.</div>${btn('New project', 'primary', 'plus')}</div></div>
<div class="o-card" style="width:330px"><div class="o-empty"><span class="art">${I('search')}</span><div class="et">No results for "deploi"</div><div class="ed">Check the spelling or search all workspaces.</div>${btn('Search everywhere', 'secondary')}</div></div>
<div class="col" style="gap:12px;width:330px"><div class="o-card"><div class="o-empty"><span class="art" style="color:var(--error);background:var(--error-bg)">${I('error')}</span><div class="et">Couldn't load tasks</div><div class="ed">The server didn't answer.</div>${btn('Retry', 'secondary', 'refresh')}</div></div><div class="o-card"><div class="o-empty small"><span class="art">${I('task')}</span><span class="note" style="font-size:13px">No tasks in this project</span></div></div></div></div>`,
  touch: () => `<div class="phone" style="min-height:360px;display:grid;place-items:center"><div class="o-empty"><span class="art">${I('inbox')}</span><div class="et">No projects yet</div><div class="ed">A project groups tasks toward one goal.</div>${btn('New project', 'primary')}</div></div>`,
  measure: [['Art', '64 tile, radius 18, icon 28', 'same'], ['Title', '16 · 600', '17 · 600'], ['Line', '13 · text-3, max 300 wide', '15'], ['Action', 'one Button, 16 below', 'same'], ['Small (inline)', '32 tile + one line', 'same']],
  rules: ['<b>Say what would be here</b>, then the one way to fill it. No jokes, no "Oops".', '<b>Three kinds</b>: nothing yet (primary action), nothing found (widen the search), couldn\'t load (Retry, error icon).', '<b>Glyphs, not illustrations.</b> The web\'s antd illustrations go.', 'Inside a section, use the small form.'],
  impl: { web: '<code>Empty</code> + <code>Result</code> merge into <code>EmptyState</code>', apple: '<code>OrbitEmptyState</code> (drawn the same on Mac and iOS)', android: '<code>OrbitEmptyState</code>', replaces: 'Apple <code>ContentUnavailableView</code> (82) · Android ad hoc · web antd illustrations', native: '—' },
});

S.push({
  slug: '18-toast', num: '18', group: 'Wave 3 · containers and feedback', title: 'Toast',
  sub: 'Confirms something that just happened, or reports a failure of something done in the background. It goes away by itself and never blocks.',
  desk: () => `<div class="col" style="gap:12px;align-items:flex-start"><span class="o-toast">Link copied</span><span class="o-toast"><span class="ok">${I('ok')}</span>Task created<span class="act">Open</span></span><span class="o-toast"><span class="grow">3 sessions moved to Trash</span><span class="act">Undo</span></span><span class="o-toast"><span class="bad">${I('error')}</span><span class="grow">Couldn't save the label</span><span class="act">Retry</span></span><span class="o-toast">${spin('s14 mono')}Uploading 2 files…</span></div>
<p class="note" style="margin-top:14px">Desktop: top centre, 24 below the title bar, stacks up to 3, newest on top.</p>`,
  touch: () => `<div class="phone" style="min-height:300px;display:flex;flex-direction:column;justify-content:flex-end;gap:8px"><span class="o-toast"><span class="ok">${I('ok')}</span><span class="grow">Task created</span><span class="act">Open</span></span><span class="o-toast"><span class="grow">3 sessions moved to Trash</span><span class="act">Undo</span></span><p class="note" style="text-align:center">Touch: bottom, above the tab bar or composer; swipe down to dismiss.</p></div>`,
  measure: [['Surface', 'inverted (dark in light theme)', 'same'], ['Size', 'min 40 high, max 420 wide, radius 12', 'min 48, full width − 32, radius 14'], ['Duration', '4 s; 8 s with an action; errors stay until closed', 'same'], ['Action', 'one word, underlined', 'same'], ['Position', 'top centre', 'bottom'], ['Motion', 'slides in 300 ms; fades with reduced motion', 'same']],
  rules: ['<b>Only for what just happened</b> because of the person, or a background failure.', '<b>Undo beats a confirm dialog</b> for reversible deletes.', '<b>Errors stay</b> until closed or retried, and say what failed.', '<b>Never the only record</b>: anything important also shows on the page.'],
  impl: { web: '<code>Toast</code> in <code>components/ui</code> (wraps today\'s <code>feedbackPortal</code>)', apple: '<code>OrbitToast</code> via an environment <code>toaster</code>', android: '<code>OrbitToast</code> over a custom <code>SnackbarHost</code>', replaces: 'web ad hoc message calls (~105 files) · Android <code>Snackbar</code>/<code>Toast.makeText</code> (18) · Apple one-off overlays', native: 'VoiceOver/TalkBack announcement' },
});

S.push({
  slug: '19-tooltip', num: '19', group: 'Wave 3 · containers and feedback', title: 'Tooltip',
  sub: 'Names an icon button, shows its shortcut, or shows the full text of something cut off. Desktop only.',
  desk: () => `<div class="row" style="gap:36px;align-items:flex-end;padding-top:10px"><div class="col" style="align-items:center;gap:8px"><span class="o-tip">Share link</span><span class="o-btn icon-only text is-hover">${I('share')}</span></div><div class="col" style="align-items:center;gap:8px"><span class="o-tip">New session<span class="k">⌘N</span></span><span class="o-btn icon-only text is-hover">${I('plus')}</span></div><div class="col" style="align-items:center;gap:8px"><span class="o-tip">orbit/orbit-ui-button-android-ios-macos-web-a3b8ab</span><span class="o-badge tone-neutral">${I('branch')}orbit/orbit-ui-but…</span></div><div class="col" style="align-items:center;gap:8px"><span class="o-tip">Last tried 14:02\nrunner ws01 is offline</span><span class="o-badge tone-error">Failed</span></div></div>`,
  touch: () => `<div class="phone"><p class="note" style="font-size:14px;line-height:1.5;color:var(--t2)">There are no tooltips on touch.<br>• Icon buttons are named for VoiceOver/TalkBack.<br>• Text that is cut off opens in full when tapped.<br>• Explanations go in a row's second line or a footer, not in a hover.</p></div>`,
  measure: [['Surface', 'tooltip bg (85% black; #46464A dark)', '—'], ['Text', '12.5 · white, max 250 wide', '—'], ['Radius / padding', '10 / 6 × 10', '—'], ['Delay', '500 ms in, 0 out; 0 when moving between', '—'], ['Shortcut', 'key chip after the name', '—']],
  rules: ['<b>Never the only place</b> for information a person needs to act.', '<b>Nothing clickable inside</b>; that is a Popover.', '<b>Mac uses the same words</b> as the web (from <code>.help()</code>); the Mac draws it natively.'],
  impl: { web: '<code>Tooltip</code> (exists)', apple: '<code>.help()</code> on Mac (native drawing; wording spec only)', android: '—', replaces: '—', native: 'Mac tooltip drawing' },
});

const av = (s, bg, t, cls = '') => `<span class="o-av ${cls}" style="width:${s}px;height:${s}px;font-size:${Math.round(s * 0.42)}px;background:${bg}">${t}</span>`;
S.push({
  slug: '20-avatar', num: '20', group: 'Wave 3 · containers and feedback', title: 'Avatar',
  sub: 'A person, agent or account. Photo if there is one, otherwise initials on a colour picked from the stable id, otherwise an icon.',
  desk: () => `<p class="cap">Sizes 20 · 24 · 32 · 40 · 64</p><div class="row" style="gap:16px">${[20, 24, 32, 40, 64].map((s) => av(s, 'var(--av-4)', 'JH')).join('')}</div>
<p class="cap gap">Photo · initials palette · icon · with status · group</p><div class="row" style="gap:16px">${av(40, '', '', 'img')}${[0, 1, 2, 3, 4, 5, 6, 7].map((i) => av(32, `var(--av-${i})`, 'ABCDEFGH'[i])).join('')}<span class="o-av" style="width:32px;height:32px;background:var(--muted);color:var(--t3)">${I('user')}</span><span class="o-av" style="width:32px;height:32px;background:var(--av-0)">J<i class="st"></i></span><span class="o-stack">${av(28, 'var(--av-0)', 'A')}${av(28, 'var(--av-1)', 'B')}${av(28, 'var(--av-2)', 'C')}${av(28, 'var(--muted)', '+4', 'more')}</span></div>`,
  touch: () => `<div class="phone"><div class="row" style="gap:16px">${[24, 32, 40, 64].map((s) => av(s, 'var(--av-4)', 'JH')).join('')}</div><div class="row" style="gap:12px;margin-top:16px">${av(40, '', '', 'img')}<span class="o-av" style="width:40px;height:40px;background:var(--av-0)">J<i class="st"></i></span><span class="o-av" style="width:40px;height:40px;background:var(--muted);color:var(--t3)">${I('user')}</span></div></div>`,
  measure: [['Sizes', '20 / 24 / 32 / 40 / 64', '24 / 32 / 40 / 64'], ['Initials', '1–2 letters, 600, 42% of size', 'same'], ['Palette', '8 fixed colours; index = FNV-1a 32-bit of the UTF-8 id, mod 8', 'same hash, same colour'], ['Test vectors', '"agent_claude" → 1 · "Orbit" → 7 · "" → 5', 'same'], ['Status dot', '28% of size, 2-px ring', 'same'], ['Group overlap', '−8, 2-px ring', 'same']],
  rules: ['<b>The same person has the same colour on every client.</b> The colour comes from the stable id (never the display name, which can change): FNV-1a 32-bit over its UTF-8 bytes, mod 8. Each client tests the three vectors above.', '<b>Agents and engines</b> use their logo, not initials.', '<b>Group</b> shows at most three, then "+N".'],
  impl: { web: '<code>Avatar</code> (exists; adds palette hash)', apple: '<code>OrbitAvatar</code>', android: '<code>OrbitAvatar</code>', replaces: 'Apple 3 private avatar views · Android ad hoc circles', native: '—' },
});

S.push({
  slug: '21-skeleton', num: '21', group: 'Wave 3 · containers and feedback', title: 'Skeleton',
  sub: 'A grey stand-in for content whose shape is known, shown while it loads.',
  desk: () => `<div class="row" style="align-items:flex-start;gap:24px"><div style="width:360px"><p class="cap">Text block</p><div class="col" style="gap:12px"><div class="o-sk" style="width:100%"></div><div class="o-sk" style="width:100%"></div><div class="o-sk" style="width:61%"></div></div></div>
<div style="width:360px"><p class="cap">List rows</p>${[0, 1, 2].map(() => `<div class="row" style="flex-wrap:nowrap;gap:12px;height:52px"><div class="o-sk" style="width:28px;height:28px;border-radius:8px"></div><div style="flex:1" class="col"><div class="o-sk" style="width:70%;height:12px"></div><div class="o-sk" style="width:45%;height:10px;margin-top:-6px"></div></div></div>`).join('')}</div>
<div class="o-card" style="width:260px;padding:16px"><div class="o-sk" style="width:50%;height:14px"></div><div class="o-sk" style="width:100%;margin-top:14px"></div><div class="o-sk" style="width:80%;margin-top:10px"></div></div></div>`,
  touch: () => `<div class="phone grouped"><div class="o-group" style="padding:4px 16px">${[0, 1, 2].map(() => `<div class="row" style="flex-wrap:nowrap;gap:12px;height:60px"><div class="o-sk" style="width:30px;height:30px;border-radius:8px"></div><div style="flex:1" class="col"><div class="o-sk" style="width:70%;height:14px"></div><div class="o-sk" style="width:45%;height:12px;margin-top:-6px"></div></div></div>`).join('')}</div></div>`,
  measure: [['Bar', '12 high, radius 4, last line 61%', '14 high'], ['Shimmer', '1.4 s left → right', 'same'], ['Reduced motion', 'no shimmer: plain skel colour', 'same'], ['Colour', 'skel → skel-hi', 'same']],
  rules: ['<b>Same shape as the real content</b>, so nothing jumps when it arrives.', '<b>Only after 300 ms</b>, like the spinner.', '<b>Decorative</b>: hidden from screen readers. The region says "Loading".'],
  impl: { web: '<code>Skeleton</code> (exists; adds row/card shapes)', apple: '<code>OrbitSkeleton</code> (not <code>.redacted</code>, so Mac and iOS shimmer alike)', android: '<code>OrbitSkeleton</code>', replaces: 'Apple <code>.redacted</code> (5) · ad hoc grey boxes', native: '—' },
});

// ======================= WAVE 4 =======================
S.push({
  slug: '22-confirm-dialog', num: '22', group: 'Wave 4 · overlays', title: 'Confirm dialog',
  sub: 'Asks before doing something that can\'t be undone. Each platform draws it with its own system alert; the words, order and destructive role are shared.',
  desk: () => `<div class="row" style="gap:20px;align-items:flex-start"><div class="o-scrim"><div class="o-dialog"><div class="o-dh"><span class="grow">Delete project "Drive video"?</span></div><div class="o-db">Its 14 tasks and their branches are deleted. Sessions stay in your history. This can't be undone.</div><div class="o-df">${btn('Cancel', 'secondary')}${btn('Delete project', 'primary destructive')}</div></div></div>
<div class="o-scrim"><div class="o-dialog"><div class="o-dh"><span class="grow">Stop this task?</span></div><div class="o-db">The agent stops after its current step. You can start it again later.</div><div style="margin-top:14px"><span class="o-check"><span class="o-box on">${I('check')}</span>Also stop the 2 tasks after it</span></div><div class="o-df">${btn('Keep running', 'secondary')}${btn('Stop task', 'primary')}</div></div></div></div>
<p class="cap gap">Other states</p><div class="row" style="gap:20px;align-items:flex-start">
<div class="o-scrim"><div class="o-dialog" style="width:360px"><div class="o-dh"><span class="grow">Can't delete "Drive video"</span></div><div class="o-db">2 tasks are still running. Stop them first, then delete the project.</div><div class="o-df">${btn('Got it', 'primary')}</div></div><p class="note" style="margin-top:8px;color:#fff">Notice: one acknowledge button, nothing destructive</p></div>
<div class="o-scrim"><div class="o-dialog" style="width:360px"><div class="o-dh"><span class="grow">Delete project "Drive video"?</span></div><div class="o-db">Its 14 tasks and their branches are deleted. This can't be undone.</div><div class="o-df">${btn('Cancel', 'secondary is-disabled')}<span class="o-btn primary destructive is-loading">${spin('s14 mono')}<span>Deleting…</span></span></div></div><p class="note" style="margin-top:8px;color:#fff">Submitting: both buttons locked, Esc does nothing</p></div>
<div class="o-scrim"><div class="o-dialog" style="width:360px"><div class="o-dh"><span class="grow">Delete project "Drive video"?</span></div><div class="o-db">Its 14 tasks and their branches are deleted. This can't be undone.</div><div class="o-msg err" style="margin-top:12px">${I('error')} Couldn't delete: the server didn't answer.</div><div class="o-df">${btn('Cancel', 'secondary')}${btn('Try again', 'primary destructive')}</div></div><p class="note" style="margin-top:8px;color:#fff">Failed: the dialog stays, says why, offers Try again</p></div></div>
<p class="note" style="margin-top:12px">Mac: a confirm that finishes at once is a native alert with the same title, body and button roles. One that can fail or takes time is a SwiftUI modal with this content, because native alerts close when an action runs.</p>`,
  touch: () => `<div class="row" style="gap:28px;align-items:flex-start"><div><p class="cap">iOS · system alert</p><div class="o-scrim" style="padding:24px 40px"><div class="o-ialert"><div class="ib"><div class="it">Delete project "Drive video"?</div><div class="id">Its 14 tasks and their branches are deleted. This can't be undone.</div></div><div class="ia"><span>Cancel</span><span class="red strong">Delete</span></div></div></div></div>
<div><p class="cap">Android · Material dialog, same words</p><div class="o-scrim" style="padding:24px 30px"><div class="o-adialog"><div class="it">Delete project "Drive video"?</div><div class="id">Its 14 tasks and their branches are deleted. This can't be undone.</div><div class="ia"><span>Cancel</span><span class="red">Delete</span></div></div></div></div></div>`,
  measure: [['Width', '440 (wide 520)', 'system'], ['Radius / padding', '18 / 20 × 24', 'system'], ['Title', 'question, 16 · 600', 'system title'], ['Body', 'consequence, 14 · text-2', 'system'], ['Action roles', 'cancel · confirm · destructive confirm · acknowledge', 'same roles'], ['Button order', 'web and Mac: right-aligned, Cancel then confirm', 'iOS and Android: each system\'s own order from the roles'], ['Focus', 'opens on Cancel for destructive, on confirm otherwise; returns to the opener on close', 'system']],
  rules: ['<b>Title is the question</b> with the object\'s name. Body says what happens and whether it can be undone.', '<b>The confirm button repeats the verb</b> ("Delete project"), never "OK".', '<b>Reversible? Don\'t ask.</b> Do it and offer Undo in a Toast.', '<b>Escape / Cancel / tapping outside</b> never confirms. While it is submitting, nothing closes it.', '<b>Shared roles, native order.</b> Each client passes the same roles (cancel, confirm, destructive, acknowledge); the platform decides where each button goes.', '<b>Failure stays in the dialog</b> with one sentence and Try again; it never closes silently. On Apple a native alert can\'t stay open, so a confirm whose action can fail or takes time uses the Orbit modal; quick ones stay native alerts.', '<b>A notice</b> (nothing to confirm) has one acknowledge button.', 'Popconfirm (small anchored confirm) on web becomes this dialog, so every client asks the same way.'],
  impl: { web: '<code>ConfirmDialog</code> (exists); <code>Popconfirm</code> retires', apple: '<code>.orbitConfirm(_:)</code> over native <code>.alert</code> for confirms that finish at once and for notices; a SwiftUI modal with Orbit content when the dialog must stay open through submitting and a retry (native alerts close when an action runs)', android: '<code>OrbitConfirmDialog</code> over <code>AlertDialog</code>', replaces: 'web <code>Popconfirm</code> (18) · Apple direct <code>.alert</code> (56) · Android direct <code>AlertDialog</code> (91)', native: 'alert chrome, button order, keyboard (Esc/Return)' },
});

S.push({
  slug: '23-dialog-sheet', num: '23', group: 'Wave 4 · overlays', title: 'Dialog and sheet',
  sub: 'A short task done on top of the page (a form, a picker) that ends in Done or Cancel. Desktop: a centred dialog. Touch: a sheet from the bottom.',
  desk: () => `<div class="o-scrim" style="display:inline-block"><div class="o-dialog wide"><div class="o-dh"><span class="grow">New workspace</span><span class="o-btn icon-only text sm">${I('close')}</span></div><div style="margin-top:14px"><label class="o-flabel">Name</label>${field('', '<span class="val">orbit-web</span>').replace('o-field', 'o-field" style="width:100%')}<div style="height:16px"></div><label class="o-flabel">Folder</label>${field('', '<span class="val">~/code/orbit</span>' + I('folder')).replace('o-field', 'o-field" style="width:100%')}</div><div class="o-df">${btn('Cancel', 'secondary')}${btn('Create', 'primary')}</div></div></div>`,
  touch: () => `<div class="o-scrim" style="display:inline-block;padding:60px 0 0;border-radius:28px;overflow:hidden"><div class="o-sheet"><div class="grab"></div><div class="sh"><span class="l">Cancel</span><span class="c">New workspace</span><span class="r">Create</span></div><div class="sbody"><div class="o-ghead" style="padding-top:10px">Workspace</div><div class="o-group"><div class="o-grow"><span style="width:70px">Name</span><span class="grow">orbit-web</span></div><div class="o-grow"><span style="width:70px">Folder</span><span class="grow" style="color:var(--t3)">~/code/orbit</span>${I('right')}</div></div></div></div></div>`,
  measure: [['Width', '440 / 520 / 720', 'full width; medium or large detent'], ['Radius', '18', '16 top corners (system)'], ['Header', 'title 16 · 600 + ✕', 'Cancel · title · Done in the bar'], ['Footer', 'right-aligned: Cancel, primary', 'none; actions in the header'], ['Scrim', 'scrim, click outside = Cancel (unless edited)', 'system']],
  rules: ['<b>One nested level at most</b>: a confirm on top of a dialog ("Discard changes?"). A dialog never opens a second dialog; push inside it instead.', '<b>Unsaved changes</b>: closing asks "Discard changes?"', '<b>Keyboard</b>: focus moves to the first field when it opens, Tab stays inside, Esc is Cancel, and focus returns to the control that opened it.', '<b>Primary action on the right</b> on desktop; top right on touch (iOS), with the same words on Android.', 'A long or multi-step task is a page or a Drawer, not a dialog.'],
  impl: { web: '<code>Dialog</code> (exists)', apple: '<code>.orbitSheet</code>: Mac sheet with <code>OrbitDialogChrome</code>; iOS sheet with nav-bar actions', android: '<code>OrbitSheet</code> over <code>ModalBottomSheet</code> with the same header', replaces: 'Apple direct <code>.sheet</code> chrome (153) · Android <code>ModalBottomSheet</code> (29) and custom <code>Dialog</code>s', native: 'presentation, detents, swipe to dismiss' },
});

S.push({
  slug: '24-drawer', num: '24', group: 'Wave 4 · overlays', title: 'Drawer and side panel',
  sub: 'Shows one object\'s details, or a longer edit, beside the page it came from. On touch the same content is a pushed page.',
  desk: () => `<div style="display:flex;height:360px;border-radius:12px;overflow:hidden;border:1px solid var(--border-subtle)"><div style="flex:1;background:var(--scrim);opacity:.6"></div><div class="o-drawer"><div class="dh"><span class="grow">Environment variables</span><span class="o-btn icon-only text sm">${I('more')}</span><span class="o-btn icon-only text sm">${I('close')}</span></div><div class="db"><label class="o-flabel">NODE_ENV</label>${field('', '<span class="val">production</span>').replace('o-field', 'o-field" style="width:100%')}<div style="height:16px"></div><label class="o-flabel">API_URL</label>${field('', '<span class="val">https://api.orbit.local</span>').replace('o-field', 'o-field" style="width:100%')}</div><div class="df">${btn('Cancel', 'secondary')}${btn('Save', 'primary')}</div></div></div>
<p class="note" style="margin-top:10px">Side panel (no scrim) is the same frame docked in the layout, for task details beside a list.</p>`,
  touch: () => `<div class="phone grouped"><div class="o-navbar"><span class="l">${I('left')}Workspace</span>Environment<span class="r">Save</span></div><div class="o-group" style="margin-top:12px"><div class="o-grow"><span class="grow">NODE_ENV<span class="sub">production</span></span></div><div class="o-grow"><span class="grow">API_URL<span class="sub">https://api.orbit.local</span></span></div></div></div>`,
  measure: [['Width', '400 (wide 560), from the right', 'full screen, pushed'], ['Header', '56 high, title 16 · 600, ⋯ and ✕', 'nav bar'], ['Footer', 'right-aligned actions', 'Save in nav bar'], ['Shadow', 'level 2 + scrim; none when docked', 'system']],
  rules: ['<b>Keeps the page in view</b>; use it when the person will glance back at the list.', '<b>Closes with Esc, ✕, or a click on the scrim</b>; asks first if there are unsaved edits.', '<b>Opening it scrolls the source row into view</b> and keeps it selected.'],
  impl: { web: '<code>Drawer</code>, <code>SidePanel</code> (exist)', apple: 'Mac <code>OrbitDrawer</code> (overlay or inspector); iOS pushes a page', android: 'pushes a page', replaces: 'Mac sheets used as drawers', native: 'navigation push on phones' },
});

S.push({
  slug: '25-menu', num: '25', group: 'Wave 4 · overlays', title: 'Menu',
  sub: 'A list of actions on one object, opened from ⋯, a button, or right-click / long-press. The order of items is shared; the menu itself is drawn natively.',
  desk: () => `<div class="row" style="gap:28px;align-items:flex-start"><div class="col" style="gap:6px"><span class="o-btn icon-only text is-active">${I('more')}</span>${pop(`<div class="o-opt"><span class="ic">${I('edit')}</span><span class="grow">Rename</span><span class="kbd">F2</span></div><div class="o-opt is-hover"><span class="ic">${I('copy')}</span><span class="grow">Copy link</span><span class="kbd">⌘⇧C</span></div><div class="o-opt"><span class="ic">${I('folder')}</span><span class="grow">Move to project</span>${I('right')}</div><div class="o-opt"><span class="ic"></span><span class="grow">Pin to top</span><span style="color:var(--brand)">${I('check')}</span></div><div class="o-opt dis"><span class="ic">${I('share')}</span><span class="grow">Share</span><span class="sub">Owner only</span></div><div class="o-sep"></div><div class="o-opt danger"><span class="ic">${I('trash')}</span><span class="grow">Delete</span><span class="kbd">⌫</span></div>`, 'style="width:280px"')}</div>
<div class="sb-box" style="width:340px;border-color:var(--border-subtle);background:var(--raised);color:var(--t1)"><h3 style="color:var(--t3)">Item order</h3><ol style="margin:0;padding-left:18px;font:400 13px/1.6 Inter;color:var(--t2)"><li>Open / primary action of the object</li><li>Edit actions (rename, move, label)</li><li>Copy and share</li><li>State toggles (pin, follow) with a check</li><li>— divider —</li><li>Destructive, always last, after a divider, with its icon</li></ol></div></div>`,
  touch: () => `<div class="phone"><div class="row" style="justify-content:flex-end"><span class="o-btn icon-only tinted circle sm is-active">${I('more')}</span></div><div style="margin:8px 0 0 80px">${pop(`<div class="o-opt"><span class="grow">Rename</span><span class="ic">${I('edit')}</span></div><div class="o-opt"><span class="grow">Copy link</span><span class="ic">${I('copy')}</span></div><div class="o-opt"><span class="grow">Move to project</span><span class="ic">${I('folder')}</span></div><div class="o-sep"></div><div class="o-opt danger"><span class="grow">Delete</span><span class="ic">${I('trash')}</span></div>`, 'style="width:250px"')}</div><p class="note" style="margin-top:10px">iOS puts icons after the label; Android puts them before. Each follows its platform, with the same items in the same order.</p></div>`,
  measure: [['Surface', 'elevated, radius 18, padding 8, level 2', 'system'], ['Item', '38 high, 15, radius 10', '44 pt / 48 dp high, 17'], ['Icon', '16, text-3, leading', 'platform side'], ['Shortcut', '12 · text-3, trailing', '—'], ['Destructive', 'last, after a divider, with its icon', 'system destructive role']],
  rules: ['<b>Same items, same order, same words</b> on every client, from one shared list per object (a test compares them).', '<b>Disabled items stay and say why</b>, unless they never apply to this person.', '<b>Seven items or fewer</b> at the top level; group the rest in a submenu.', '<b>Right-click and long-press open the same menu</b> as ⋯.'],
  impl: { web: '<code>Menu</code> (exists)', apple: '<code>Menu</code> built from a shared <code>OrbitMenuSpec</code>', android: '<code>OrbitDropdownMenu</code> (exists) from the same spec', replaces: 'hand-built item lists in Apple <code>Menu</code> (205) and Android <code>DropdownMenu</code> (70)', native: 'menu chrome, context menus, keyboard navigation' },
});

S.push({
  slug: '26-popover', num: '26', group: 'Wave 4 · overlays', title: 'Popover',
  sub: 'A small anchored panel with a little content and maybe an action, for a detail that belongs to one control. Desktop only; on touch it becomes a sheet.',
  desk: () => `<div class="col" style="gap:10px;align-items:flex-start"><span class="o-badge tone-warning" style="margin-left:14px">${I('warn')}Usage 92%</span><div class="o-popover"><div class="pt">Claude · this week</div><div class="pd">92% of the weekly limit is used. Tasks keep running until it is reached, then wait for the reset on Monday 09:00.</div><div class="o-bar" style="width:100%;margin-top:12px"><i style="width:92%;background:var(--warning-solid)"></i></div><div class="pf">${btn('Switch account', 'secondary sm')}</div></div></div>`,
  touch: () => `<div class="o-scrim" style="display:inline-block;padding:120px 0 0;border-radius:28px;overflow:hidden"><div class="o-sheet"><div class="grab"></div><div class="sh"><span class="l"></span><span class="c">Claude · this week</span><span class="r">Done</span></div><div class="sbody" style="background:var(--elev);padding:4px 16px 24px"><div style="font:400 15px/1.45 Inter;color:var(--t2)">92% of the weekly limit is used. Tasks wait for the reset on Monday 09:00.</div><div class="o-bar" style="width:100%;margin:14px 0"><i style="width:92%;background:var(--warning-solid)"></i></div>${btn('Switch account', 'secondary block')}</div></div></div>`,
  measure: [['Width', '280–360', 'sheet, medium detent'], ['Radius / padding', '12 / 12 (the web today)', 'system'], ['Arrow', '11, toward the anchor', '—'], ['Opens', 'on click (not hover)', 'on tap']],
  rules: ['<b>Opens on click</b>, closes on outside click or Esc.', '<b>A few lines and at most one action.</b> Anything longer is a Drawer.', '<b>Not a tooltip</b>: it can hold controls.'],
  impl: { web: '<code>Popover</code> (exists)', apple: 'Mac <code>.popover</code>; iOS <code>.sheet(.medium)</code> via <code>.orbitPopover</code>', android: '<code>OrbitSheet</code>', replaces: 'Apple direct <code>.popover</code> (15)', native: 'Mac popover chrome' },
});

// ---------- the written spec: the same data as the sheet, as Markdown ----------
const md = (h) => h.replace(/<code>(.*?)<\/code>/g, '`$1`').replace(/<b>(.*?)<\/b>/g, '**$1**').replace(/<span class="dont">(.*?)<\/span>/g, '**$1**')
  .replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\|/g, '\\|').trim();
const mdTable = (head, rows) => `| ${head.join(' | ')} |\n|${head.map(() => '---').join('|')}|\n${rows.map((r) => `| ${r.map(md).join(' | ')} |`).join('\n')}\n`;
function specMd(s) {
  let out = `# ${s.num} · ${s.title}\n\n${md(s.sub)}\n\nGroup: ${s.group}. Mockup: \`${s.slug}.png\` (desktop = web and macOS, touch = iOS and Android; light and dark).\n\n> Draft. Decided 12-13: B, ink first, and status without hues (S2). iOS sets the touch look; one set of names, no \`dashed\`. Still open in docs/ui-spec/README.md §6: scope.\n\n`;
  if (s.slug === 'F1-colour') out += `## Roles\n\n${mdTable(['Role', 'Use', 'Light', 'Dark'], COLOURS)}\n`;
  if (s.slug === 'F2-type') out += `## Steps\n\n${mdTable(['Step', 'Use', 'Desktop (size/line · weight)', 'Touch', 'Apple · Android name'], TY.map(([k, u, d, t, n]) => [k, u, `${d[0]}/${d[1]} · ${d[2]}`, `${t[0]}/${t[1]} · ${t[2]}`, n]))}\n`;
  if (s.measure) out += `## Measurements\n\n${mdTable(['', 'Desktop', 'Touch'], s.measure)}\n`;
  if (s.rules) out += `## Rules\n\n${s.rules.map((r) => `- ${md(r)}`).join('\n')}\n\n`;
  if (s.impl) out += `## One implementation per client\n\n${mdTable(['', ''], [['Web', s.impl.web], ['macOS + iOS', s.impl.apple], ['Android', s.impl.android], ['Replaces', s.impl.replaces], ['Stays native', s.impl.native ?? '—']])}`;
  if (s.foot && !s.measure) out += `## Notes\n\n${md(s.foot.replace(/<\/(li|tr|h3)>/g, '\n').replace(/<\/td>/g, ' · '))
    .split('\n').map((l) => l.trim()).filter(Boolean).join('\n\n')}\n`;
  return out;
}

// ---------- write ----------
const names = [];
for (const s of S) {
  const file = `${s.slug}.html`;
  writeFileSync(join(here, file), sheet(s));
  writeFileSync(join(here, `${s.slug}.md`), specMd(s));
  names.push([s, file]);
}
const groups = [...new Set(S.map((s) => s.group))];
writeFileSync(join(here, 'index.html'), `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Orbit UI spec</title><link rel="stylesheet" href="spec.css"></head><body><div class="board">
<div class="sb-head"><div><div class="sb-num">Orbit UI spec</div><h1 class="sb-title">One look for web, macOS, iOS and Android</h1><p class="sb-sub">${S.length} sheets: 3 foundations and 26 components. Each component sheet shows desktop (web, Mac) and touch (iOS, Android) in light and dark, its measurements, its rules, and the one implementation each client gets. Plan: docs/ui-spec/README.md.</p></div><div class="sb-pending">${PENDING}</div></div>
${groups.map((g) => `<div class="sb-box" style="margin-top:20px"><h3>${g}</h3><div class="row" style="gap:10px">${names.filter(([s]) => s.group === g).map(([s, f]) => `<a href="${f}" style="display:block;padding:10px 14px;border:1px solid #e2e4e8;border-radius:10px;text-decoration:none;color:#1f2329;font:500 14px Inter"><span style="color:#3370ff;font-weight:600;margin-right:6px">${s.num}</span>${s.title}</a>`).join('')}</div></div>`).join('')}
</div></body></html>`);
console.log(`wrote ${names.length} sheets + index.html`);
