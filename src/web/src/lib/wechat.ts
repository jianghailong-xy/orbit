import { api } from '../api';
import { codeChallengeOf, createCodeVerifier } from './googleSignIn';

const key = 'orbit_wechat_flow';

export async function startWechat(link: boolean, next: string | null = null) {
  const codeVerifier = createCodeVerifier();
  const codeChallenge = await codeChallengeOf(codeVerifier);
  const { authorizationUrl } = await api<{ authorizationUrl: string }>(link ? '/auth/wechat/link' : '/auth/wechat/start', {
    method: 'POST', body: { codeChallenge },
  });
  sessionStorage.setItem(key, JSON.stringify({ codeVerifier, link, next }));
  location.assign(authorizationUrl);
}

export async function finishWechat<T>(ticket: string | null, link: boolean) {
  const raw = sessionStorage.getItem(key);
  sessionStorage.removeItem(key);
  if (!ticket) throw new Error('WeChat authorization was cancelled or expired. Try again.');
  const started = JSON.parse(raw ?? 'null');
  if (started?.link !== link || !started.codeVerifier) throw new Error('Start WeChat authorization again in this tab.');
  const result = await api<T>(link ? '/auth/wechat/link/confirm' : '/auth/wechat/exchange', {
    method: 'POST', body: { ticket, codeVerifier: started.codeVerifier },
  });
  return { result, next: typeof started.next === 'string' ? started.next : null };
}
