#!/usr/bin/env node
// Checks every foreground/background pair the spec draws, in light, desktop dark and phone black, against WCAG 2.2:
// 4.5:1 for text, 3:1 for non-text (icons, control borders, focus indicators). Translucent colours are composited
// over what they sit on. Reads the themes from spec.css, so the drawing and this check cannot disagree.
//   node docs/mocks/ui-spec/contrast.mjs          table + exit 1 on any failure
//   node docs/mocks/ui-spec/contrast.mjs --json   the same as JSON (the colour sheet reads it)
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

const parse = (v) => {
  let m = v.match(/^#([0-9a-f]{6})$/i);
  if (m) { const n = parseInt(m[1], 16); return [n >> 16, (n >> 8) & 255, n & 255, 1]; }
  m = v.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/);
  if (m) return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
  throw new Error(`cannot read colour ${v}`);
};
const over = (top, under) => { const a = top[3]; return [0, 1, 2].map((i) => top[i] * a + under[i] * (1 - a)).concat(1); };
const lum = (c) => { const [r, g, b] = c.slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

// [what, foreground, background(s), minimum]. A value is a token name or a literal colour.
const SURFACES = ['bg', 'raised', 'subtle', 'sunken', 'hover', 'elev'];
const PAIRS = [
  ['Body text (text-1)', 't1', SURFACES, 4.5], ['Secondary text (text-2)', 't2', SURFACES, 4.5],
  ['Meta, placeholders (text-3)', 't3', SURFACES, 4.5], ['Icons, chevrons (text-4)', 't4', SURFACES, 3],
  ['Brand text, links', 'brand', [...SURFACES, 'brand-tint'], 4.5], ['Pressed secondary text', 'brand-strong', ['brand-tint'], 4.5],
  ['White on primary', 'on-fill', ['fill', 'fill-hover', 'fill-active'], 4.5],
  ['White on destructive', '#ffffff', ['danger', 'danger-hover', 'danger-active'], 4.5],
  ['Destructive and error text', 'error', [...SURFACES, 'danger-bg', 'error-bg'], 4.5],
  ['Success text', 'success', ['bg', 'raised', 'elev', 'success-bg'], 4.5], ['Warning text', 'warning', ['bg', 'raised', 'elev', 'warning-bg'], 4.5],
  ['Purple text', 'purple', ['bg', 'raised', 'elev', 'purple-bg'], 4.5], ['Neutral badge text', 't2', ['muted'], 4.5],
  ['Control border (fields, boxes)', 'ctl-border', ['bg', 'raised', 'elev', 'sunken'], 3], ['Switch off track', 'switch-off', ['bg', 'raised', 'elev'], 3],
  ['Focus inner line', 'focus-inner', ['bg', 'raised', 'elev', 'sunken'], 3], ['Tooltip text', '#ffffff', ['tooltip'], 4.5],
];

const results = [];
for (const [theme, t] of Object.entries(THEMES)) {
  const page = parse(t.bg);
  const col = (k) => { const c = parse(k.startsWith('#') ? k : t[k] ?? (() => { throw new Error(`${theme}: no --${k}`); })()); return c[3] < 1 ? over(c, page) : c; };
  for (const [what, fg, bgs, min] of PAIRS) {
    let worst = null;
    for (const b of bgs) {
      const bc = col(b);
      const f = parse(fg.startsWith('#') ? fg : t[fg]);
      const r = ratio(f[3] < 1 ? over(f, bc) : f, bc);
      if (!worst || r < worst.ratio) worst = { ratio: r, on: b };
    }
    results.push({ theme, what, fg, min, worst: +worst.ratio.toFixed(2), on: worst.on, ok: worst.ratio >= min });
  }
}
if (process.argv.includes('--json')) { console.log(JSON.stringify(results)); process.exit(0); }
for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.theme.padEnd(13)} ${r.what.padEnd(32)} ${String(r.worst).padStart(5)} (min ${r.min}, worst on ${r.on})`);
const bad = results.filter((r) => !r.ok);
console.log(bad.length ? `\n${bad.length} pair(s) below WCAG` : `\nall ${results.length} pairs pass`);
process.exit(bad.length ? 1 : 0);
