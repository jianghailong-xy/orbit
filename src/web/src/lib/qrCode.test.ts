import { describe, expect, it } from 'vitest';
import { encodeQr, formatInfoBits, qrSvgPath, versionInfoBits } from './qrCode';

describe('qrCode', () => {
  it('computes ISO/IEC 18004 format and version BCH bitstrings', () => {
    // ISO/IEC 18004 Table C.1: EC Level M (00), mask 0 -> 101010000010010 (0x5412).
    expect(formatInfoBits(0)).toBe(0x5412);
    // ISO/IEC 18004 Table D.1: version 7 -> 000111110010010100 (0x07c94).
    expect(versionInfoBits(7)).toBe(0x07c94);
  });

  it('encodes App Store and R2 APK URLs with valid finder, timing, and dark-module invariants', () => {
    const urls = [
      'https://apps.apple.com/app/id6787379959',
      'https://dl.orbitd.io/android/v0.2.1/orbit-android-0.2.1.apk',
      'https://dl.orbitd.io/android/v0.2.10-beta.12/orbit-android-0.2.10-beta.12.apk',
    ];
    for (const url of urls) {
      const qr = encodeQr(url);
      expect((qr.size - 17) % 4).toBe(0);
      // Top-left finder center (3, 3) is dark, separator (7, 0..7) is light.
      expect(qr.modules[3][3]).toBe(true);
      expect(qr.modules[0][0]).toBe(true);
      expect(qr.modules[7][0]).toBe(false);
      // Dark module at (size - 8, 8).
      expect(qr.modules[qr.size - 8][8]).toBe(true);
      // Timing pattern alternates starting dark at (6, 8).
      expect(qr.modules[6][8]).toBe(true);
      expect(qr.modules[6][9]).toBe(false);
      // Both format-info copies read identically and match one of the 8 valid Level-M format words.
      const n = qr.size;
      const firstCoords = [
        [0, 8], [1, 8], [2, 8], [3, 8], [4, 8], [5, 8], [7, 8], [8, 8],
        [8, 7], [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0],
      ];
      const secondCoords = [
        [8, n - 1], [8, n - 2], [8, n - 3], [8, n - 4], [8, n - 5], [8, n - 6], [8, n - 7], [8, n - 8],
        [n - 7, 8], [n - 6, 8], [n - 5, 8], [n - 4, 8], [n - 3, 8], [n - 2, 8], [n - 1, 8],
      ];
      const readWord = (coords: number[][]) =>
        coords.reduce((acc, [r, c], bit) => acc | ((qr.modules[r][c] ? 1 : 0) << bit), 0);
      const validFormatWords = Array.from({ length: 8 }, (_, m) => formatInfoBits(m));
      const word1 = readWord(firstCoords);
      const word2 = readWord(secondCoords);
      expect(word1).toBe(word2);
      expect(validFormatWords).toContain(word1);
      // SVG path is non-empty and deterministic.
      const path = qrSvgPath(qr, 4);
      expect(path.startsWith('M')).toBe(true);
      expect(qrSvgPath(encodeQr(url), 4)).toBe(path);
    }
  });
});
