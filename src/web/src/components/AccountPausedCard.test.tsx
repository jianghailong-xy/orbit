// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sessionDisplayText, sessionMarks, sessionRowIcons, sessionRowMarks, SESSION_MARKS } from '../lib/sessionDisplay';
import { sessionHoldReasonOf } from '../lib/sessionState';
import { sessionLine } from './WorkspaceView';
import { AccountPausedCard, accountPausedText } from './AccountPausedCard';

/** A queued turn its paused account holds, as the server sends it (contracts/session-state.contract.json). */
const paused = {
  id: 's', status: 'PENDING', runStatus: 'PENDING', runState: 'QUEUED', error: 'Account paused until 2099-01-01T00:00:00.000Z',
  queuedReason: null, activity: 'TURN',
  phase: 'PENDING', released: false, lastTurnOutcome: 'ANSWERED', waitingOn: 'HOLD', holdReason: 'ACCOUNT_PAUSED',
};

describe('a session held by its paused account', () => {
  it('says Account paused in amber where another hold says On hold', () => {
    expect(sessionHoldReasonOf(paused)).toBe('ACCOUNT_PAUSED');
    expect(sessionMarks(paused)).toEqual(['ACCOUNT_PAUSED']);
    expect(SESSION_MARKS.ACCOUNT_PAUSED).toEqual({ word: 'Account paused', tone: 'amber' });
    expect(sessionDisplayText(paused)).toBe('Queued · Account paused');
    // A chip on the list row, not a title-line icon: it asks the owner to act.
    expect(sessionRowMarks(paused)).toEqual(['ACCOUNT_PAUSED']);
    expect(sessionRowIcons(paused)).not.toContain('ON_HOLD');
    // The list row's line under its title, in the warning tone of a hold only the owner can lift.
    expect(sessionLine(paused, true)).toMatchObject({ text: 'Account paused', tone: 'warning' });
  });

  it('keeps On hold for any other hold, an unknown reason, and an older server', () => {
    const generic = { ...paused, holdReason: null };
    expect(sessionMarks(generic)).toEqual(['ON_HOLD']);
    expect(sessionLine(generic, true)).toMatchObject({ text: 'On hold', tone: 'queued' });
    expect(sessionMarks({ ...paused, holdReason: 'SOMETHING_NEW' })).toEqual(['ON_HOLD']);
    const { holdReason: _gone, ...older } = paused;
    expect(sessionMarks(older)).toEqual(['ON_HOLD']);
    // Only beside HOLD.
    expect(sessionHoldReasonOf({ ...paused, waitingOn: null })).toBeNull();
  });
});

describe('AccountPausedCard', () => {
  let root: Root;
  let host: HTMLDivElement;
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });
  const render = (node: ReactNode) =>
    act(() => root.render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>));
  const button = (text: string) =>
    [...host.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === text) ?? null;
  const click = (text: string) => act(() => button(text)!.click());

  it('names the account and offers a switch to each other account, and Resume', () => {
    const onSwitch = vi.fn();
    render(
      <AccountPausedCard
        account="Work"
        others={[{ id: 'a2', label: 'Personal' }]}
        onSwitch={onSwitch}
        resume={{ name: 'Work', until: '2099-01-01T00:00:00.000Z', endpoint: '/runners/r/accounts/claude/a1/pause' }}
      />,
    );
    expect(host.textContent).toContain('Account paused');
    expect(host.textContent).toContain(accountPausedText('Work'));
    expect(accountPausedText('Work')).toBe(
      'Work is paused, so this session is waiting. Switch it to another account to continue, or resume Work.',
    );
    click('Switch to Personal');
    expect(onSwitch).toHaveBeenCalledWith('a2');
    expect(button('Resume account')).not.toBeNull();
    expect(button('Account settings')).toBeNull();
  });

  it('offers the account settings where it can neither switch nor resume', () => {
    const onOpenSettings = vi.fn();
    render(<AccountPausedCard account={null} others={[{ id: 'a2', label: 'Personal' }]} resume={null} onOpenSettings={onOpenSettings} />);
    expect(host.textContent).toContain(accountPausedText(null));
    expect(button('Switch to Personal')).toBeNull();
    click('Account settings');
    expect(onOpenSettings).toHaveBeenCalled();
  });
});
