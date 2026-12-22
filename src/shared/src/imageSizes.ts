// An image attachment's size in pixels, which the apiserver reads from its header at upload and writes into the
// transcript events that show it, so a client reserves the picture's space before its bytes arrive (no reflow).

/** An image's size in pixels, as it is drawn upright. */
export interface ImageSize {
  width: number;
  height: number;
}

/**
 * An attachment as a transcript `user` event lists it (`payload.attachments[]`). `width` and `height` are there when the
 * stored row knows them: an image uploaded since they were kept. Older events, other files and unreadable headers have
 * neither.
 */
export interface RunEventAttachmentRef {
  id: string;
  mime?: string;
  name?: string;
  width?: number;
  height?: number;
}

/**
 * What an event says of the sizes of the images its text links as `orbit-attachment:<id>` (`payload.imageSizes`), keyed
 * by the id as the text writes it. Only images whose size is known are in it, and it is absent when none is.
 */
export type EventImageSizes = Record<string, ImageSize>;

const ATTACHMENT_LINK_RE = /orbit-attachment:([0-9A-Za-z-]+)/g;

/** The ids a text links as `orbit-attachment:<id>`, each once, as the text writes them. */
export function attachmentLinkIds(text: string): string[] {
  const ids = new Set<string>();
  for (const match of text.matchAll(ATTACHMENT_LINK_RE)) ids.add(match[1]);
  return [...ids];
}

/** `value` as a size: two positive whole numbers, or null. */
export function imageSizeFrom(value: unknown): ImageSize | null {
  if (!value || typeof value !== 'object') return null;
  const { width, height } = value as { width?: unknown; height?: unknown };
  return Number.isInteger(width) && Number.isInteger(height) && (width as number) > 0 && (height as number) > 0
    ? { width: width as number, height: height as number }
    : null;
}

/** Every image size an event's payload states, by attachment id: its `attachments[]` and its `imageSizes`. */
export function eventImageSizes(payload: unknown): Map<string, ImageSize> {
  const sizes = new Map<string, ImageSize>();
  if (!payload || typeof payload !== 'object') return sizes;
  const { attachments, imageSizes } = payload as { attachments?: unknown; imageSizes?: unknown };
  if (Array.isArray(attachments)) {
    for (const ref of attachments) {
      const size = imageSizeFrom(ref);
      if (size && typeof (ref as { id?: unknown }).id === 'string') sizes.set((ref as { id: string }).id, size);
    }
  }
  if (imageSizes && typeof imageSizes === 'object' && !Array.isArray(imageSizes)) {
    for (const [id, value] of Object.entries(imageSizes)) {
      const size = imageSizeFrom(value);
      if (size) sizes.set(id, size);
    }
  }
  return sizes;
}
