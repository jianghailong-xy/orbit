import { createHash } from 'node:crypto';

/**
 * A UUID derived from why it is made, so the same Feishu event handled twice names the same turn or session (project
 * instruction 15). Shaped as a version-5 UUID. Exported for its spec.
 */
export function feishuDerivedUuid(...why: string[]): string {
  const hex = createHash('sha256').update(JSON.stringify(why)).digest('hex');
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
