/** The video types Drive plays, by the name's extension; a browser that can't decode one says so itself. */
const VIDEO_TYPES: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
};
export function videoTypeOf(name: string): string | null {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? (VIDEO_TYPES[name.slice(dot + 1).toLowerCase()] ?? null) : null;
}
