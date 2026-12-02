import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as numbers from './startCardSystem';

// The cross-client pins of the start card's shared numbers: the table in
// docs/design/start-card-system.md, section 7. OrbitKit's StartCardSystemParityTests and Android's
// StartCardSystemParityTest assert the same values; change all three with the table.
describe('start card shared numbers (cross-client parity pins)', () => {
  it('are the values of the spec table', () => {
    expect({ ...numbers }).toEqual({
      START_REVIEW_COMPACT_BELOW: 720,
      START_REVIEW_WIDE_FROM: 1100,
      START_REVIEW_PLAN_COLUMN: 680,
      PLAN_GRAPH_MIN_FIT: 0.7,
      PLAN_GRAPH_READABLE_ZOOM: 0.75,
      PLAN_PREVIEW_HEIGHT: 260,
    });
  });

  // A stylesheet cannot import the constant, so its literal is held to it here.
  it('gives the start dialog its plan column width', () => {
    const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
    expect(css).toContain(`grid-template-columns: minmax(0, ${numbers.START_REVIEW_PLAN_COLUMN}px) minmax(0, 1fr);`);
  });
});
