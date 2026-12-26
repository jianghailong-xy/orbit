// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { createTranslator, type WorkspaceLandingView } from '@orbit/shared';
import { messages } from '@orbit/shared/i18n/zh-Hans';
import views from '../../lib/landingBoardServerViews.json';
import { LocaleProvider, UI_LANGUAGE_STORAGE_KEY } from '../../lib/locale';
import { WorkspaceLandingSetting } from './WorkspaceLandingSetting';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The `landing` block of GET /workspaces/:id, as the real apiserver answered it for each workspace the board draws. */
const server = (key: keyof typeof views.workspaceLanding) => views.workspaceLanding[key] as unknown as WorkspaceLandingView;
const draw = (landing: WorkspaceLandingView, onChoose = vi.fn()) => {
  const host = document.createElement('div');
  document.body.append(host);
  act(() => createRoot(host).render(<WorkspaceLandingSetting landing={landing} repo="acme/api" onChoose={onChoose} />));
  return host;
};

const radios = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>('[role="radio"]')];
const label = (el: HTMLElement) => (el.textContent ?? '').replace(/\s+/g, ' ').trim();
const checked = (el: HTMLElement) => el.getAttribute('aria-checked') === 'true';

describe('WorkspaceLandingSetting, on the server\'s own landing blocks', () => {
  it('shows both choices with Push as me as Default, and the chosen one\'s copy', () => {
    const host = draw(server('pullRequest'));
    expect(radios(host).map(label)).toEqual(['Push as me Default', 'Pull request']);
    expect(host.textContent).not.toContain('Faster');
    expect(host.textContent).toContain('When main requires a pull request, Orbit opens one');
    const push = draw(server('pushAsMe')).textContent!;
    expect(push).toContain('Needs the right to push to main.');
    expect(push).toContain("a landing doesn't wait for a pull request");
  });
  it('Pull request is selected by default and Push as me when chosen', () => {
    expect(radios(draw(server('pullRequest'))).map(checked)).toEqual([false, true]);
    expect(radios(draw(server('pushAsMe'))).map(checked)).toEqual([true, false]);
  });
  it('chooses Push as me', () => {
    const onChoose = vi.fn();
    const host = draw(server('pullRequest'), onChoose);
    act(() => radios(host)[0].click());
    expect(onChoose).toHaveBeenCalledWith('PUSH_AS_ME');
  });
  it('disables Push as me and offers to connect when GitHub is not connected', () => {
    const host = draw(server('notConnected'));
    const push = radios(host)[0];
    expect(push.getAttribute('aria-disabled') === 'true' || push.hasAttribute('data-disabled')).toBe(true);
    expect(host.textContent).toContain('Connect GitHub to push as yourself.');
  });
  it('says why after a refusal', () => {
    const text = draw(server('refused')).querySelector('[data-landing-state="refused"]')!.textContent!;
    expect(text).toContain('GitHub refused your last push to main on acme/api');
    expect(text).toContain('Changes must be made through a pull request.');
  });
  it('a workspace not cloned from GitHub has no choice', () => {
    const host = draw(server('notFromGithub'));
    expect(radios(host)).toEqual([]);
    expect(host.textContent).toContain("Landings push with this machine's Git credential.");
  });
  it('says when the installation has not accepted the new permissions, with the review link', () => {
    const host = draw(server('permissionsPending'));
    const notice = host.querySelector('[data-landing-state="permissions-pending"]')!;
    expect(notice.textContent).toContain("Landing through pull requests starts once owner accepts Orbit's updated GitHub permissions.");
    expect(notice.querySelector('a')?.getAttribute('href')).toMatch(/^https:\/\/github\.com\/settings\/installations\/\d+$/);
    expect(draw(server('pullRequest')).querySelector('[data-landing-state="permissions-pending"]')).toBeNull();
  });
  it('draws every state in Chinese', async () => {
    const zh = createTranslator('zh-Hans', messages).t;
    localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, 'zh-Hans');
    const mount = async (landing: WorkspaceLandingView) => {
      const host = document.createElement('div');
      document.body.append(host);
      act(() => createRoot(host).render(<QueryClientProvider client={new QueryClient()}><LocaleProvider><WorkspaceLandingSetting landing={landing} repo="acme/api" onChoose={vi.fn()} /></LocaleProvider></QueryClientProvider>));
      await vi.waitFor(async () => {
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
        expect(host.textContent).toContain(zh('projects.landingWorkspaceSection'));
      });
      return host;
    };
    try {
      const chosen = await mount(server('pullRequest'));
      expect(radios(chosen).map(label)).toEqual([
        `${zh('projects.landingSettingsTransportPushAsMe')} ${zh('projects.landingWorkspaceDefault')}`, zh('projects.landingWorkspacePullRequest')]);
      expect(chosen.textContent).toContain(zh('projects.landingWorkspacePullRequestBody'));
      expect((await mount(server('notConnected'))).textContent).toContain(zh('projects.landingWorkspaceNotConnected'));
      expect((await mount(server('notFromGithub'))).textContent).toContain(zh('projects.landingWorkspaceNotGithub'));
      expect((await mount(server('permissionsPending'))).textContent).toContain(zh('projects.landingWorkspacePermissions', { account: 'owner' }));
      const refused = server('refused');
      expect((await mount(refused)).textContent).toContain(zh('projects.landingWorkspaceRefusalOnRepo', {
        branch: 'main', repo: 'acme/api', message: refused.lastRefusal!.message }));
    } finally {
      localStorage.clear();
    }
  });
});
