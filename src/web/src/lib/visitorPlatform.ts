export type VisitorPlatform = 'macos' | 'ios' | 'android' | 'other';

/** Best-effort platform detection for adapting download CTAs to the visitor's current device. */
export function detectVisitorPlatform(userAgent: string, maxTouchPoints = 0): VisitorPlatform {
  if (/Android/i.test(userAgent)) return 'android';
  if (/iPhone|iPad|iPod/i.test(userAgent)) return 'ios';
  // iPadOS Safari reports a Macintosh user agent with touch points.
  if (/Macintosh/i.test(userAgent) && maxTouchPoints > 1) return 'ios';
  if (/Macintosh|Mac OS X/i.test(userAgent)) return 'macos';
  return 'other';
}
