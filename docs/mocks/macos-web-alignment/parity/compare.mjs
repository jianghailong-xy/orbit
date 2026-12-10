// The web-vs-Mac parity check's comparison: every board page, at every size, on both clients, against the accepted
// baseline (the signed-off board's shots and its list of remaining differences). Only what moved since the baseline
// is reported, so the accepted differences between the two clients stay quiet and new drift stands out.
//
//   node compare.mjs --shots <dir> [--out <dir>] [--pages a,b]     # compare a harness run with the baseline
//   node compare.mjs --accept --shots <dir> [--pages a,b] [--boxes-only]
//                                                                    # take a run's shots (or only its web layout
//                                                                    # boxes) as the new baseline for those pages
//
// Per page, size and side (web, Mac) it diffs the new shot against the accepted one: a pixel counts as changed only
// if no pixel within one point of it on the other picture is close in colour, both ways, so font antialiasing and
// subpixel placement do not count; changed pixels are gathered into regions on an 8-point grid, and each region is
// named by where it sits on the page (sidebar, page head, page body). Each page's layout boxes are matched against
// the accepted ones, so a region also says which element moved, resized, recoloured, changed its words, appeared or
// went: on the web every element with its own text or a control (tag, text, box, colours, type; web-shots.mjs
// writes them), on the Mac every line of text Vision reads on the picture (ocr.swift; check.sh runs it on this
// run's and the accepted pictures). Masked: the baseline's masks (baseline.json) and every box whose words are a
// clock time or a relative time ("2m ago"), or a watch's id line, which change from run to run.
//
// A page whose web changed while its Mac did not is the drift this exists for: the Mac has to follow. A Mac that
// changed alone has moved away from the accepted state. Both changed: someone has to look and accept the new shots.
// Writes report.md, report.json, diff/<page>-<size>-<side>.png (accepted | now, changed regions outlined) and
// pairs/<page>-<size>.png (web | Mac now). Exit 0: no new difference; 1: new differences; 2: the run was incomplete.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readPng, writePng } from './png.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ACCEPTED_DIR = join(HERE, 'baseline');
const config = JSON.parse(readFileSync(join(HERE, 'baseline.json'), 'utf8'));
const SIGNED_DIR = resolve(HERE, config.shots);
const { PAGES, SETTINGS_PAGES, FOLLOWING_CARD_PAGES, FOLLOWING_STATE_PAGES, STORAGE_PAGES, SIZES, TASK_PANEL_PAGES } = await import(pathToFileURL(join(HERE, '../harness/pages.mjs')).href);
const ALL_PAGES = [...PAGES, ...SETTINGS_PAGES, ...FOLLOWING_CARD_PAGES, ...FOLLOWING_STATE_PAGES, ...STORAGE_PAGES, ...TASK_PANEL_PAGES];
const SIDES = ['web', 'mac'];
const SIDE_NAME = { web: 'web', mac: 'Mac' };

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const opt = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const SHOTS = opt('--shots');
if (!SHOTS) {
  console.error('usage: node compare.mjs --shots <dir> [--out <dir>] [--pages a,b] | --accept --shots <dir> [--pages a,b] [--boxes-only]');
  process.exit(2);
}
const only = opt('--pages')?.split(',').filter(Boolean);
const pages = ALL_PAGES.filter((p) => !only || only.includes(p.key));
const file = (page, size, side) => `${page}-${size}-${side}.png`;
const boxesFile = (page, size) => `${page}-${size}-web.boxes.json`;
const macBoxesFile = (page, size) => `${page}-${size}-mac.boxes.json`;
// Words that read differently from run to run: relative times, clock times. Loose on purpose, since OCR may read
// "1m ago" as "Im ago". On a 1x Mac picture it also misreads the word itself ("57s ado", "13m agd", "48s add",
// "sent 13m agol", "sent oos aco"), so those readings of "ago" count, and so does any short word after a number of
// s, m, h or d.
// Words that read differently from run to run: relative times, clock times. Loose on purpose, since OCR may read
// "1m ago" as "Im ago". On a 1x Mac picture it also misreads the word itself ("57s ado", "13m agd", "48s add",
// "sent 13m agol", "sent oos aco"), so those readings of "ago" count, and so does any short word after a number of
// s, m, h or d. A live run's elapsed time ("Running · 8m", "1h 12m", "<1m") is never the same twice either.
const TIME = /\bago\b|\ba(?:go|do|oo|ao|ac|ad|gd|ga|d0|qo|co)l?\b|\b\d+\s?[smhd] a\w\w\b|\bjust now\b|\b\d{1,2}:\d{2}\b|\bin \d+\s?[a-z]+\b|<1m|\b\d+\s?m\b|\b\d+\s?h\s?(\d+\s?m)?\b/i;
// A Following card's id line ("watch 357bo… · one-shot · generation 1", task 358Gy5Qk): each run's seed makes new
// watches, so their ids differ every run. Loose, since OCR may run "watch" into the id on a 1x Mac picture.
const RUN_ID = /^\s*watch\s*[0-9A-Za-z]{16,}/i;
const inPoints = (b, scale) => ({ ...b, x: Math.round(b.x / scale), y: Math.round(b.y / scale), w: Math.round(b.w / scale), h: Math.round(b.h / scale) });

if (flag('--accept')) {
  mkdirSync(ACCEPTED_DIR, { recursive: true });
  let n = 0;
  for (const p of pages) {
    for (const s of SIZES) {
      const names = [boxesFile(p.key, s.key), ...(flag('--boxes-only') ? [] : SIDES.map((side) => file(p.key, s.key, side)))];
      for (const name of names) {
        if (!existsSync(join(SHOTS, name))) continue;
        copyFileSync(join(SHOTS, name), join(ACCEPTED_DIR, name));
        n++;
      }
    }
  }
  console.log(`accepted ${n} files into ${ACCEPTED_DIR}`);
  process.exit(0);
}

// The accepted Mac pictures, for ocr.swift to read (check.sh): one path a line.
if (flag('--list-accepted')) {
  for (const p of pages) for (const s of SIZES) { const path = acceptedPath(file(p.key, s.key, 'mac')); if (path) console.log(path); }
  process.exit(0);
}
// Where ocr.swift wrote the accepted Mac pictures' text lines.
const ACCEPTED_OCR = resolve(opt('--accepted-ocr') ?? join(SHOTS, 'accepted-ocr'));
const OUT = resolve(opt('--out') ?? join(SHOTS, 'parity'));
mkdirSync(join(OUT, 'diff'), { recursive: true });
mkdirSync(join(OUT, 'pairs'), { recursive: true });
const TOL = { colour: 40, blurred: 24, cell: 8, cellPixels: 2, regionPixels: 10, ...config.tolerance };

/** The accepted picture: one taken with --accept, else the signed-off board's. */
function acceptedPath(name) {
  if (existsSync(join(ACCEPTED_DIR, name))) return join(ACCEPTED_DIR, name);
  if (existsSync(join(SIGNED_DIR, name))) return join(SIGNED_DIR, name);
  return null;
}
const readJson = (path) => (path && existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null);

// ── pixels ─────────────────────────────────────────────────────────────────────────────────────────
function maskOf(width, height, rects) {
  const mask = new Uint8Array(width * height);
  for (const [x, y, w, h] of rects) {
    for (let yy = Math.max(0, Math.floor(y)); yy < Math.min(height, Math.ceil(y + h)); yy++) {
      mask.fill(1, yy * width + Math.max(0, Math.floor(x)), yy * width + Math.min(width, Math.ceil(x + w)));
    }
  }
  return mask;
}

/** Each channel averaged over the pixel's 3×3 neighbourhood. */
function boxBlur({ width: w, height: h, data }) {
  const rows = new Float32Array(w * h * 3), out = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < 3; c++) {
        let sum = 0, n = 0;
        for (let dx = -1; dx <= 1; dx++) { const xx = x + dx; if (xx >= 0 && xx < w) { sum += data[(y * w + xx) * 4 + c]; n++; } }
        rows[(y * w + x) * 3 + c] = sum / n;
      }
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < 3; c++) {
        let sum = 0, n = 0;
        for (let dy = -1; dy <= 1; dy++) { const yy = y + dy; if (yy >= 0 && yy < h) { sum += rows[(yy * w + x) * 3 + c]; n++; } }
        out[(y * w + x) * 3 + c] = sum / n;
      }
    }
  }
  return out;
}

/**
 * The pixel test, tolerant of antialiasing: pixel (x, y) of `a` against pixel (x + dx, y + dy) of `b` differs only if
 * no pixel within one pixel of it on the other picture is close in colour (both ways), and the two pictures blurred
 * over 3×3 still differ there. The blur absorbs text drawn half a pixel off, which spreads a stroke's ink over two
 * pixels.
 */
function pixelTest(a, b) {
  const { width: w, height: h } = a;
  const A = a.data, B = b.data, T = TOL.colour;
  let blurA = null, blurB = null;
  const close = (P, i, Q, j) => Math.abs(P[i] - Q[j]) <= T && Math.abs(P[i + 1] - Q[j + 1]) <= T && Math.abs(P[i + 2] - Q[j + 2]) <= T;
  // Whether pixel (x, y) of P is close to some pixel of Q within one pixel of (qx, qy).
  const near = (P, x, y, Q, qx, qy) => {
    const i = (y * w + x) * 4;
    for (let dy = -1; dy <= 1; dy++) {
      const yy = qy + dy;
      if (yy < 0 || yy >= h) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const xx = qx + dx;
        if (xx >= 0 && xx < w && close(P, i, Q, (yy * w + xx) * 4)) return true;
      }
    }
    return false;
  };
  return (x, y, dx = 0, dy = 0) => {
    const bx = x + dx, by = y + dy;
    if (bx < 0 || by < 0 || bx >= w || by >= h) return true;
    const i = y * w + x, j = by * w + bx;
    if (close(A, i * 4, B, j * 4)) return false;
    if (near(A, x, y, B, bx, by) && near(B, bx, by, A, x, y)) return false;
    if (!blurA) { blurA = boxBlur(a); blurB = boxBlur(b); }
    return Math.max(Math.abs(blurA[i * 3] - blurB[j * 3]), Math.abs(blurA[i * 3 + 1] - blurB[j * 3 + 1]), Math.abs(blurA[i * 3 + 2] - blurB[j * 3 + 2])) > TOL.blurred;
  };
}

/** Changed pixels of `b` against `a`, outside the mask. */
function changedPixels(differs, w, h, mask) {
  const changed = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) if (!mask[y * w + x] && differs(x, y)) changed[y * w + x] = 1;
  }
  return changed;
}

/** The picture resampled half a pixel right (sx = 1), down (sy = 1) or both: each pixel the mean of its 2 or 4. */
function halfShift({ width: w, height: h, data }, sx, sy) {
  const out = new Uint8Array(data.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const x1 = Math.min(w - 1, x + sx), y1 = Math.min(h - 1, y + sy);
      for (let c = 0; c < 4; c++) {
        out[(y * w + x) * 4 + c] = (data[(y * w + x) * 4 + c] + data[(y * w + x1) * 4 + c] + data[(y1 * w + x) * 4 + c] + data[(y1 * w + x1) * 4 + c] + 2) >> 2;
      }
    }
  }
  return { width: w, height: h, data: out };
}

/**
 * Whether a region is the accepted one drawn less than a pixel or two off (centred text in a column whose width
 * rounded differently, a line that moved by a fraction of a point): the new picture as it is, or resampled half a
 * pixel across, down or both, shifted by the best offset within one pixel, leaves fewer than `regionPixels` of the
 * region's pixels differing. A recoloured, reworded or redrawn region differs at every offset.
 */
function subPixelMove(tests, r, mask, w) {
  for (const [k, differs] of tests().entries()) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!k && !dx && !dy) continue;
        let left = 0;
        for (let y = r.y; y < r.y + r.h && left < TOL.regionPixels; y++) {
          for (let x = r.x; x < r.x + r.w && left < TOL.regionPixels; x++) if (!mask[y * w + x] && differs(x, y, dx, dy)) left++;
        }
        if (left < TOL.regionPixels) return true;
      }
    }
  }
  return false;
}

/** Changed pixels gathered on a grid into regions: { x, y, w, h, pixels }, in pixels. */
function regionsOf(changed, w, h) {
  const C = TOL.cell, cw = Math.ceil(w / C), ch = Math.ceil(h / C);
  const count = new Int32Array(cw * ch);
  const minX = new Int32Array(cw * ch).fill(w), minY = new Int32Array(cw * ch).fill(h), maxX = new Int32Array(cw * ch).fill(-1), maxY = new Int32Array(cw * ch).fill(-1);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!changed[y * w + x]) continue;
      const c = Math.floor(y / C) * cw + Math.floor(x / C);
      count[c]++;
      if (x < minX[c]) minX[c] = x;
      if (y < minY[c]) minY[c] = y;
      if (x > maxX[c]) maxX[c] = x;
      if (y > maxY[c]) maxY[c] = y;
    }
  }
  const seen = new Uint8Array(cw * ch);
  const regions = [];
  for (let start = 0; start < cw * ch; start++) {
    if (seen[start] || count[start] < TOL.cellPixels) continue;
    const r = { x0: w, y0: h, x1: -1, y1: -1, pixels: 0 };
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const c = stack.pop();
      r.pixels += count[c];
      r.x0 = Math.min(r.x0, minX[c]); r.y0 = Math.min(r.y0, minY[c]);
      r.x1 = Math.max(r.x1, maxX[c]); r.y1 = Math.max(r.y1, maxY[c]);
      const cx = c % cw, cy = Math.floor(c / cw);
      // Neighbours up to two cells away, so a line of text with a gap between words stays one region.
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const nx = cx + dx, ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= cw || ny >= ch) continue;
          const n = ny * cw + nx;
          if (!seen[n] && count[n] >= TOL.cellPixels) { seen[n] = 1; stack.push(n); }
        }
      }
    }
    if (r.pixels >= TOL.regionPixels) regions.push({ x: r.x0, y: r.y0, w: r.x1 - r.x0 + 1, h: r.y1 - r.y0 + 1, pixels: r.pixels });
  }
  return regions.sort((p, q) => q.pixels - p.pixels);
}

/** Where a region sits: the sidebar (both clients draw it 264–282 pt wide), the page's head, or its body. */
function zoneOf(r, scale) {
  const cx = (r.x + r.w / 2) / scale, cy = (r.y + r.h / 2) / scale;
  if (cx < 282) return 'sidebar';
  return cy < 80 ? 'page head' : 'page body';
}

// ── web layout boxes ───────────────────────────────────────────────────────────────────────────────
const STYLE_NAMES = { color: 'text colour', background: 'background', fontSize: 'font size', fontWeight: 'font weight', borderRadius: 'corner radius', border: 'border', opacity: 'opacity' };
// Words in the report are shortened (report.json and the filed task carry these lines): an element is named by its
// first LABEL characters, and changed words are shown with CONTEXT characters either side of the change.
const LABEL = 80, CONTEXT = 30, MAX_CHANGE = 120;
const shorten = (t) => (t.length > LABEL ? `${t.slice(0, LABEL)}…` : t);
const label = (b) => `${b.tag}${b.text ? ` “${shorten(b.text)}”` : ''}`;
/** Two long texts cut down to where they differ, in whole words: [before, after], “…” marking what was left out. */
function excerpts(a, b) {
  if (a.length <= LABEL && b.length <= LABEL) return [a, b];
  let head = 0, tail = 0;
  while (head < Math.min(a.length, b.length) && a[head] === b[head]) head++;
  while (head && a[head - 1] !== ' ') head--;
  while (tail < Math.min(a.length, b.length) - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  while (tail && a[a.length - tail] !== ' ') tail--;
  return [a, b].map((t) => {
    const start = Math.max(0, head - CONTEXT), end = Math.min(t.length, t.length - tail + CONTEXT);
    let change = t.slice(head, t.length - tail);
    if (change.length > MAX_CHANGE) change = `${change.slice(0, MAX_CHANGE / 2)}…${change.slice(-MAX_CHANGE / 2)}`;
    return `${start ? '…' : ''}${t.slice(start, head)}${change}${t.slice(t.length - tail, end)}${end < t.length ? '…' : ''}`;
  });
}
const overlaps = (a, b, pad = 0) => a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;
function iou(a, b) {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const inter = ix * iy;
  return inter / (a.w * a.h + b.w * b.h - inter || 1);
}

/** What changed between the accepted page's boxes and the new one's, element by element. */
function boxChanges(before, after) {
  const changes = [];
  const pool = new Map();
  for (const b of before) {
    const k = `${b.tag}|${b.text}`;
    if (!pool.has(k)) pool.set(k, []);
    pool.get(k).push(b);
  }
  const added = [];
  for (const b of after) {
    const list = pool.get(`${b.tag}|${b.text}`);
    if (!list?.length) { added.push(b); continue; }
    // The nearest accepted box with the same tag and words.
    list.sort((p, q) => Math.hypot(p.x - b.x, p.y - b.y) - Math.hypot(q.x - b.x, q.y - b.y));
    const a = list.shift();
    const what = [];
    if (Math.abs(a.x - b.x) > 1 || Math.abs(a.y - b.y) > 1) what.push(`moved from (${a.x}, ${a.y}) to (${b.x}, ${b.y})`);
    if (Math.abs(a.w - b.w) > 1 || Math.abs(a.h - b.h) > 1) what.push(`resized from ${a.w}×${a.h} to ${b.w}×${b.h}`);
    for (const [key, name] of Object.entries(STYLE_NAMES)) {
      if ((a.style?.[key] ?? '') !== (b.style?.[key] ?? '')) what.push(`${name} ${a.style?.[key] || 'none'} → ${b.style?.[key] || 'none'}`);
    }
    if (what.length && !a.volatile && !b.volatile) changes.push({ box: b, was: a, text: `${label(b)}: ${what.join(', ')}` });
  }
  const removed = [...pool.values()].flat();
  for (const b of added) {
    // New words in an old place: one element whose text changed, not one gone and one come.
    const i = removed.findIndex((a) => a.tag === b.tag && iou(a, b) > 0.4);
    if (i >= 0) {
      const [a] = removed.splice(i, 1);
      const [was, is] = excerpts(a.text, b.text);
      if (!a.volatile && !b.volatile) changes.push({ box: b, was: a, text: `${b.tag} text “${was}” → “${is}”` });
    } else if (!b.volatile) changes.push({ box: b, text: `${label(b)} appeared at (${b.x}, ${b.y}) ${b.w}×${b.h}` });
  }
  for (const a of removed) if (!a.volatile) changes.push({ box: a, was: a, text: `${label(a)} is gone (was at (${a.x}, ${a.y}) ${a.w}×${a.h})` });
  return changes;
}

// ── drawing ────────────────────────────────────────────────────────────────────────────────────────
function blank(width, height, grey = 236) {
  const data = new Uint8Array(width * height * 4).fill(grey);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  return { width, height, data };
}
function paste(dst, src, ox, oy) {
  for (let y = 0; y < src.height && y + oy < dst.height; y++) {
    const s = y * src.width * 4;
    dst.data.set(src.data.subarray(s, s + Math.min(src.width, dst.width - ox) * 4), ((y + oy) * dst.width + ox) * 4);
  }
}
function outline(img, r, ox, [cr, cg, cb], t = 2) {
  const set = (x, y) => {
    if (x < 0 || y < 0 || x >= img.width || y >= img.height) return;
    const i = (y * img.width + x) * 4;
    img.data[i] = cr; img.data[i + 1] = cg; img.data[i + 2] = cb;
  };
  for (let k = 0; k < t; k++) {
    for (let x = r.x - 3 - k; x <= r.x + r.w + 2 + k; x++) { set(ox + x, r.y - 3 - k); set(ox + x, r.y + r.h + 2 + k); }
    for (let y = r.y - 3 - k; y <= r.y + r.h + 2 + k; y++) { set(ox + r.x - 3 - k, y); set(ox + r.x + r.w + 2 + k, y); }
  }
}
function diffImage(path, before, after, changed, regions) {
  const gap = 16;
  const img = blank(before.width * 2 + gap, before.height);
  paste(img, before, 0, 0);
  paste(img, after, before.width + gap, 0);
  for (let i = 0; i < changed.length; i++) {
    if (!changed[i]) continue;
    const y = Math.floor(i / before.width), x = i % before.width;
    const j = (y * img.width + before.width + gap + x) * 4;
    img.data[j] = 255; img.data[j + 1] = (img.data[j + 1] * 0.3) | 0; img.data[j + 2] = (img.data[j + 2] * 0.3) | 0;
  }
  for (const r of regions) { outline(img, r, 0, [230, 40, 40]); outline(img, r, before.width + gap, [230, 40, 40]); }
  writePng(path, img);
}

// ── the comparison ─────────────────────────────────────────────────────────────────────────────────
const fmt = (n) => n.toLocaleString('en-US');
const MAX_REGIONS = 12;
const results = [];
let incomplete = false;

for (const p of pages) {
  const page = { key: p.key, title: p.title, sizes: [] };
  for (const s of SIZES) {
    const entry = { size: s.key, sides: {} };
    const now = {};
    for (const side of SIDES) {
      const name = file(p.key, s.key, side);
      const acceptedFile = acceptedPath(name);
      const currentFile = existsSync(join(SHOTS, name)) ? join(SHOTS, name) : null;
      if (!acceptedFile && !currentFile) continue; // this client has no such page
      const out = { findings: [], regions: [] };
      entry.sides[side] = out;
      if (!currentFile) {
        out.findings.push(`${SIDE_NAME[side]} ${s.key}: not shot this run (the accepted baseline has it). The page may be gone, or the harness failed to open it.`);
        incomplete = true;
        continue;
      }
      now[side] = readPng(currentFile);
      if (!acceptedFile) {
        out.findings.push(`${SIDE_NAME[side]} ${s.key}: shot this run, but there is no accepted shot to compare with (a page this client did not have).`);
        continue;
      }
      const before = readPng(acceptedFile);
      const after = now[side];
      if (before.width !== after.width || before.height !== after.height) {
        out.findings.push(`${SIDE_NAME[side]} ${s.key}: the picture is ${after.width}×${after.height}; the accepted one is ${before.width}×${before.height}.`);
        continue;
      }
      const scale = after.width / s.width;
      const masks = [...(config.masks?.[`${p.key}-${s.key}-${side}`] ?? []), ...(config.masks?.[`*-${s.key}-${side}`] ?? []), ...(config.masks?.[`${p.key}-*-${side}`] ?? []), ...(config.masks?.[`*-*-${side}`] ?? [])].map((r) => r.map((v) => v * scale));
      let changes = [];
      // Layout boxes in points: the web's from its DOM (web-shots.mjs), the Mac's text lines from Vision (ocr.swift, in pixels).
      const [beforeBoxes, afterBoxes] = side === 'web'
        ? [readJson(join(ACCEPTED_DIR, boxesFile(p.key, s.key))), readJson(join(SHOTS, boxesFile(p.key, s.key)))]
        : [readJson(join(ACCEPTED_OCR, macBoxesFile(p.key, s.key))), readJson(join(SHOTS, macBoxesFile(p.key, s.key)))].map((list) => list?.map((b) => inPoints(b, scale)) ?? null);
      for (const b of [...(beforeBoxes ?? []), ...(afterBoxes ?? [])]) {
        if (b.volatile || TIME.test(b.text) || RUN_ID.test(b.text)) { b.volatile = true; masks.push([b.x * scale - 2, b.y * scale - 2, b.w * scale + 4, b.h * scale + 4]); }
      }
      if (beforeBoxes && afterBoxes) { changes = boxChanges(beforeBoxes, afterBoxes); out.boxes = true; }
      else out.findings.push(`${SIDE_NAME[side]} ${s.key}: no layout boxes to compare (${beforeBoxes ? 'this run wrote none' : 'the baseline has none'}); pixels only.`);
      const mask = maskOf(after.width, after.height, masks);
      const differs = pixelTest(before, after);
      const changed = changedPixels(differs, after.width, after.height, mask);
      const found = regionsOf(changed, after.width, after.height);
      let shifted = null;
      const tests = () => (shifted ??= [differs, ...[[1, 0], [0, 1], [1, 1]].map(([sx, sy]) => pixelTest(before, halfShift(after, sx, sy)))]);
      const regions = found.filter((r) => !subPixelMove(tests, r, mask, after.width));
      if (found.length > regions.length) out.subPixel = found.length - regions.length;
      for (const r of regions) {
        const pt = { x: Math.round(r.x / scale), y: Math.round(r.y / scale), w: Math.round(r.w / scale), h: Math.round(r.h / scale) };
        const elements = changes.filter((c) => overlaps(c.box, pt, 2) || (c.was && overlaps(c.was, pt, 2))).map((c) => c.text);
        out.regions.push({ ...pt, pixels: r.pixels, zone: zoneOf(r, scale), elements: elements.slice(0, 8), moreElements: Math.max(0, elements.length - 8) });
      }
      if (regions.length) {
        out.diff = `diff/${p.key}-${s.key}-${side}.png`;
        diffImage(join(OUT, out.diff), before, after, changed, regions);
      }
    }
    if (now.web || now.mac) {
      const w = now.web ?? now.mac, m = now.mac ?? now.web;
      const img = blank(w.width + 16 + m.width, Math.max(w.height, m.height));
      if (now.web) paste(img, now.web, 0, 0);
      if (now.mac) paste(img, now.mac, w.width + 16, 0);
      entry.pair = `pairs/${p.key}-${s.key}.png`;
      writePng(join(OUT, entry.pair), img);
    }
    const moved = (side) => !!entry.sides[side] && (entry.sides[side].regions.length > 0 || entry.sides[side].findings.some((f) => !f.includes('pixels only')));
    const web = moved('web'), mac = moved('mac');
    entry.verdict = web && mac ? 'both changed' : web ? 'web changed, Mac did not follow' : mac ? 'Mac changed, web did not' : 'no new difference';
    entry.drift = web || mac;
    page.sizes.push(entry);
  }
  page.drift = page.sizes.some((e) => e.drift);
  page.accepted = config.accepted.filter((d) => d.page === p.key);
  results.push(page);
}

// ── the report ─────────────────────────────────────────────────────────────────────────────────────
const drifted = results.filter((p) => p.drift);
const runUrl = process.env.GITHUB_RUN_URL ?? (process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}` : '');
const lines = [
  '# Web vs Mac parity report',
  '',
  `${drifted.length ? `**${drifted.length} page${drifted.length > 1 ? 's' : ''} with new differences**` : '**No new differences**'} against the accepted baseline (${config.source}).`,
  '',
  `Shots: ${SHOTS}${runUrl ? ` · run ${runUrl}` : ''}${process.env.GITHUB_SHA ? ` · commit ${process.env.GITHUB_SHA.slice(0, 10)}` : ''}. Each page is shot on the web and on the Mac at ${SIZES.map((s) => s.key).join(' and ')} with the same seeded data, and each shot is compared with its accepted one. The differences the owner accepted on the signed-off board are listed under each page and are not reported again.`,
  '',
  '| Page | ' + SIZES.map((s) => s.key).join(' | ') + ' | Accepted differences |',
  '|---|' + SIZES.map(() => '---|').join('') + '---|',
  ...results.map((p) => `| ${p.title} (\`${p.key}\`) | ${p.sizes.map((e) => (e.drift ? `**${e.verdict}**` : e.verdict)).join(' | ')} | ${p.accepted.length} |`),
  '',
];
const discounted = results.flatMap((p) => p.sizes.flatMap((e) => Object.entries(e.sides).filter(([, s]) => s.subPixel).map(([side, s]) => `${p.key} ${e.size} ${SIDE_NAME[side]} (${s.subPixel})`)));
if (discounted.length) lines.push(`Not counted, as the accepted content drawn less than a pixel off: ${discounted.join(', ')}.`, '');
for (const p of results) {
  lines.push(`## ${p.title} (\`${p.key}\`)`, '');
  if (!p.drift) lines.push('No new difference.', '');
  for (const e of p.sizes) {
    if (!e.drift) continue;
    lines.push(`### ${e.size}: ${e.verdict}`, '');
    for (const side of SIDES) {
      const s = e.sides[side];
      if (!s) continue;
      for (const f of s.findings) lines.push(`- ${f}`);
      for (const r of s.regions.slice(0, MAX_REGIONS)) {
        const why = r.elements.length ? ':' : !s.boxes ? '' : side === 'web' ? ': no element’s box, colours or words changed there (an icon, an image or a drawing); see the picture.' : ': no line of text changed there (an icon, a colour or a drawing); see the picture.';
        lines.push(`- ${SIDE_NAME[side]}, ${r.zone}, x ${r.x}–${r.x + r.w} y ${r.y}–${r.y + r.h} pt (${fmt(r.pixels)} pixels changed)${why}`);
        for (const el of r.elements) lines.push(`  - ${el}`);
        if (r.moreElements) lines.push(`  - and ${r.moreElements} more`);
      }
      if (s.regions.length > MAX_REGIONS) lines.push(`- and ${s.regions.length - MAX_REGIONS} smaller ${SIDE_NAME[side]} regions; see the picture.`);
      if (s.diff) lines.push(`- ${SIDE_NAME[side]} picture, accepted | now: \`${s.diff}\``);
    }
    if (e.pair) lines.push(`- Web | Mac now: \`${e.pair}\``);
    lines.push('');
  }
  if (p.accepted.length) {
    lines.push(`Accepted differences (${p.accepted.length}):`, '');
    for (const d of p.accepted) lines.push(`- ${d.text}${d.status && d.status !== 'accepted' ? ` (${d.status})` : ''}`);
    lines.push('');
  }
}
const across = config.accepted.filter((d) => !ALL_PAGES.some((p) => p.key === d.page));
if (across.length) {
  lines.push('## Accepted differences across pages', '');
  for (const d of across) lines.push(`- ${d.page}: ${d.text}`);
  lines.push('');
}
writeFileSync(join(OUT, 'report.md'), lines.join('\n'));
writeFileSync(join(OUT, 'report.json'), JSON.stringify({ baseline: config.source, shots: SHOTS, run: runUrl || null, sha: process.env.GITHUB_SHA ?? null, newDifferences: drifted.length, pages: results }, null, 2));
console.log(drifted.length ? `${drifted.length} page(s) with new differences: ${drifted.map((p) => p.key).join(', ')}` : 'no new differences');
console.log(`report: ${join(OUT, 'report.md')}`);
process.exit(incomplete ? 2 : drifted.length ? 1 : 0);
