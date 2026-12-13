#!/usr/bin/env node
// Checks every foreground/background pair the spec draws, in light, desktop dark and phone black, against WCAG 2.2:
// 4.5:1 for text, 3:1 for non-text (icons, control borders, focus indicators). Translucent colours are composited
// over what they sit on. Reads the themes from spec.css, so the drawing and this check cannot disagree.
//   node docs/mocks/ui-spec/contrast.mjs          table + exit 1 on any failure
//   node docs/mocks/ui-spec/contrast.mjs --json   the same as JSON (the colour sheet reads it); also exits 1 on failure
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'spec.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const block = (sel) => {
  const m = css.match(new RegExp(`\\${sel}\\s*\\{([^}]*)\\}`));
  if (!m) throw new Error(`no ${sel} block in spec.css`);
  return Object.fromEntries([...m[1].matchAll(/--([\w-]+):\s*([^;]+);/g)].map((x) => [x[1], x[2].trim()]));
};
const light = block('.t-light');
const dark = block('.t-dark');
const THEMES = { light, 'desktop dark': dark, 'phone black': { ...dark, ...block('.t-black') } };
// Option B (board F1d): the ink palette over the same themes.
if (css.includes('.t-light.ink')) Object.assign(THEMES, { 'ink light': { ...light, ...block('.t-light.ink') }, 'ink dark': { ...dark, ...block('.t-dark.ink') }, 'ink phone': { ...dark, ...block('.t-black'), ...block('.t-dark.ink') } });
// Board F1e: B's two status options, each over the ink palette.
for (const [k, sel] of [['matched', 'st-h'], ['ink status', 'st-ink']]) {
  if (!css.includes(`.t-light.ink.${sel}`)) continue;
  const l = block(`.t-light.ink.${sel}`), d = block(`.t-dark.ink.${sel}`);
  Object.assign(THEMES, { [`B ${k} light`]: { ...THEMES['ink light'], ...l }, [`B ${k} dark`]: { ...THEMES['ink dark'], ...d }, [`B ${k} phone`]: { ...THEMES['ink phone'], ...d } });
}

const parse = (v) => {
  let m = v.match(/^#([0-9a-f]{6})$/i);
  if (m) { const n = parseInt(m[1], 16); return [n >> 16, (n >> 8) & 255, n & 255, 1]; }
  m = v.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/);
  if (m) return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
  throw new Error(`cannot read colour ${v}`);
};
const over = (top, under) => { const a = top[3]; return [0, 1, 2].map((i) => top[i] * a + under[i] * (1 - a)).concat(1); };
// WCAG 2.2 relative luminance (sRGB breakpoint 0.04045).
const lum = (c) => { const [r, g, b] = c.slice(0, 3).map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

// [what, foreground, backgrounds, minimum]. A colour is a token name or a literal. A background is one surface or a
// stack written top-first, 'brand-tint/elev' = the tint drawn over a menu: it is composited layer by layer, so a
// translucent colour is measured on what it really sits on. Text needs 4.5:1; icons, borders, focus lines 3:1.
const SURFACES = ['bg', 'raised', 'subtle', 'sunken', 'hover', 'elev'];
const OPAQUE = ['bg', 'raised', 'elev'];
const on = (layer, unders = OPAQUE) => unders.map((u) => `${layer}/${u}`);
const PAIRS = [
  ['Body text (text-1)', 't1', SURFACES, 4.5], ['Secondary text (text-2)', 't2', SURFACES, 4.5],
  ['Meta, placeholders (text-3)', 't3', SURFACES, 4.5], ['Icons, chevrons (text-4)', 't4', SURFACES, 3],
  ['Brand text, links', 'brand', SURFACES, 4.5],
  ['Working now (live accent)', 'live', [...SURFACES, ...on('live-tint')], 4.5],
  ['Selected text (rows, options, chips)', 'brand-on-tint', on('brand-tint'), 4.5],
  ['Second line on a selected row', 't2', on('brand-tint'), 4.5],
  ['Link and secondary hover text', 'brand-hover', [...SURFACES, ...on('hover-bg')], 4.5],
  ['Link and secondary pressed text', 'brand-active', [...SURFACES, ...on('brand-tint')], 4.5],
  ['Words, thumb and check on primary', 'on-fill', ['fill', 'fill-hover', 'fill-active'], 4.5],
  ['White on destructive', '#ffffff', ['danger', 'danger-hover', 'danger-active'], 4.5],
  ['Destructive and error text', 'error', [...SURFACES, 'danger-bg', 'danger-bg-active', ...on('error-bg')], 4.5],
  ['Success text', 'success', [...OPAQUE, ...on('success-bg')], 4.5], ['Warning text', 'warning', [...OPAQUE, ...on('warning-bg')], 4.5],
  ['Purple text', 'purple', [...OPAQUE, ...on('purple-bg')], 4.5], ['Neutral badge text', 't2', ['muted'], 4.5],
  ['Status icons on their tints', 'warning', on('warning-bg'), 3], ['', 'success', on('success-bg'), 3], ['', 'error', on('error-bg'), 3], ['', 'brand', ['info-bg'], 3],
  ['Needs-you badge and count (page colour on amber)', 'bg', ['warning'], 4.5],
  ['Solid badge text', 'solid-fg', ['t3', 'brand', 'success', 'warning', 'error', 'purple'], 4.5],
  ['Avatar initials', '#ffffff', ['av-0', 'av-1', 'av-2', 'av-3', 'av-4', 'av-5', 'av-6', 'av-7'], 4.5],
  ['Avatar overflow count', 't2', ['muted'], 4.5],
  ['Control border (fields, boxes)', 'ctl-border', ['bg', 'raised', 'elev', 'sunken'], 3], ['Switch off track', 'switch-off', ['bg', 'raised', 'elev'], 3],
  ['Hovered field and box border', 'brand-hover', ['bg', 'raised', 'elev'], 3],
  ['Focus line (on the gap beside it)', 'focus-inner', ['bg', 'raised', 'elev', 'sunken'], 3],
  ['Invalid focus line', 'error', ['bg', 'raised', 'elev'], 3],
  ['Tooltip text', '#ffffff', ['tooltip/bg'], 4.5],
];

const results = [];
for (const [theme, t] of Object.entries(THEMES)) {
  const raw = (k) => parse(k.startsWith('#') ? k : t[k] ?? (() => { throw new Error(`${theme}: no --${k}`); })());
  // Composite a stack top-first onto the page, bottom layer first.
  const stack = (spec) => spec.split('/').reverse().reduce((under, k) => over(raw(k), under), parse(t.bg));
  let group = '';
  for (const [what, fg, bgs, min] of PAIRS) {
    if (what) group = what;
    let worst = null;
    for (const b of bgs) {
      const bc = stack(b);
      const r = ratio(over(raw(fg), bc), bc);
      if (!worst || r < worst.ratio) worst = { ratio: r, on: b };
    }
    results.push({ theme, what: what || `${group} · ${fg}`, fg, min, worst: +worst.ratio.toFixed(2), on: worst.on, ok: worst.ratio >= min });
  }
}
const bad = results.filter((r) => !r.ok);
if (process.argv.includes('--json')) { console.log(JSON.stringify(results)); process.exit(bad.length ? 1 : 0); }
for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.theme.padEnd(13)} ${r.what.padEnd(32)} ${String(r.worst).padStart(5)} (min ${r.min}, worst on ${r.on})`);
console.log(bad.length ? `\n${bad.length} pair(s) below WCAG` : `\nall ${results.length} pairs pass`);
process.exit(bad.length ? 1 : 0);
