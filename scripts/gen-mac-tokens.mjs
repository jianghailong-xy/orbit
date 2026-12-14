#!/usr/bin/env node
// Writes the Mac's design tokens (src/macos/OrbitApp/Sources/OrbitApp/Views/OrbitTokens.swift) from
// src/web/src/index.css, so a web token and the Mac's never drift by hand.
//
//   node scripts/gen-mac-tokens.mjs           regenerate the Swift file
//   node scripts/gen-mac-tokens.mjs --check   exit 1 and name each token whose Swift value is out of date
//
// The file has one generated region (between the BEGIN/END GENERATED lines) and a hand-written one
// after it for Mac-only values with no CSS counterpart; --check and the generator never touch the
// hand-written part. Every generated token names its CSS source in the tables below.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const check = args.includes('--check');
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const cssPath = flag('--css') ?? join(root, 'src/web/src/index.css');
const swiftPath = flag('--swift') ?? join(root, 'src/macos/OrbitApp/Sources/OrbitApp/Views/OrbitTokens.swift');
const BEGIN = '    // BEGIN GENERATED (scripts/gen-mac-tokens.mjs from src/web/src/index.css) — do not edit by hand';
const END = '    // END GENERATED';

const css = readFileSync(cssPath, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
// Every `selectors { declarations }` with no nested braces, in source order (rules inside @media too).
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
  selectors: m[1].split(',').map((s) => s.trim().replace(/\s+/g, ' ')),
  decls: m[2],
}));
const fail = (msg) => { console.error(`gen-mac-tokens: ${msg}`); process.exit(2); };
const declIn = (decls, prop) => {
  const m = decls.match(new RegExp(`(?:^|[;\\s])${prop.replace(/[-]/g, '\\-')}\\s*:\\s*([^;]+)`));
  return m ? m[1].trim() : undefined;
};
const inSelector = (sel) => rules.filter((r) => r.selectors.includes(sel));
const customProp = (sel, prop) => {
  for (const r of inSelector(sel)) { const v = declIn(r.decls, prop); if (v !== undefined) return v; }
  fail(`${prop} not found under ${sel}`);
};

// ---- colours ----
const LIGHT = ':root';
const DARK = ":root[data-theme='dark']";
const parseColor = (v, what) => {
  let m = v.match(/^#([0-9a-f]{6})$/i);
  if (m) { const n = parseInt(m[1], 16); return { r: n >> 16, g: (n >> 8) & 255, b: n & 255, a: 1 }; }
  m = v.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/);
  if (m) return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] };
  return fail(`cannot read the colour "${v}" of ${what}`);
};
const colorOf = (theme, name) => parseColor(customProp(theme, name), `${name} in ${theme}`);
const ref = (v) => { const m = v.match(/^var\((--[\w-]+)\)$/); return m ? m[1] : null; };
// `.app-shell --canvas`: color-mix(in srgb, var(--text-1) P%, var(--bg-base)) in light, var(--bg-sunken) in dark.
const canvas = (theme) => {
  const rs = rules.filter((r) => r.selectors.includes('.app-shell') || r.selectors.some((s) => s.includes('.app-shell')));
  let raw;
  for (const r of rs) {
    const isDark = r.selectors.some((s) => s.includes("data-theme='dark'"));
    if ((theme === DARK) === isDark) { const d = declIn(r.decls, '--canvas'); if (d !== undefined) { raw = d; break; } }
  }
  if (raw === undefined) fail(`--canvas not found for ${theme}`);
  const r1 = ref(raw);
  if (r1) return colorOf(theme, r1);
  const m = raw.match(/^color-mix\(in srgb,\s*var\((--[\w-]+)\)\s*([\d.]+)%,\s*var\((--[\w-]+)\)\)$/);
  if (!m) fail(`--canvas "${raw}" is a form this script does not read`);
  const p = +m[2] / 100, a = colorOf(theme, m[1]), b = colorOf(theme, m[3]);
  const mix = (x, y) => Math.round(x * p + y * (1 - p));
  return { r: mix(a.r, b.r), g: mix(a.g, b.g), b: mix(a.b, b.b), a: 1 };
};
// `.chat-tone-exec --tone`: scoped to the card, not `:root`, so it is read from the card's own rules.
const toneExec = (theme) => parseColor(
  customProp(theme === DARK ? `${DARK} .chat-tone-exec` : '.chat-tone-exec', '--tone'), `.chat-tone-exec --tone in ${theme}`);
const COLORS = [
  ['bgBase', '--bg-base', 'what a page\'s panel is filled with'],
  ['bgRaised', '--bg-raised', 'a raised surface: a card, a popover, the wiki chat\'s panel'],
  ['bgSubtle', '--bg-subtle', 'a card standing in the composer band (web `.bg-tray`, `.wt-bar`); a table\'s day heading, a quiet tag; a pane\'s quiet head and a card that sits in it (Scheduled\'s right column)'],
  ['bgHover', '--bg-hover', 'a row under the pointer'],
  ['bgHoverStrong', '--bg-hover-strong', 'the collapsed rail\'s workspace monogram circle'],
  ['fillMuted', '--fill-muted', 'a quiet pill\'s fill'],
  ['bgSunken', '--bg-sunken', 'inline code\'s chip'],
  ['border', '--border', ''],
  ['borderSubtle', '--border-subtle', 'the panel\'s edge, the sidebar\'s dividers'],
  ['text1', '--text-1', ''], ['text2', '--text-2', ''], ['text3', '--text-3', ''], ['text4', '--text-4', ''],
  ['brand', '--brand', 'links, primary buttons, a selected row\'s text, focus'],
  ['brandStrong', '--brand-strong', ''],
  ['brandTint', '--brand-tint', 'a selected row\'s fill'],
  ['brandBorder', '--brand-border', 'the edge of a brand-tinted strip'],
  ['brandTintHover', '--brand-tint-hover', ''],
  ['warningSolid', '--warning-solid', 'the sidebar\'s waiting counts'],
  ['warningBg', '--warning-bg', 'a warning note\'s or pill\'s fill (the wiki chat\'s offline note, Drive\'s quota pill)'],
  ['warningBorder', '--warning-border', 'a warning note\'s or pill\'s edge'],
  ['errorSolid', '--error-solid', 'a failed count, a cancelled prerequisite\'s lock'],
  ['successSolid', '--success-solid', 'an online dot'],
  ['warning', '--warning', 'words that warn: the Drive near its quota'],
  ['error', '--error', 'words that refuse: the Drive full'],
  ['dotIdle', '--dot-idle', 'an idle project or status dot'],
  ['toneExec', '--tone', 'of `.chat-tone-exec`: a shell or job card\'s rail, icon and kind chip', toneExec],
  ['canvas', '--canvas', 'the window behind the panel, which the sidebar sits on', canvas],
];

// ---- scalars (px = points): [enum, swift name, css selector or '--var' owner, property, index in a shorthand, doc] ----
const SCALARS = [
  ['TypeSize', 'listTitle', '.session-title', 'font-size', 0, 'A list row\'s title (session rows).'],
  ['TypeSize', 'listSubtitle', '.session-preview', 'font-size', 0, 'A list row\'s second line, grey.'],
  ['TypeSize', 'pageTitle', '.page-title', 'font-size', 0, 'A page\'s title in its header: semibold.'],
  ['TypeSize', 'meta', '.session-time', 'font-size', 0, 'Glance metadata: a session row\'s time.'],
  ['TypeSize', 'header', '.session-col-title', 'font-size', 0, 'A column\'s or a session\'s header, semibold.'],
  ['TypeSize', 'composer', '.composer-field textarea.orbit-textarea', 'font-size', 0, 'The composer\'s field.'],
  ['TypeSize', 'shortcutHint', '.tp-nav-shortcut', 'font-size', 0, 'A sidebar row\'s shortcut hint (⌘P, ⌘1).'],
  ['TypeSize', 'sidebarLabel', '.tp-item', 'font-size', 0, '`.tp-item`: a sidebar row\'s label.'],
  ['TypeSize', 'sidebarGroup', '.tp-group-name', 'font-size', 0, '`.tp-group-name`: a sidebar group\'s head, semibold.'],
  ['TypeSize', 'brandName', '.tp-brand-name', 'font-size', 0, '`.tp-brand-name`: the brand row\'s "Orbit", semibold.'],
  ['TypeSize', 'brandLogo', '.tp-brand-logo', 'font-size', 0, '`.tp-brand-logo`.'],
  ['TypeSize', 'sidebarIcon', '.tp-ico', 'font-size', 0, '`.tp-ico`: a sidebar row\'s icon.'],
  ['Space', 'panelGap', '.app-shell', '--panel-gap', 0, '`--panel-gap`: the canvas between the window\'s edge and the panel.'],
  ['Space', 'paneGutter', '.workspace-split', '--pane-gutter', 0, null],
  ['Space', 'sessionColGutter', '.workspace-split', '--session-col-gutter', 0, 'Session column side padding.'],
  ['Space', 'listRowV', '.session-row', 'padding', 0, 'A list row\'s vertical padding.'],
  ['Space', 'listRowH', '.session-row', 'padding', 1, 'A list row\'s side padding.'],
  ['Space', 'pageSide', '.app-view--doc', 'padding', 1, 'A page\'s side padding (Projects, a project, Tasks).'],
  ['Space', 'sidebarInset', '.tp-section', 'padding', 1, '`.tp-section`: a sidebar block\'s side inset.'],
  ['Space', 'sidebarRowPadding', '.tp-item', 'padding', 1, '`.tp-item`: a sidebar row\'s inner side padding.'],
  ['Space', 'sidebarRowGap', '.tp-item', 'gap', 0, '`.tp-item`: the gap between a row\'s icon and label.'],
  ['Space', 'sidebarDividerV', '.tp-divider', 'margin', 0, '`.tp-divider`: margins of the line under the fixed rows.'],
  ['Space', 'sidebarDividerH', '.tp-divider', 'margin', 1, null],
  ['Radius', 'panel', '.app-shell', '--panel-radius', 0, '`--panel-radius`.'],
  ['Radius', 'composer', '.composer-box', 'border-radius', 0, 'The composer\'s box.'],
  ['Radius', 'inlineCode', '.md code', 'border-radius', 0, 'An inline code chip.'],
  ['Radius', 'pill', '.status-pill', 'border-radius', 0, 'A status pill: fully round.'],
  ['Radius', 'row', '.tp-item', 'border-radius', 0, '`.tp-item`: a sidebar row\'s selection.'],
  ['Radius', 'railItem', '.tp-rail-item', 'border-radius', 0, '`.tp-rail-item`: a collapsed rail icon button.'],
  ['ListRow', 'sessionHeight', '.session-row', 'min-height', 0, 'A session row: title and preview.'],
  ['ListRow', 'folderHeight', '.session-folder-row', 'height', 0, 'A session folder row.'],
  ['ListRow', 'taskHeight', '.task-row', 'height', 0, 'A task row (one line in the web\'s table).'],
  ['Sidebar', 'width', '.app-nav', 'width', 0, 'The rail\'s width.'],
  ['Sidebar', 'rowHeight', '.tp-item', 'height', 0, '`.tp-item`.'],
  ['Sidebar', 'groupHeadHeight', '.tp-group-head', 'height', 0, '`.tp-group-head`.'],
  ['Sidebar', 'brandHeight', '.tp-brand', 'height', 0, '`.tp-brand`.'],
  ['Sidebar', 'accountHeight', '.tp-user-trigger', 'height', 0, '`.tp-user-trigger`.'],
  ['Sidebar', 'collapsedWidth', '.app-nav.collapsed', 'width', 0, '`.app-nav.collapsed`: the collapsed icon rail\'s width.'],
  ['Sidebar', 'railItemSize', '.tp-rail-item', 'width', 0, '`.tp-rail-item`: a collapsed rail icon button.'],
  ['Sidebar', 'railAvatarSize', '.tp-rail-avatar', 'width', 0, '`.tp-rail-avatar`: a collapsed rail workspace monogram circle.'],
  ['Sidebar', 'railDividerWidth', '.tp-rail-divider', 'width', 0, '`.tp-rail-divider`: the line between nav icons and workspaces.'],
];
const scalar = ([, name, sel, prop, idx]) => {
  let raw;
  for (const r of inSelector(sel)) { raw = declIn(r.decls, prop); if (raw !== undefined) break; }
  if (raw === undefined) fail(`${prop} not found under ${sel} (for ${name})`);
  const part = raw.split(/\s+/)[Math.min(idx, raw.split(/\s+/).length - 1)];
  const m = part.match(/^(-?[\d.]+)(px)?$/);
  if (!m) fail(`${sel} ${prop} "${raw}" is not a px length (for ${name})`);
  return +m[1];
};

// ---- emit ----
const num = (n) => String(n);
const swiftColor = (c) => {
  if (c.a === 1) return `OrbitTokens.hex(0x${((c.r << 16) | (c.g << 8) | c.b).toString(16).toUpperCase().padStart(6, '0')})`;
  const ch = (x) => (x === 255 ? '1' : `${x} / 255`);
  return `Color(red: ${ch(c.r)}, green: ${ch(c.g)}, blue: ${ch(c.b)}, opacity: ${c.a})`;
};
const genTokens = () => {
  const out = {};
  for (const [name, v, , custom] of COLORS) {
    out[`Palette.${name}`] = `Color(light: ${swiftColor(custom ? custom(LIGHT) : colorOf(LIGHT, v))}, dark: ${swiftColor(custom ? custom(DARK) : colorOf(DARK, v))})`;
  }
  for (const s of SCALARS) out[`${s[0]}.${s[1]}`] = `CGFloat = ${num(scalar(s))}`;
  return out;
};
const ACTUAL_SIZE = new Set(['Sidebar.width', 'Radius.pill']);
const entries = []; // { key, line }: one generated token and its exact Swift line
const render = () => {
  const t = genTokens();
  entries.length = 0;
  const L = [BEGIN, '', '    // MARK: Colours — index.css `:root` (light) and `[data-theme=\'dark\']`', '', '    enum Palette {'];
  const add = (key, line) => { entries.push({ key, line }); L.push(line); };
  for (const [name, v, doc] of COLORS) {
    L.push(`        /// \`${v}\`${doc ? `: ${doc}` : ''}.`);
    add(`Palette.${name}`, `        static let ${name} = ${t[`Palette.${name}`]}`);
  }
  L.push('    }');
  for (const e of ['TypeSize', 'Space', 'Radius', 'ListRow', 'Sidebar']) {
    L.push('', `    // MARK: ${e} (points) — the web's px`, '', `    enum ${e} {`);
    for (const s of SCALARS.filter((x) => x[0] === e)) {
      const desc = (s[5] ?? '').replace(/^`[^`]*`:?\s*/, '').replace(/\.$/, '');
      const src = `\`${s[2]}\` \`${s[3]}\`${s[4] ? ` (value ${s[4] + 1} of the shorthand)` : ''}`;
      L.push(`        /// ${src}${desc ? `: ${desc}.` : '.'}`);
      // Layout follows the Mac's text size (OrbitTextScale, View ▸ Bigger/Smaller); type sizes do not here,
      // because the font tokens built on them already scale.
      // Sidebar.width is stored at actual size and scaled where MainView draws it; Radius.pill is "fully round".
      const v = t[`${e}.${s[1]}`];
      add(`${e}.${s[1]}`, e === 'TypeSize' || ACTUAL_SIZE.has(`${e}.${s[1]}`)
        ? `        static let ${s[1]}: ${v}`
        : `        static var ${s[1]}: CGFloat { OrbitTextScale.points(${v.replace(/^CGFloat = /, '')}) }`);
    }
    L.push('    }');
  }
  L.push('', END);
  return L.join('\n');
};

const swift = readFileSync(swiftPath, 'utf8');
const b = swift.indexOf(BEGIN), e = swift.indexOf(END);
if (b < 0 || e < b) fail(`${swiftPath} has no BEGIN/END GENERATED region`);
const expected = swift.slice(0, b) + render() + swift.slice(e + END.length);
if (!check) {
  if (expected !== swift) writeFileSync(swiftPath, expected);
  console.log(expected === swift ? 'OrbitTokens.swift is up to date' : 'OrbitTokens.swift regenerated');
  process.exit(0);
}
// --check: compare token by token, so the message names what is stale.
const stale = [];
const region = swift.slice(b, e);
for (const { key, line } of entries) {
  const [enumName, name] = key.split('.');
  const start = region.indexOf(`enum ${enumName} {`);
  const body = region.slice(start, region.indexOf('\n    }', start));
  const m = body.match(new RegExp(`^ +static (?:let|var) ${name}\\b.*$`, 'm'));
  if (!m) stale.push(`${key}: missing from the Swift file`);
  else if (m[0] !== line) stale.push(`${key}: Swift has \`${m[0].trim()}\`, index.css gives \`${line.trim()}\``);
}
if (stale.length === 0 && expected !== swift) stale.push('the generated region differs from the generator output (a comment or layout edit)');
if (stale.length) {
  console.error(`OrbitTokens.swift is out of date with ${cssPath}:`);
  for (const x of stale) console.error(`  - ${x}`);
  console.error('Run: node scripts/gen-mac-tokens.mjs');
  process.exit(1);
}
console.log('OrbitTokens.swift matches index.css');
