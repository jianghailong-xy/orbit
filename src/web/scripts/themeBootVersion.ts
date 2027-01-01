import { createHash } from 'node:crypto';

/**
 * Stamp public/theme-boot.js's content hash onto index.html's script URL in production builds.
 * nginx serves `location = /theme-boot.js` (matched on $uri, query ignored) with a 24h cache so
 * repeat loads pay no extra round-trip before first paint; the query hash forces a fresh fetch
 * whenever a deploy changes theme-boot.js so it never runs out of step with index.html.
 */
export function stampThemeBootVersion(html: string, source: Buffer | string): string {
  const hash = createHash('sha256').update(source).digest('hex').slice(0, 12);
  if (!html.includes('src="/theme-boot.js"')) {
    throw new Error('index.html is missing <script src="/theme-boot.js">');
  }
  return html.replace('src="/theme-boot.js"', `src="/theme-boot.js?v=${hash}"`);
}
