import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { writtenReceiptLinks } from './toolReceiptLinks';

/** `tool-receipt-links.fixture.json` is the contract every client's reader is proved against. */
const fixture = JSON.parse(readFileSync(path.join(__dirname, 'tool-receipt-links.fixture.json'), 'utf8')) as {
  cases: { name: string; result: string; expected: string[] }[];
};

describe('the links a written Orbit receipt names', () => {
  it.each(fixture.cases.map((c) => [c.name, c]))('%s', (_name, c) => {
    expect(writtenReceiptLinks(c.result)).toEqual(c.expected);
  });
});
