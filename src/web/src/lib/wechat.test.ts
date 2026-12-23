import { afterEach, expect, test, vi } from 'vitest';
import { api } from '../api';
import { codeChallengeOf } from './googleSignIn';
import { finishWechat, startWechat } from './wechat';

vi.mock('../api', () => ({ api: vi.fn() }));

function tab() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

test.each([false, true])('only the originating tab submits the verifier once (link=%s)', async link => {
  const original = tab();
  const assign = vi.fn();
  vi.stubGlobal('location', { assign });
  vi.stubGlobal('sessionStorage', original);
  const authorizationUrl = 'https://example.invalid/authorize';
  const post = vi.mocked(api);
  post.mockResolvedValueOnce({ authorizationUrl }).mockResolvedValueOnce({ ok: true });
  await startWechat(link, '/projects');
  expect(assign).toHaveBeenCalledWith(authorizationUrl);
  vi.stubGlobal('sessionStorage', tab());
  await expect(finishWechat('ticket', link)).rejects.toThrow(/this tab/);
  expect(post).toHaveBeenCalledTimes(1);
  vi.stubGlobal('sessionStorage', original);
  await expect(finishWechat('ticket', link)).resolves.toEqual({ result: { ok: true }, next: '/projects' });
  await expect(finishWechat('ticket', link)).rejects.toThrow(/this tab/);
  expect(post).toHaveBeenCalledTimes(2);
  const { codeVerifier } = post.mock.calls[1][1]!.body as { codeVerifier: string };
  expect(post).toHaveBeenNthCalledWith(1, link ? '/auth/wechat/link' : '/auth/wechat/start', {
    method: 'POST', body: { codeChallenge: await codeChallengeOf(codeVerifier) },
  });
  expect(post).toHaveBeenNthCalledWith(2, link ? '/auth/wechat/link/confirm' : '/auth/wechat/exchange', {
    method: 'POST', body: { ticket: 'ticket', codeVerifier },
  });
});
