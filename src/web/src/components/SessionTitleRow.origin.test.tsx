// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { SessionAnswersTo, SessionTitleRow } from './WorkspaceView';

describe('the session list row’s origin tag', () => {
  const draw = async (session: Record<string, unknown>): Promise<HTMLElement> => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement('div');
    document.body.append(host);
    await act(async () => createRoot(host).render(<SessionTitleRow session={session} />));
    return host;
  };

  it('says From Scheduled on a Scheduled page chat, and nothing on another session', async () => {
    const chat = await draw({ title: 'Scheduled chat', chatOrigin: 'SCHEDULE_CHAT', createdAt: '2025-11-14T04:00:00.000Z' });
    expect(chat.querySelector('.session-origin-tag')?.textContent).toBe('From Scheduled');
    const plain = await draw({ title: 'Fix it', chatOrigin: null, createdAt: '2025-11-14T04:00:00.000Z' });
    expect(plain.querySelector('.session-origin-tag')).toBeNull();
  });

  it('names the chat app on a session opened from Feishu or DingTalk', async () => {
    for (const [origin, name] of [['FEISHU', 'Feishu'], ['DINGTALK', 'DingTalk']]) {
      const row = await draw({ title: 'Why the build failed', chatOrigin: origin, createdAt: '2025-11-14T04:00:00.000Z' });
      expect(row.querySelector('.session-origin-tag')?.textContent).toBe(name);
    }
  });

  it('says above the message box who else is sent the answer, and nothing when only the owner is', async () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    await act(async () => root.render(<SessionAnswersTo place={{ source: 'FEISHU', kind: 'GROUP', name: 'Release crew' }} />));
    expect(host.textContent).toContain('The answer is also posted in the Feishu group Release crew.');
    expect(host.querySelector('b')?.textContent).toBe('Release crew');
    await act(async () => root.render(<SessionAnswersTo place={null} />));
    expect(host.textContent).toBe('');
  });
});
