import { createHash, randomBytes, scrypt, scryptSync, timingSafeEqual } from 'crypto';
import { promisify } from 'util';

const deriveKey = promisify<string, Buffer, number, Buffer>(scrypt);

/** scrypt password hash, stored as `salt:key` hex. */
export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const key = scryptSync(password, salt, 64);
  return `${salt.toString('hex')}:${key.toString('hex')}`;
}

/**
 * Derives the key on libuv's thread pool, not with scryptSync: the password login is open to anyone,
 * and each check held the event loop, and so every other request, for the ~20 ms it takes.
 */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [saltHex, keyHex] = stored.split(':');
  if (!saltHex || !keyHex) return false;
  const salt = Buffer.from(saltHex, 'hex');
  const key = Buffer.from(keyHex, 'hex');
  const derived = await deriveKey(password, salt, key.length);
  return key.length === derived.length && timingSafeEqual(key, derived);
}

/** Opaque, URL-safe random token (enrollment tokens, runner credentials). */
export function generateToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function sha256(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

// Crockford-ish alphabet with no easily confused glyphs (0/O, 1/I/L).
const USER_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/**
 * Short, human-typable code for device-login approval (e.g. `WXYZ4-8K2QP`).
 * 10 symbols over a 30-char alphabet ≈ 49 bits: infeasible to guess online,
 * and the approval endpoints additionally rate-limit lookups per user.
 */
export function generateUserCode(): string {
  const bytes = randomBytes(10);
  let s = '';
  for (let i = 0; i < bytes.length; i++) {
    s += USER_CODE_ALPHABET[bytes[i] % USER_CODE_ALPHABET.length];
  }
  return `${s.slice(0, 5)}-${s.slice(5)}`;
}
