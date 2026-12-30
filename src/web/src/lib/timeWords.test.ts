import { createTranslator } from '@orbit/shared';
import { messages } from '@orbit/shared/i18n/zh-Hans';
import { expect, it } from 'vitest';
import { spanWords } from './timeWords';

const zh = createTranslator('zh-Hans', messages).t;

it('reads back every span in English unchanged', () => {
  for (const span of ['45s', '12m', '3m 12s', '3m 05s', '2h', '2h 5m', '3d', '3d 4h', '$1.20', 'never']) {
    expect(spanWords(span)).toBe(span);
  }
});

it('says a span in Chinese, and keeps what is no span', () => {
  expect(spanWords('45s', zh)).toBe(zh('sessions.ownerRequestSpanSeconds', { count: '45' }));
  expect(spanWords('3m 12s', zh)).toBe(zh('sessions.transcriptSpanMinutesSeconds', { minutes: '3', seconds: '12' }));
  expect(spanWords('2h 5m', zh)).toBe(zh('sessions.ownerRequestSpanHoursMinutes', { hours: '2', minutes: '5' }));
  expect(spanWords('3d 4h', zh)).toBe(zh('sessions.ownerRequestSpanDaysHours', { days: '3', hours: '4' }));
  expect(spanWords('never', zh)).toBe('never');
});
