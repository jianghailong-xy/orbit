import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseToolReceiptError, type ToolReceiptError } from './toolReceiptError';

/** `tool-receipt-error.fixture.json` is the contract every client's reader is proved against. */
const fixture = JSON.parse(readFileSync(path.join(__dirname, 'tool-receipt-error.fixture.json'), 'utf8')) as {
  cases: { name: string; result: string; expected: ToolReceiptError | null }[];
};

describe('failed Orbit tool receipt error extraction', () => {
  it.each(fixture.cases.map((c) => [c.name, c]))('%s', (_name, c) => {
    expect(parseToolReceiptError(c.result)).toEqual(c.expected);
  });
});
