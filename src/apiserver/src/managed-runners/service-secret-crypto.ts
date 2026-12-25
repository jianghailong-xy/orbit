import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/**
 * The cipher for hosted service secrets (docs/cloud-services-design.md §3.4; milestone S1):
 * AES-256-GCM under a domain-separated key derived from PROVIDER_SECRET_KEY and bound via AAD
 * to `(secretId, serviceId, ownerId)`, following `owner-requests/owner-secret-crypto.ts`.
 *
 *   - key = HKDF-SHA-256(PROVIDER_SECRET_KEY, salt = empty, info = `orbit:service-secret:v1`, 32 bytes),
 *     so a ciphertext from provider keys or owner-request secrets cannot decrypt as a service secret
 *     or vice versa;
 *   - AAD = `service-secret|<secretId>|<serviceId>|<ownerId>`, so copying a ciphertext to another
 *     secret row, another service, or another account fails authentication;
 *   - secret names must match `^[A-Z][A-Z0-9_]{0,63}$`.
 */
export const SERVICE_SECRET_HKDF_INFO = 'orbit:service-secret:v1';

/** Secret names match POSIX uppercase env-var identifiers, 1 to 64 characters (§3.4). */
export const SERVICE_SECRET_NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/;

/** Returned when PROVIDER_SECRET_KEY is not configured. */
export const SERVICE_SECRET_STORE_UNAVAILABLE = 'SERVICE_SECRET_STORE_UNAVAILABLE';

/** Returned when a secret name does not match SERVICE_SECRET_NAME_RE. */
export const SERVICE_SECRET_NAME_INVALID = 'SERVICE_SECRET_NAME_INVALID';

export function serviceSecretStoreAvailable(): boolean {
  return Boolean(process.env.PROVIDER_SECRET_KEY);
}

export function isValidServiceSecretName(name: string): boolean {
  return typeof name === 'string' && SERVICE_SECRET_NAME_RE.test(name);
}

export function assertValidServiceSecretName(name: string): void {
  if (!isValidServiceSecretName(name)) {
    throw new Error(`Invalid service secret name ${JSON.stringify(name)}: must match ${SERVICE_SECRET_NAME_RE.source}`);
  }
}

function key(): Buffer {
  const secret = process.env.PROVIDER_SECRET_KEY;
  if (!secret) throw new Error('PROVIDER_SECRET_KEY is required to store or read a service secret');
  return Buffer.from(
    hkdfSync('sha256', Buffer.from(secret, 'utf8'), Buffer.alloc(0), Buffer.from(SERVICE_SECRET_HKDF_INFO, 'utf8'), 32),
  );
}

/** Associated data binding a ciphertext to one secret row, its service, and its owner. */
export function serviceSecretAad(secretId: string, serviceId: string, ownerId: string): string {
  if (!secretId || !serviceId || !ownerId) {
    throw new Error('serviceSecretAad requires non-empty secretId, serviceId and ownerId');
  }
  return `service-secret|${secretId}|${serviceId}|${ownerId}`;
}

/** Seals plaintext with AES-256-GCM under the service-secret key and AAD. Stored as `iv:tag:ct` (base64). */
export function sealServiceSecret(plaintext: string, aad: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), ct].map((b) => b.toString('base64')).join(':');
}

/** Opens `iv:tag:ct`. Throws on wrong key, wrong AAD, tampered bytes, or malformed input. */
export function openServiceSecret(stored: string, aad: string): string {
  const parts = stored.split(':');
  if (parts.length !== 3) throw new Error('malformed service secret ciphertext');
  const [ivB64, tagB64, ctB64] = parts;
  if (!ivB64 || !tagB64 || ctB64 === undefined) throw new Error('malformed service secret ciphertext');
  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  if (iv.length !== 12 || tag.length !== 16) throw new Error('malformed service secret ciphertext');
  const decipher = createDecipheriv('aes-256-gcm', key(), iv);
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(Buffer.from(ctB64, 'base64')), decipher.final()]).toString('utf8');
}
