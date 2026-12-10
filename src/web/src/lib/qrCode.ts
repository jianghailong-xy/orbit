/**
 * Minimal ISO/IEC 18004 QR Code encoder (Byte mode, Error Correction Level M, versions 1–10).
 * Zero runtime dependencies: encodes UTF-8 URLs up to 213 bytes into a square boolean matrix
 * and an SVG `<path>` string for crisp rendering at any DPI.
 */

interface VersionSpec {
  version: number;
  ecPerBlock: number;
  /** Groups of [blockCount, dataCodewordsPerBlock]. */
  groups: ReadonlyArray<readonly [number, number]>;
  alignments: readonly number[];
}

// ISO/IEC 18004 Table 9 (Error Correction Level M) and Annex E (alignment pattern centers).
const VERSIONS: readonly VersionSpec[] = [
  { version: 1, ecPerBlock: 10, groups: [[1, 16]], alignments: [] },
  { version: 2, ecPerBlock: 16, groups: [[1, 28]], alignments: [6, 18] },
  { version: 3, ecPerBlock: 26, groups: [[1, 44]], alignments: [6, 22] },
  { version: 4, ecPerBlock: 18, groups: [[2, 32]], alignments: [6, 26] },
  { version: 5, ecPerBlock: 24, groups: [[2, 43]], alignments: [6, 30] },
  { version: 6, ecPerBlock: 16, groups: [[4, 27]], alignments: [6, 34] },
  { version: 7, ecPerBlock: 18, groups: [[4, 31]], alignments: [6, 22, 38] },
  { version: 8, ecPerBlock: 22, groups: [[2, 38], [2, 39]], alignments: [6, 24, 42] },
  { version: 9, ecPerBlock: 22, groups: [[3, 36], [2, 37]], alignments: [6, 26, 46] },
  { version: 10, ecPerBlock: 26, groups: [[4, 43], [1, 44]], alignments: [6, 28, 50] },
];

// GF(256) with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d).
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) GF_EXP[i] = GF_EXP[i - 255];
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j += 1) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

function dataCapacity(spec: VersionSpec): number {
  return spec.groups.reduce((sum, [count, size]) => sum + count * size, 0);
}

function pickVersion(byteLength: number): VersionSpec {
  for (const spec of VERSIONS) {
    const countBits = spec.version >= 10 ? 16 : 8;
    const totalBits = 4 + countBits + byteLength * 8;
    if (Math.ceil(totalBits / 8) <= dataCapacity(spec)) return spec;
  }
  throw new Error(`QR payload too long (${byteLength} bytes)`);
}

function buildCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const capacity = dataCapacity(spec);
  const bits: number[] = [];
  const pushBits = (value: number, width: number) => {
    for (let i = width - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1);
  };

  // Byte mode indicator (0100) + character count + payload bytes.
  pushBits(0b0100, 4);
  pushBits(bytes.length, spec.version >= 10 ? 16 : 8);
  for (const b of bytes) pushBits(b, 8);

  // Terminator (up to 4 zero bits) and pad to byte boundary.
  const maxBits = capacity * 8;
  const term = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < term; i += 1) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const data = new Uint8Array(capacity);
  let idx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j += 1) v = (v << 1) | bits[i + j];
    data[idx++] = v;
  }
  const padBytes = [0xec, 0x11];
  for (let p = 0; idx < capacity; p += 1) {
    data[idx++] = padBytes[p % 2];
  }

  // Split into RS blocks, compute EC codewords, and interleave.
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (const [count, size] of spec.groups) {
    for (let i = 0; i < count; i += 1) {
      const block = data.slice(offset, offset + size);
      offset += size;
      dataBlocks.push(block);
      ecBlocks.push(rsRemainder(block, spec.ecPerBlock));
    }
  }

  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  const out: number[] = [];
  for (let i = 0; i < maxDataLen; i += 1) {
    for (const block of dataBlocks) {
      if (i < block.length) out.push(block[i]);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (const block of ecBlocks) out.push(block[i]);
  }
  return new Uint8Array(out);
}

/** Format info bits for Error Correction Level M (00) + mask (0..7), BCH(15,5) XOR 0x5412. */
export function formatInfoBits(mask: number): number {
  const data = (0b00 << 3) | (mask & 7);
  let rem = data << 10;
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

/** Version info bits for version >= 7, BCH(18,6) with generator 0x1f25. */
export function versionInfoBits(version: number): number {
  let rem = version << 12;
  for (let i = 17; i >= 12; i -= 1) {
    if ((rem >>> i) & 1) rem ^= 0x1f25 << (i - 12);
  }
  return (version << 12) | rem;
}

const MASKS: ReadonlyArray<(r: number, c: number) => boolean> = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function penalty(modules: boolean[][]): number {
  const n = modules.length;
  let score = 0;

  // Rule 1: 5+ consecutive same-colored modules in row or column.
  for (let r = 0; r < n; r += 1) {
    let runRow = 1;
    let runCol = 1;
    for (let c = 1; c < n; c += 1) {
      if (modules[r][c] === modules[r][c - 1]) runRow += 1;
      else {
        if (runRow >= 5) score += 3 + (runRow - 5);
        runRow = 1;
      }
      if (modules[c][r] === modules[c - 1][r]) runCol += 1;
      else {
        if (runCol >= 5) score += 3 + (runCol - 5);
        runCol = 1;
      }
    }
    if (runRow >= 5) score += 3 + (runRow - 5);
    if (runCol >= 5) score += 3 + (runCol - 5);
  }

  // Rule 2: 2x2 blocks of same color.
  for (let r = 0; r < n - 1; r += 1) {
    for (let c = 0; c < n - 1; c += 1) {
      const v = modules[r][c];
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
        score += 3;
      }
    }
  }

  // Rule 3: Finder-like 1:1:3:1:1 patterns with 4-module light margin.
  const patA = [true, false, true, true, true, false, true, false, false, false, false];
  const patB = [false, false, false, false, true, false, true, true, true, false, true];
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c <= n - 11; c += 1) {
      let mrA = true;
      let mrB = true;
      let mcA = true;
      let mcB = true;
      for (let k = 0; k < 11; k += 1) {
        if (modules[r][c + k] !== patA[k]) mrA = false;
        if (modules[r][c + k] !== patB[k]) mrB = false;
        if (modules[c + k][r] !== patA[k]) mcA = false;
        if (modules[c + k][r] !== patB[k]) mcB = false;
      }
      if (mrA || mrB) score += 40;
      if (mcA || mcB) score += 40;
    }
  }

  // Rule 4: Balance of dark vs light modules.
  let dark = 0;
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) if (modules[r][c]) dark += 1;
  }
  const pct = (dark * 100) / (n * n);
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return score;
}

function drawFormat(modules: boolean[][], isFunc: boolean[][], mask: number) {
  const n = modules.length;
  const bits = formatInfoBits(mask);
  const bit = (k: number) => ((bits >>> k) & 1) === 1;

  // ISO/IEC 18004 §7.9: MSB (bit 14) starts at (8, 0) / (n - 1, 8) and LSB (bit 0) ends at (0, 8) / (8, n - 1).
  const first: ReadonlyArray<readonly [number, number]> = [
    [0, 8], [1, 8], [2, 8], [3, 8], [4, 8], [5, 8], [7, 8], [8, 8],
    [8, 7], [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0],
  ];
  const second: ReadonlyArray<readonly [number, number]> = [
    [8, n - 1], [8, n - 2], [8, n - 3], [8, n - 4], [8, n - 5], [8, n - 6], [8, n - 7], [8, n - 8],
    [n - 7, 8], [n - 6, 8], [n - 5, 8], [n - 4, 8], [n - 3, 8], [n - 2, 8], [n - 1, 8],
  ];
  for (let k = 0; k < 15; k += 1) {
    const v = bit(k);
    const [r1, c1] = first[k];
    const [r2, c2] = second[k];
    modules[r1][c1] = v;
    isFunc[r1][c1] = true;
    modules[r2][c2] = v;
    isFunc[r2][c2] = true;
  }
  // Dark module always at (4 * version + 9, 8) = (n - 8, 8).
  modules[n - 8][8] = true;
  isFunc[n - 8][8] = true;
}

export interface QrMatrix {
  size: number;
  modules: boolean[][];
}

/** Encodes `text` into a QR Code boolean matrix (Level M, Byte mode). */
export function encodeQr(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  const spec = pickVersion(bytes.length);
  const n = spec.version * 4 + 17;
  const codewords = buildCodewords(bytes, spec);

  const base: boolean[][] = Array.from({ length: n }, () => Array<boolean>(n).fill(false));
  const isFunc: boolean[][] = Array.from({ length: n }, () => Array<boolean>(n).fill(false));

  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= n || c < 0 || c >= n) return;
    base[r][c] = dark;
    isFunc[r][c] = true;
  };

  // Finder patterns + 1-module white separators.
  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dark =
          inOuter &&
          (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFunc(top + dr, left + dc, dark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, n - 7);
  drawFinder(n - 7, 0);

  // Timing patterns.
  for (let i = 8; i < n - 8; i += 1) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Alignment patterns (skipping corners that overlap finder patterns).
  for (const r of spec.alignments) {
    for (const c of spec.alignments) {
      if (isFunc[r][c]) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunc(r + dr, c + dc, dist === 0 || dist === 2);
        }
      }
    }
  }

  // Reserve format info (filled per mask below) and draw version info for v >= 7.
  drawFormat(base, isFunc, 0);
  if (spec.version >= 7) {
    const vbits = versionInfoBits(spec.version);
    for (let i = 0; i < 18; i += 1) {
      const dark = ((vbits >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = n - 11 + (i % 3);
      setFunc(a, b, dark);
      setFunc(b, a, dark);
    }
  }

  // Place codeword bits in standard upward/downward 2-column zigzag.
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let step = 0; step < n; step += 1) {
      const r = upward ? n - 1 - step : step;
      for (let j = 0; j < 2; j += 1) {
        const c = right - j;
        if (isFunc[r][c]) continue;
        let dark = false;
        if (bitIdx < totalBits) {
          dark = ((codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) === 1;
          bitIdx += 1;
        }
        base[r][c] = dark;
      }
    }
  }

  // Pick the mask with the lowest ISO penalty score.
  let bestMask = 0;
  let bestScore = Infinity;
  let bestModules = base;
  for (let m = 0; m < 8; m += 1) {
    const fn = MASKS[m];
    const candidate = base.map((row, r) => row.map((val, c) => (isFunc[r][c] ? val : val !== fn(r, c))));
    drawFormat(candidate, isFunc, m);
    const s = penalty(candidate);
    if (s < bestScore) {
      bestScore = s;
      bestMask = m;
      bestModules = candidate;
    }
  }
  void bestMask;
  return { size: n, modules: bestModules };
}

/** Turns a QR matrix into an SVG `<path d="...">` string offset by a quiet zone (`margin` modules). */
export function qrSvgPath(qr: QrMatrix, margin = 4): string {
  const parts: string[] = [];
  for (let r = 0; r < qr.size; r += 1) {
    const row = qr.modules[r];
    let c = 0;
    while (c < qr.size) {
      if (!row[c]) {
        c += 1;
        continue;
      }
      const start = c;
      while (c < qr.size && row[c]) c += 1;
      parts.push(`M${start + margin},${r + margin}h${c - start}v1h-${c - start}z`);
    }
  }
  return parts.join('');
}
