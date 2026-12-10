// web | Mac [before | Mac after] side-by-side comparison images for a task's Before/After comments.
// Reads with the parity check's own PNG codec, so nothing else is needed.
//
//   node sidebyside.mjs <out dir> <label> <a.png> <b.png> [c.png]
//
// Each picture is scaled to 720 px tall if it is taller, then they are laid out left to right with a
// 2 px divider line, as the task comments post them.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';

const HERE = decodeURIComponent(new URL('.', import.meta.url).pathname);
const { readPng, writePng } = await import(pathToFileURL(join(HERE, '../parity/png.mjs')).href);

const [out, label, ...inputs] = process.argv.slice(2);
const images = inputs.map((p) => ({ path: p, img: readPng(p) }));
const TARGET_H = 720;
const scaled = images.map(({ img }) => {
  if (img.height <= TARGET_H) return img;
  const width = Math.round((img.width * TARGET_H) / img.height);
  const data = Buffer.alloc(width * TARGET_H * 4);
  for (let y = 0; y < TARGET_H; y++) {
    for (let x = 0; x < width; x++) {
      const sx = Math.min(img.width - 1, Math.floor((x * img.width) / width));
      const sy = Math.min(img.height - 1, Math.floor((y * img.height) / TARGET_H));
      const si = (sy * img.width + sx) * 4;
      const di = (y * width + x) * 4;
      data[di] = img.data[si];
      data[di + 1] = img.data[si + 1];
      data[di + 2] = img.data[si + 2];
      data[di + 3] = 255;
    }
  }
  return { width, height: TARGET_H, data };
});
const GAP = 2;
const width = scaled.reduce((w, i) => w + i.width, GAP * (scaled.length - 1));
const canvas = Buffer.alloc(width * TARGET_H * 4, 255);
let xoff = 0;
for (const [i, img] of scaled.entries()) {
  if (i > 0) {
    xoff += GAP;
    for (let y = 0; y < TARGET_H; y++) {
      for (let g = 0; g < GAP; g++) {
        const di = (y * width + xoff - GAP + g) * 4;
        canvas[di] = 128; canvas[di + 1] = 128; canvas[di + 2] = 128; canvas[di + 3] = 255;
      }
    }
  }
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const si = (y * img.width + x) * 4;
      const di = (y * width + xoff + x) * 4;
      canvas[di] = img.data[si];
      canvas[di + 1] = img.data[si + 1];
      canvas[di + 2] = img.data[si + 2];
      canvas[di + 3] = 255;
    }
  }
  xoff += img.width;
}
writePng(join(out, `${label}.png`), { width, height: TARGET_H, data: canvas });
console.log(join(out, `${label}.png`), `${width}x${TARGET_H}`);
