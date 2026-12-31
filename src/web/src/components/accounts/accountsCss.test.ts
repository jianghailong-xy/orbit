import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// jsdom lays nothing out, so the rules that hold these in place are read.
describe('the rules that keep a team’s marks in place', () => {
  const css = readFileSync(new URL('./accounts.css', import.meta.url), 'utf8');

  it('hides the account chip and the visibility control beside a title on a phone only', () => {
    const phone = css.lastIndexOf('@media (max-width: 960px) {');
    expect(css.indexOf('@container (max-width: 300px)')).toBeGreaterThan(phone);
    expect(css.slice(0, phone)).toContain('.workspace-header.has-jump:has(.workspace-title-line > :is(.account-chip, .work-access))');
    expect(css).toMatch(/\.workspace-title-line > \.work-access \{\n  white-space: nowrap;/);
  });

  it('outweighs the 8px a radio group puts after every choice but the last', () => {
    const controls = readFileSync(new URL('../ui/ChoiceControls.css', import.meta.url), 'utf8');
    const [, theirs] = /\n(\S+ > \S+) \{\n  margin-inline-end: 8px;/.exec(controls)!;
    const [, ours] = /\n(\.team-choices\S* > \S+) \{[^}]*margin: 0;/.exec(css)!;
    // Classes, attributes and pseudo-classes: neither rule names an id or an element.
    const weight = (selector: string) => selector.replace(':not', '').match(/\.|\[|:/g)!.length;
    expect(weight(ours)).toBeGreaterThan(weight(theirs));
  });
});
