/**
 * How much of a file is read to find its size. PNG, GIF and WebP state it in their first 30 bytes; a JPEG states it after
 * its metadata, which a camera can make long, and one that needs more than this goes without.
 */
export const IMAGE_HEADER_BYTES = 256 * 1024;

export interface ImageSize {
  width: number;
  height: number;
}

function pngSize(head: Buffer): ImageSize | null {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (head.length < 24 || !head.subarray(0, 8).equals(signature) || head.toString('latin1', 12, 16) !== 'IHDR') return null;
  return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) };
}

function gifSize(head: Buffer): ImageSize | null {
  if (head.length < 10 || !['GIF87a', 'GIF89a'].includes(head.toString('latin1', 0, 6))) return null;
  return { width: head.readUInt16LE(6), height: head.readUInt16LE(8) };
}

function webpSize(head: Buffer): ImageSize | null {
  if (head.length < 30 || head.toString('latin1', 0, 4) !== 'RIFF' || head.toString('latin1', 8, 12) !== 'WEBP') return null;
  switch (head.toString('latin1', 12, 16)) {
    case 'VP8 ':
      if (head[23] !== 0x9d || head[24] !== 0x01 || head[25] !== 0x2a) return null;
      return { width: head.readUInt16LE(26) & 0x3fff, height: head.readUInt16LE(28) & 0x3fff };
    case 'VP8L': {
      if (head[20] !== 0x2f) return null;
      const bits = head.readUInt32LE(21);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    case 'VP8X':
      return { width: head.readUIntLE(24, 3) + 1, height: head.readUIntLE(27, 3) + 1 };
    default:
      return null;
  }
}

/** Every start-of-frame marker: 0xC0 to 0xCF, less the three that share the range and are something else. */
function isJpegFrame(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
}

function jpegSize(head: Buffer): ImageSize | null {
  if (head[0] !== 0xff || head[1] !== 0xd8) return null;
  let at = 2;
  while (at + 9 <= head.length) {
    if (head[at] !== 0xff) return null;
    const marker = head[at + 1];
    if (marker === 0xff) {
      at += 1; // A fill byte before the marker.
    } else if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      at += 2; // A marker with no segment behind it.
    } else if (marker === 0xd9 || marker === 0xda) {
      return null; // The image ended, or its scan began, with no frame stated.
    } else if (isJpegFrame(marker)) {
      return { height: head.readUInt16BE(at + 5), width: head.readUInt16BE(at + 7) };
    } else {
      at += 2 + head.readUInt16BE(at + 2);
    }
  }
  return null;
}

/**
 * An image's size in pixels as its own first bytes state it, or null when they are no PNG, GIF, WebP or JPEG, or stop
 * first. The bytes decide and never the type a client declared. Nothing here decodes an image, so the size is what the
 * file says and need not be what a decoder would draw.
 */
export function imageSizeOf(head: Buffer): ImageSize | null {
  const size = pngSize(head) ?? gifSize(head) ?? webpSize(head) ?? jpegSize(head);
  return size && size.width > 0 && size.height > 0 ? size : null;
}

/** The ISOBMFF boxes in `buf` between `start` and `end`: each one's type and where its body is. Stops at one that does not fit. */
function* boxes(buf: Buffer, start: number, end: number): Generator<{ type: string; body: number; end: number }> {
  let at = start;
  while (at + 8 <= end) {
    let size = buf.readUInt32BE(at);
    const type = buf.toString('latin1', at + 4, at + 8);
    let body = at + 8;
    if (size === 1) {
      if (at + 16 > end) return;
      size = Number(buf.readBigUInt64BE(at + 8));
      body = at + 16;
    } else if (size === 0) {
      size = end - at;
    }
    if (size < body - at || at + size > end) return;
    yield { type, body, end: at + size };
    at += size;
  }
}

/**
 * A HEIF image's (HEIC, AVIF) size: the `ispe` property of its primary item, cropped by that item's `clap` and turned by
 * its `irot`. Where the header names no primary item, or none of its properties is a size, the largest `ispe` stands for it.
 */
function heifSize(head: Buffer): ImageSize | null {
  const top = [...boxes(head, 0, head.length)];
  if (top[0]?.type !== 'ftyp') return null;
  const meta = top.find((box) => box.type === 'meta');
  if (!meta) return null;
  let primary: number | null = null;
  const properties: Array<{ type: string; body: number; end: number }> = [];
  const associations = new Map<number, number[]>();
  for (const box of boxes(head, meta.body + 4, meta.end)) {
    if (box.type === 'pitm' && box.body + 6 <= box.end) {
      primary = head[box.body] === 0 ? head.readUInt16BE(box.body + 4) : head.readUInt32BE(box.body + 4);
    }
    if (box.type !== 'iprp') continue;
    for (const inner of boxes(head, box.body, box.end)) {
      if (inner.type === 'ipco') properties.push(...boxes(head, inner.body, inner.end));
      if (inner.type !== 'ipma' || inner.body + 8 > inner.end) continue;
      const version = head[inner.body];
      const wide = (head[inner.body + 3] & 1) === 1;
      let at = inner.body + 8;
      for (let n = head.readUInt32BE(inner.body + 4); n > 0; n -= 1) {
        const idBytes = version < 1 ? 2 : 4;
        if (at + idBytes + 1 > inner.end) break;
        const item = idBytes === 2 ? head.readUInt16BE(at) : head.readUInt32BE(at);
        const count = head[at + idBytes];
        at += idBytes + 1;
        const indexes: number[] = [];
        for (let k = 0; k < count && at + (wide ? 2 : 1) <= inner.end; k += 1) {
          indexes.push(wide ? head.readUInt16BE(at) & 0x7fff : head[at] & 0x7f);
          at += wide ? 2 : 1;
        }
        associations.set(item, indexes);
      }
    }
  }
  const ispe = (box: { body: number; end: number }): ImageSize | null =>
    box.body + 12 <= box.end ? { width: head.readUInt32BE(box.body + 4), height: head.readUInt32BE(box.body + 8) } : null;
  const own = primary === null ? undefined : associations.get(primary)?.map((index) => properties[index - 1]).filter(Boolean);
  const ownSize = own?.find((box) => box.type === 'ispe');
  let size: ImageSize | null = ownSize ? ispe(ownSize) : null;
  if (!size) {
    for (const box of properties) {
      const candidate = box.type === 'ispe' ? ispe(box) : null;
      if (candidate && (!size || candidate.width * candidate.height > size.width * size.height)) size = candidate;
    }
  }
  // A clean aperture crops the coded picture (an encoder pads a HEVC frame to whole blocks): what is drawn is its size.
  const aperture = own?.find((box) => box.type === 'clap');
  if (size && aperture && aperture.body + 16 <= aperture.end) {
    const [wn, wd, hn, hd] = [0, 4, 8, 12].map((offset) => head.readUInt32BE(aperture.body + offset));
    if (wd > 0 && hd > 0 && wn > 0 && hn > 0) size = { width: Math.round(wn / wd), height: Math.round(hn / hd) };
  }
  const rotation = own?.find((box) => box.type === 'irot');
  if (size && rotation && rotation.body < rotation.end && (head[rotation.body] & 1) === 1) {
    return { width: size.height, height: size.width };
  }
  return size;
}

/** A JPEG's EXIF orientation (1 to 8), or null when its head states none before its scan begins. */
function jpegOrientation(head: Buffer): number | null {
  if (head[0] !== 0xff || head[1] !== 0xd8) return null;
  let at = 2;
  while (at + 4 <= head.length && head[at] === 0xff) {
    const marker = head[at + 1];
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      at += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null;
    const length = head.readUInt16BE(at + 2);
    const tiff = at + 10;
    if (marker === 0xe1 && head.toString('latin1', at + 4, at + 10) === 'Exif\0\0' && tiff + 8 <= head.length) {
      const little = head.toString('latin1', tiff, tiff + 2) === 'II';
      const u16 = (o: number) => (little ? head.readUInt16LE(o) : head.readUInt16BE(o));
      const u32 = (o: number) => (little ? head.readUInt32LE(o) : head.readUInt32BE(o));
      const ifd = tiff + u32(tiff + 4);
      if (ifd + 2 > head.length) return null;
      for (let n = 0, count = u16(ifd); n < count; n += 1) {
        const entry = ifd + 2 + n * 12;
        if (entry + 12 > head.length) return null;
        if (u16(entry) === 0x0112) {
          const value = u16(entry + 8);
          return value >= 1 && value <= 8 ? value : null;
        }
      }
      return null;
    }
    at += 2 + length;
  }
  return null;
}

/**
 * An image's size in pixels as a viewer draws it: what `imageSizeOf` reads, a HEIF image's (HEIC, AVIF) besides, and a
 * JPEG whose EXIF orientation turns it a quarter (5 to 8) with its width and height swapped, as every client turns it.
 * Kept on an attachment at upload (files.service.ts createAttachment), so a transcript reserves the picture's space
 * before its bytes arrive. Null where the head states no size.
 */
export function uprightImageSizeOf(head: Buffer): ImageSize | null {
  const stated = imageSizeOf(head);
  if (stated) {
    const orientation = jpegOrientation(head);
    return orientation !== null && orientation >= 5 ? { width: stated.height, height: stated.width } : stated;
  }
  try {
    const size = heifSize(head);
    return size && size.width > 0 && size.height > 0 ? size : null;
  } catch {
    return null; // A box that names bytes past the head.
  }
}
