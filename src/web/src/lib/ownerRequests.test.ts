import { describe, expect, it } from 'vitest';
import { CONDITION_WAITING_KIND } from '@orbit/shared';
import {
  expiryText,
  ownerRequestChatContext,
  questionsCompleteEnds,
  resolutionTurnLabel,
  resolutionTurnRequestId,
  snoozeChoices,
  type OwnerRequest,
} from './ownerRequests';
import { encodeId } from './idCodec';

const NOW = Date.parse('2026-11-09T12:00:00.000Z');
const HOUR = 3_600_000;

/** Byte for byte what `ownerRequestResolutionTurn` writes on the server. */
const turn = (state: string) => [
  `Orbit owner request 34uabc (MANUAL_STEP) ended ${state}: the owner did what was asked.`,
  '',
  'This turn was queued by Orbit when the request ended, not typed by a person. The request is final and will not wake this session again.',
  '',
  '```json',
  '{}',
  '```',
].join('\n');

describe('resolutionTurnLabel', () => {
  it('reads the turn the server queues, per ending', () => {
    expect(resolutionTurnLabel(turn('DONE'))).toBe('Owner action resolved · turn started automatically');
    expect(resolutionTurnLabel(turn('DECLINED'))).toBe('Owner declined the request · turn started automatically');
    expect(resolutionTurnLabel(turn('EXPIRED'))).toBe('Owner request expired · turn started automatically');
    expect(resolutionTurnLabel(turn('WITHDRAWN'))).toBe('Owner request withdrawn · turn started automatically');
    const wiki = turn('DONE').replace('(MANUAL_STEP) ended DONE: the owner did what was asked.',
      '(WIKI_CREATE) ended DONE. The owner created the wiki w. You can propose to it now.');
    expect(resolutionTurnLabel(wiki)).toBe('Owner action resolved · turn started automatically');
  });

  it('leaves what a person typed alone', () => {
    expect(resolutionTurnLabel('Orbit owner request 34uabc (SECRET) ended DONE: looks wrong to me')).toBeNull();
    expect(resolutionTurnLabel('hello')).toBeNull();
  });
});

describe('resolutionTurnRequestId', () => {
  it('names the request the turn tells its session about', () => {
    expect(resolutionTurnRequestId(turn('DONE'))).toBe('34uabc');
    expect(resolutionTurnRequestId(turn('WITHDRAWN'))).toBe('34uabc');
  });

  it('names it by the public id the web holds, though the server writes its UUID', () => {
    const uuid = '01a23c05-4fde-748c-b0bd-17daf864eccb';
    expect(resolutionTurnRequestId(turn('DONE').replace('34uabc', uuid))).toBe(encodeId(uuid));
  });

  it('names none for what a person typed', () => {
    expect(resolutionTurnRequestId('Orbit owner request 34uabc (SECRET) ended DONE: looks wrong to me')).toBeNull();
    expect(resolutionTurnRequestId('hello')).toBeNull();
  });
});

describe('deadlines', () => {
  it('says how long is left, and nothing when there is no deadline', () => {
    expect(expiryText({ expiresAt: new Date(NOW + 3 * 24 * HOUR).toISOString() }, NOW)).toBe('expires in 3d');
    expect(expiryText({ expiresAt: new Date(NOW - 1).toISOString() }, NOW)).toBe('expired');
    expect(expiryText({ expiresAt: null }, NOW)).toBeNull();
  });

  it('offers no reminder that would land after the deadline', () => {
    const keys = (hours: number | null) =>
      snoozeChoices({ expiresAt: hours === null ? null : new Date(NOW + hours * HOUR).toISOString() }, NOW).map((c) => c.key);
    expect(keys(null)).toEqual(['1h', '4h', '1d']);
    expect(keys(2)).toEqual(['1h']);
    expect(keys(0.5)).toEqual([]);
  });
});

describe('ownerRequestChatContext', () => {
  it('names the request and says it is still open, ahead of the owner’s words', () => {
    expect(ownerRequestChatContext({ id: '34uabc', title: 'Register the package name' })).toBe(
      'The owner pressed Chat about this on your request “Register the package name” (owner request 34uabc). '
        + 'It is still open: not marked done and not declined. Their message:',
    );
  });
});

describe('questionsCompleteEnds', () => {
  const SESSION = '34uOqHiF7f3VmoARfQg6y';
  const asked = (id: string, over: Partial<OwnerRequest> = {}) => ({
    id, kind: 'CONFIRM', state: 'PENDING', askedBySessionId: SESSION, expiresAt: null, ...over,
  }) as OwnerRequest;

  it("counts this session's waiting questions, and only those a Complete ends", () => {
    const requests = [
      asked('waiting'),
      asked('decision', { kind: 'DECISION' }),
      asked('answered', { state: 'DONE' }),
      asked('past-deadline', { expiresAt: new Date(NOW - 1).toISOString() }),
      asked('another-session', { askedBySessionId: '34uOtherSessionAaaaaa' }),
      asked('schedule-card', { kind: 'SCHEDULE_FAILED' }),
      asked('condition-card', { kind: CONDITION_WAITING_KIND as OwnerRequest['kind'] }),
    ];
    expect(questionsCompleteEnds(requests, SESSION, NOW).map((r) => r.id)).toEqual(['waiting', 'decision']);
    expect(questionsCompleteEnds([], SESSION, NOW)).toEqual([]);
  });
});
