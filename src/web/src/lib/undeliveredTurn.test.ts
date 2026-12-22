import { describe, expect, it } from 'vitest';
import type { SessionRetryMessage } from '../api';
import { acceptedUserTurnEvent, type AcceptedUserTurn, type UserTurnEvent } from './acceptedUserTurn';
import { withUndeliveredTurn } from './undeliveredTurn';

/** A failed turn no runner echoed is listed as accepted too (`GET /turns?view=active`), beside the
 *  answer that names its message (`GET /retry-message`): one bubble, marked not delivered. */
const SENT = 'Check the crawl log';

const listed = (turnId: string, text: string, opening?: true): AcceptedUserTurn => ({
  key: turnId,
  sessionId: 'S1',
  source: 'activeSnapshot',
  turnId,
  ...(opening ? { opening } : {}),
  text,
  acceptedAt: '2026-12-20T13:49:00Z',
  attachments: [],
});

const draw = (
  accepted: AcceptedUserTurn[],
  turnId: string | null,
  queued: { turnId: string }[] = [],
): UserTurnEvent[] =>
  withUndeliveredTurn(accepted.map((turn, i) => acceptedUserTurnEvent(turn, i + 1)), {
    sessionId: 'S1',
    retry: { text: SENT, displayPrompt: SENT, turnId } as SessionRetryMessage,
    reachesStart: true,
    accepted,
    queued,
  });

const drawn = (events: UserTurnEvent[]) =>
  events.map((event) => {
    const { text, delivery } = event.payload as { text: string; delivery?: string };
    return { text, delivery };
  });

describe('a failed message the server lists as accepted', () => {
  it.each([
    ['by its turn', 'T1', undefined],
    ['as an opening with a turn', 'T1', true as const],
    ['as an opening no turn was made for', null, true as const],
  ])('is one undelivered bubble, matched %s', (_, retryTurnId, opening) => {
    const events = draw([listed(retryTurnId ?? 'synthetic-opening', SENT, opening)], retryTurnId);
    expect(drawn(events)).toEqual([{ text: SENT, delivery: 'failed' }]);
    expect(events[0].ts).toBe('2026-12-20T13:49:00Z');
  });

  it.each([['T1'], [null]])('gives way to a newer accepted turn (retry turn %s)', (retryTurnId) => {
    expect(drawn(draw([listed('T2', 'A newer message')], retryTurnId)))
      .toEqual([{ text: 'A newer message', delivery: undefined }]);
    expect(drawn(draw([listed(retryTurnId ?? 'opening', SENT, true), listed('T2', 'A newer message')], retryTurnId)))
      .toEqual([{ text: 'A newer message', delivery: undefined }]);
  });

  it('gives way to a newer queued turn', () => {
    expect(drawn(draw([listed('T1', SENT)], 'T1', [{ turnId: 'T2' }]))).toEqual([]);
  });
});
