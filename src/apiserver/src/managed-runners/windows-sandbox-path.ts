/**
 * The Windows sandbox path rule (docs/windows-sandbox-design.md §7), the same rule as `src/win-init/internal/winpath`:
 * a drive-absolute path, `C:\…` or `C:/…` for any drive letter. Refused: UNC paths and the `\\?\` and `\\.\`
 * prefixes, any `..` segment, a second colon (an alternate data stream), a reserved device name in any segment, a
 * NUL byte and more than 4,096 bytes. The exec admission guard runs it on `tar-in`/`tar-out` argv.
 */
export const WINDOWS_PATH_MESSAGE = 'A Windows sandbox path is drive-absolute, as in C:/work/out.txt.';
const MAX_BYTES = 4096;

/** A DOS device name in any case, with or without an extension, and with trailing spaces or dots. */
export function windowsReservedName(segment: string): boolean {
  const dot = segment.indexOf('.');
  const base = (dot >= 0 ? segment.slice(0, dot) : segment).replace(/[ .]+$/, '').toUpperCase();
  if (['CON', 'PRN', 'AUX', 'NUL'].includes(base)) return true;
  return /^(COM|LPT)[1-9¹²³]$/.test(base);
}

export function isWindowsSandboxPath(path: string): boolean {
  if (Buffer.byteLength(path, 'utf8') > MAX_BYTES || path.length < 3 || path.includes('\0')) return false;
  if (!/^[A-Za-z]:[\\/]/.test(path)) return false;
  if (path.slice(2).includes(':')) return false;
  return path.slice(3).split(/[\\/]/).filter(Boolean).every(segment => segment !== '..' && !windowsReservedName(segment));
}
