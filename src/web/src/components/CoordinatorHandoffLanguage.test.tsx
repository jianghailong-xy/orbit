import { createTranslator, type SessionCoordinatorHandoff } from '@orbit/shared';
import { messages } from '@orbit/shared/i18n/zh-Hans';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const zh = createTranslator('zh-Hans', messages);
vi.mock('../lib/locale', async (original) => ({
  ...(await original<typeof import('../lib/locale')>()),
  useLocale: () => ({ ...zh, resolved: 'zh-Hans', preference: 'zh-Hans', ready: true, setPreference: () => {} }),
}));
const { ContextActions, CoordinatorHandedOverBanner, CoordinatorHandoffFailure, CoordinatorHandoffReceivedCard } =
  await import('./CoordinatorHandoff');

const said = (el: JSX.Element): string => renderToStaticMarkup(el).replace(/<svg.*?<\/svg>/g, '').replace(/<[^>]+>/g, ' ');
const noop = () => {};

/** The handoff rows in the reader's language: nothing the platform wrote is left in English. */
describe('the coordinator handoff in Chinese', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('says the context actions, the handed-over banner and the note card', () => {
    const rows = [
      <ContextActions key="c" compact={{ onCompact: noop }} startCoordinator={{ onStart: noop }} running pct={80} />,
      <CoordinatorHandedOverBanner key="h" onOpen={noop} />,
      <CoordinatorHandoffReceivedCard
        key="r"
        received={{ note: null, handedOverAt: '2026-11-22T10:00:00Z', movedWaits: [{ id: 'w', kind: 'WAKEUP', label: '9:00', paused: true }] } as never}
        history={{ decisions: 2, merges: 1 }}
      />,
    ];
    for (const row of rows) {
      expect(said(row)).toMatch(/\p{Script=Han}/u);
      expect(said(row)).not.toMatch(/[A-Za-z]{3,}/);
    }
  });

  it('says a failure again from its code, and keeps a reason of its own', () => {
    const failed = { state: 'FAILED', startedAt: '', failureCode: 'TIMED_OUT', handedOverToSessionId: null } as unknown as SessionCoordinatorHandoff;
    const row = (failureReason: string | null) =>
      said(<CoordinatorHandoffFailure handoff={{ ...failed, failureReason }} engines={[]} onRetry={noop} onSkip={noop} onKeep={noop} />);
    expect(row(null)).not.toMatch(/[A-Za-z]{3,}/);
    expect(row('The runner said something new.')).toContain('The runner said something new.');
  });
});
