import { describe, expect, it } from 'vitest';
import { AgentProvider, ENGINE_CLI_NAMES, PROVIDER_PRESETS } from '@orbit/shared';
import { PROVIDER_GLYPHS } from './providerGlyphs';
import { brandForProvider } from './sessionProviderChoices';

describe('provider glyph aliases', () => {
  it('keeps the Kimi mark when the Moonshot preset uses its vendor slug', () => {
    expect(PROVIDER_GLYPHS.moonshot).toBe(PROVIDER_GLYPHS.kimi);
  });
});

describe("Pi's mark", () => {
  it("draws the three subpaths of pi.dev/favicon.svg, unchanged, as one path scaled into the 24-unit box", () => {
    // One <path>: three separate ones antialias their shared edge twice and leave a hairline seam.
    const paths = [...PROVIDER_GLYPHS.pi.matchAll(/<path d="([^"]+)"/g)].map((m) => m[1]);
    expect(paths).toHaveLength(1);
    expect(paths[0].split(/ (?=M)/)).toEqual([
      'M420 280H280V140H0V0H420V280Z',
      'M560 560H420V280H560V560Z',
      'M140 560H0V140H140V280H280V420H140V560Z',
    ]);
    expect(PROVIDER_GLYPHS.pi).toContain('transform="translate(1.5 1.5) scale(0.0375)"');
  });

  it('resolves the pi engine to its own mark on #111111, not the neutral letter tile', () => {
    const { brand, glyphKey } = brandForProvider(AgentProvider.PI, ENGINE_CLI_NAMES[AgentProvider.PI], AgentProvider.PI);
    expect(glyphKey).toBe('pi');
    expect(brand).toMatchObject({ from: '#111111', to: '#111111' });
  });

  it('is no provider preset, so nothing offers Pi as a vendor to connect', () => {
    expect(PROVIDER_PRESETS.some((p) => p.slug === 'pi')).toBe(false);
  });
});
