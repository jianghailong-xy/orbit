import { describe, expect, it } from 'vitest';
import { commandLines, commandPreview } from './LandingStepTerminal';

describe('commandPreview', () => {
  it('passes over the lines that only set the script up', () => {
    expect(commandPreview('# ci\nset -uo pipefail\nlogs=$(mktemp -d)\ncd src/web\nLOGS=$logs scripts/ci.sh web && exit 0'))
      .toBe('LOGS=$logs scripts/ci.sh web && exit 0');
    expect(commandPreview('cd src/web && npm test')).toBe('cd src/web && npm test');
    expect(commandPreview('set -e')).toBe('set -e');
  });
});

describe('commandLines', () => {
  it('gives each line whole tags of its own, a string over two lines included, and escapes the text', () => {
    const lines = commandLines("echo 'one\ntwo' < <b>\nls");
    expect(lines).toHaveLength(3);
    for (const line of lines) {
      expect(line.match(/<span/g)?.length ?? 0).toBe(line.match(/<\/span>/g)?.length ?? 0);
      expect(line).not.toContain('<b>');
    }
    expect(lines[1]).toMatch(/^<span class="hljs-string">two/);
  });
});
