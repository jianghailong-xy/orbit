import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TRANSIENT_DB_CONFLICT_CODE,
  TRANSIENT_DB_CONFLICT_MESSAGE,
  TRANSIENT_DB_CONFLICT_RETRY_AFTER_SECONDS,
  transientDbConflictBody,
} from '@orbit/shared';
import {
  ApiError,
  api,
  refreshSession,
  logoutSession,
  decideApproval,
  getSessionEventPage,
  getShareLink,
  getWorktreeFile,
  listAccountSandboxesPage,
  listQueuedTurns,
  listShareLinks,
  putShareLink,
  resendSessionRetryMessage,
  resumeSession,
  sendTurn,
  setAvatar,
} from './api';

const okJson = (body: unknown) =>
  ({ ok: true, status: 200, text: async () => JSON.stringify(body) }) as Response;

// These tests run in node, not jsdom (the suite renders with react-dom/server and needs no DOM).
// api.ts reads the bearer token from localStorage on every call, so stand one in.
beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: () => 'test-token', setItem: () => {}, removeItem: () => {} });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it('sends the resolved language on authenticated and signed-out auth requests', async () => {
  const values = new Map<string, string>([['orbit-ui-language', 'zh-Hans']]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
    new Response(JSON.stringify({ accessToken: 'access', refreshToken: 'refresh' }), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  await api('/auth/login', { method: 'POST', body: { email: 'a@example.test', password: 'test' } });
  values.set('orbit_token', 'access');
  values.set('orbit_refresh', 'refresh');
  await api('/users/me');
  await refreshSession();
  await logoutSession();
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    '/api/auth/login', '/api/users/me', '/api/auth/refresh', '/api/auth/logout',
  ]);
  for (const [, init] of fetchMock.mock.calls) {
    expect(new Headers(init?.headers).get('X-Orbit-Locale')).toBe('zh-Hans');
  }
  expect(new Headers(fetchMock.mock.calls[0][1]?.headers).has('Authorization')).toBe(false);
});

describe('getSessionEventPage', () => {
  it('carries an AbortSignal through to fetch', async () => {
    // The transcript fires a tail page on every selection change and cancels the superseded one,
    // so a signal that stopped at the api() boundary would leave a burst of them in flight while
    // the user scrubs the session list with the arrow keys.
    const fetchMock = vi.fn(async () => okJson({ events: [], hasMore: false }));
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();

    await getSessionEventPage('s1', { tail: 200, signal: controller.signal });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('/api/sessions/s1/events/page?tail=200');
    expect(init.signal).toBe(controller.signal);
  });

  it('rejects when the signal aborts, so the caller can stop instead of retrying blindly', async () => {
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      if (init.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      return okJson({ events: [], hasMore: false });
    });
    const controller = new AbortController();
    controller.abort();

    await expect(getSessionEventPage('s1', { tail: 200, signal: controller.signal })).rejects.toThrow();
  });

  it('omits the signal when none is passed — every other caller is unaffected', async () => {
    const fetchMock = vi.fn(async () => okJson({ events: [], hasMore: false }));
    vi.stubGlobal('fetch', fetchMock);

    await getSessionEventPage('s1', { before: 40, limit: 200 });

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.signal).toBeUndefined();
  });
});

describe('public links', () => {
  it('Settings → Shared links names every kind it draws, so a server lists a wiki link to it', async () => {
    // A server lists only the kinds a client asks for by name: an app that cannot decode a wiki link
    // is never handed one. This client draws them all.
    const fetchMock = vi.fn(async () => okJson({ links: [] }));
    vi.stubGlobal('fetch', fetchMock);

    await listShareLinks();

    const [url] = fetchMock.mock.calls[0] as unknown as [string];
    expect(url).toContain('/api/share-links?kind=SESSION,TASK,PROJECT,WIKI,ASK,PREVIEW');
  });

  it('a wiki space’s link lives under its space', async () => {
    const fetchMock = vi.fn(async () => okJson({ link: null, counts: { documents: 0, footnotes: 0 } }));
    vi.stubGlobal('fetch', fetchMock);

    await getShareLink('WIKI', 'W1');
    await putShareLink('WIKI', 'W1', { include: { footnotes: true } });

    const urls = fetchMock.mock.calls.map((call) => (call as unknown as [string])[0]);
    expect(urls[0]).toContain('/api/wiki/spaces/W1/share');
    expect(urls[1]).toContain('/api/wiki/spaces/W1/share');
    const [, init] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(init.method).toBe('PUT');
    expect(JSON.parse(String(init.body))).toEqual({ include: { footnotes: true } });
  });
});

describe('listQueuedTurns', () => {
  it('opts into the active view without changing the legacy native endpoint', async () => {
    const fetchMock = vi.fn(async () => okJson([]));
    vi.stubGlobal('fetch', fetchMock);

    await listQueuedTurns('session-1');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/sessions/session-1/turns?view=active');
  });
});

describe('sendTurn intent protocol', () => {
  it('carries explicit CURRENT_WORK in the request body', async () => {
    const fetchMock = vi.fn(async () => okJson({
      turnId: 'turn-1', seq: 2, kind: 'steer', placement: 'steer', targetTurnId: 'target-1',
    }));
    vi.stubGlobal('fetch', fetchMock);

    await sendTurn(
      'session-1', 'adjust this', [], undefined, 'CURRENT_WORK', 'logical-send-1',
    );

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/sessions/session-1/turns/current-work-routing');
    expect(JSON.parse(init.body as string)).toMatchObject({
      content: 'adjust this',
      intent: 'CURRENT_WORK',
      clientTurnId: 'logical-send-1',
    });
  });

  /**
   * The request half of `docs/session-message-routing-contract.md`: one optional field out, two
   * new answers back, and no new endpoint. Asserted on the wire because the field it adds
   * AUTHORISES STOPPING a run that is doing work — "we never sent it unless asked" is a claim
   * about the bytes, not about a variable somewhere above them.
   */
  it('sends no stopSessionId at all unless one was given', async () => {
    const fetchMock = vi.fn(async () => okJson({
      turnId: 'turn-resume', seq: 4, kind: 'message', placement: 'accepted',
    }));
    vi.stubGlobal('fetch', fetchMock);

    await resumeSession('session-1', 'carry on', { provider: 'deepseek' }, [], undefined, 'k1');

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    // Absent, not null and not false: the server reads presence, and a key that is always there
    // is a standing authorisation to end somebody's run.
    expect('stopSessionId' in body).toBe(false);
    expect(body.provider).toBe('deepseek');
  });

  it('carries the confirmation, naming the run it is about, once one is given', async () => {
    const fetchMock = vi.fn(async () => okJson({
      turnId: 'turn-resume', seq: 5, kind: 'message', placement: 'accepted',
    }));
    vi.stubGlobal('fetch', fetchMock);

    await resumeSession(
      'session-1', 'carry on', { provider: 'deepseek' }, [], undefined, 'k1', 'run-in-the-way',
    );

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toMatchObject({
      // Same key as the refused attempt: answering the question is not a second send.
      clientTurnId: 'k1',
      provider: 'deepseek',
      stopSessionId: 'run-in-the-way',
    });
  });

  it('reads back where the message actually landed', async () => {
    const fetchMock = vi.fn(async () => okJson({
      turnId: 'turn-resume', seq: 6, kind: 'message', placement: 'queued',
      routedToSessionId: 'the-run-that-has-the-task',
    }));
    vi.stubGlobal('fetch', fetchMock);

    const answer = await resumeSession('session-1', 'carry on');

    expect(answer.routedToSessionId).toBe('the-run-that-has-the-task');
  });

  it('uses the caller logical-send key for resume retries too', async () => {
    const fetchMock = vi.fn(async () => okJson({
      turnId: 'turn-resume', seq: 4, kind: 'message', placement: 'accepted',
    }));
    vi.stubGlobal('fetch', fetchMock);

    await resumeSession(
      'session-1', 'resume this', { model: 'm' }, [], undefined, 'logical-resume-1',
    );

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toMatchObject({
      clientTurnId: 'logical-resume-1',
      content: 'resume this',
      model: 'm',
    });
  });

  it('names no intent unless the caller does: the server places the message', async () => {
    const fetchMock = vi.fn(async () => okJson({
      turnId: 'turn-2', seq: 3, kind: 'message', placement: 'queued',
    }));
    vi.stubGlobal('fetch', fetchMock);

    await sendTurn('session-1', 'afterwards');
    await sendTurn('session-1', 'next turn', undefined, undefined, 'NEXT_TURN');

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).not.toHaveProperty('intent');
    const [, queued] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(JSON.parse(queued.body as string).intent).toBe('NEXT_TURN');
  });

  it('preserves a structured CURRENT_WORK 409 for the composer to handle as non-placement', async () => {
    const body = {
      code: 'CURRENT_WORK_UNAVAILABLE',
      reason: 'NO_CURRENT_WORK',
      message: 'there is no current work',
    };
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: false,
      status: 409,
      statusText: 'Conflict',
      json: async () => body,
    }) as Response));

    const error = await sendTurn(
      'session-1', 'keep this draft', [], undefined, 'CURRENT_WORK',
    ).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(409);
    expect((error as ApiError).body).toEqual(body);
  });
});

describe('a database conflict answered by the server', () => {
  // The apiserver's boundary turns a deadlock or a failed serialization into this one answer
  // (src/apiserver/src/common/transient-db-conflict.filter.ts). What is asserted here is the web
  // half of that contract: the body the server actually serves — the shared builder both sides
  // import, not a copy of it — arrives as an ApiError a caller can branch on, by CODE rather than
  // by rewordable prose.
  const conflictResponse = () =>
    ({
      ok: false,
      status: 503,
      statusText: 'Service Unavailable',
      headers: new Headers({ 'retry-after': String(TRANSIENT_DB_CONFLICT_RETRY_AFTER_SECONDS) }),
      json: async () => transientDbConflictBody(),
    }) as unknown as Response;

  it('reaches the caller as an ApiError carrying the stable code', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => conflictResponse()));

    const error = await api('/tasks', { method: 'POST', body: {} }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(503);
    expect((error as ApiError).code).toBe(TRANSIENT_DB_CONFLICT_CODE);
    expect((error as ApiError).message).toBe(TRANSIENT_DB_CONFLICT_MESSAGE);
  });

  it('says nothing about the database it came from', () => {
    // The same claim the server-side contract test makes, from the other end: a client can render
    // this body verbatim without leaking a statement, a table or a bound parameter.
    const served = JSON.stringify(transientDbConflictBody());
    for (const forbidden of ['UPDATE ', 'SELECT ', 'conversation_turn', '$1', 'sk-ant', 'at ']) {
      expect(served).not.toContain(forbidden);
    }
    expect(transientDbConflictBody().retryable).toBe(true);
    expect(transientDbConflictBody().retryAfterSeconds).toBe(TRANSIENT_DB_CONFLICT_RETRY_AFTER_SECONDS);
  });
});

describe('a completion-criterion shape advisory answered by the server', () => {
  it('preserves the suggested criterion and reason instead of flattening them into an error', async () => {
    const body = {
      code: 'TASK_CRITERION_SHAPE_ADVICE',
      kind: 'ADVISORY',
      advisory: true,
      message: 'Use EXECUTABLE or explain the override.',
      declaredCriterion: 'EVIDENCE_JUDGMENT',
      suggestedCriterion: 'EXECUTABLE',
      reason: 'The acceptance prose matched “spec 通过”.',
    };
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: false,
      status: 409,
      statusText: 'Conflict',
      json: async () => body,
    }) as Response));

    const error = await api('/tasks', { method: 'POST', body: {} }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe(body.code);
    expect((error as ApiError).body).toEqual(body);
  });
});

describe('resendSessionRetryMessage', () => {
  // WHY THIS IS A WIRE-BYTES TEST. The failure card's Retry is the only caller that hands `api` a
  // body it built by hand, and `api` serializes whatever it is given — so `JSON.stringify` at the
  // call site put a JSON STRING on the wire, and express's strict body parser answered 400
  // (`Unexpected token '"'`) before the request reached a guard, let alone a handler. Every press of
  // Retry on the web failed that way (orbitd.io, 2026-10-07) while native clients — which encode a
  // struct — worked. Nothing above this layer can see it: a spec stubbing the api module asserts the
  // object it was passed, and only the bytes out of `api` say whether it reached the server.
  it('puts the identity on the wire as a JSON object, not a string of JSON', async () => {
    const fetchMock = vi.fn(async () => okJson({ turnId: 'turn-1' }));
    vi.stubGlobal('fetch', fetchMock);

    await resendSessionRetryMessage('session-1', { provider: 'claude-pool', account: 'a2' });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/sessions/session-1/retry-message');
    expect(init.method).toBe('POST');
    expect(init.body).toBe('{"provider":"claude-pool","account":"a2"}');
  });

  it('sends `{}` when the composer had nothing picked', async () => {
    const fetchMock = vi.fn(async () => okJson({ turnId: 'turn-1' }));
    vi.stubGlobal('fetch', fetchMock);

    await resendSessionRetryMessage('session-1');

    expect((fetchMock.mock.calls[0]?.[1] as RequestInit).body).toBe('{}');
  });
});

describe('the 401 refresh-and-retry', () => {
  // WHY THIS IS A RUN-TOKEN TEST. A Run Now names its press with a `triggerId` so that a repeat of
  // one press is one run (src/web/src/lib/runRequestToken.ts). The retry below is the resend the
  // browser makes on its own — nothing above this layer sees it, and nothing above this layer can
  // re-name it. If it re-serialized the body, or dropped it, one press would reach the server as
  // two differently-named requests and start two runs.
  const unauthorized = () =>
    ({ ok: false, status: 401, statusText: 'Unauthorized', json: async () => ({}) }) as Response;

  it('resends the very same body, so one press stays one request', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url === '/api/auth/refresh') {
        return { ok: true, json: async () => ({ accessToken: 'a.b.c', refreshToken: 'r2' }) } as Response;
      }
      return calls.filter((c) => c.url !== '/api/auth/refresh').length === 1
        ? unauthorized()
        : okJson({ ok: true });
    });
    vi.stubGlobal('fetch', fetchMock);

    await api('/tasks/t1/execute', { method: 'POST', body: { triggerId: '341DOGTVEs0Fk0gAn1mje' } });

    const runs = calls.filter((c) => c.url === '/api/tasks/t1/execute');
    expect(runs).toHaveLength(2);
    expect(runs[0].init.body).toBe(runs[1].init.body);
    expect(JSON.parse(runs[1].init.body as string)).toEqual({ triggerId: '341DOGTVEs0Fk0gAn1mje' });
  });
});

describe('setAvatar', () => {
  it('puts the photo as one multipart file at the account\'s own address, and answers with the account', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ id: 'u1', email: 'a@b.c', name: 'A', createdAt: 'x', avatarUpdatedAt: 'v2' }),
    }) as unknown as Response);
    vi.stubGlobal('fetch', fetchMock);

    const account = await setAvatar(new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' }));

    expect(account.avatarUpdatedAt).toBe('v2');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/users/me/avatar');
    expect(init.method).toBe('PUT');
    const file = (init.body as FormData).get('file') as File;
    expect(file.name).toBe('avatar.jpg');
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array([0xff, 0xd8, 0xff]));
  });
});

describe('getWorktreeFile', () => {
  it('asks for the file by its exact path, uncached, and hands back the bytes', async () => {
    const bytes = new Blob(['png bytes'], { type: 'image/png' });
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, blob: async () => bytes }) as unknown as Response);
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();

    const got = await getWorktreeFile('s1', 'docs/mocks/方案 1.png', controller.signal);

    expect(got).toBe(bytes);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`/api/sessions/s1/worktree-file?path=${encodeURIComponent('docs/mocks/方案 1.png')}`);
    expect(init.signal).toBe(controller.signal);
    expect(init.cache).toBe('no-store');
  });

  it("rejects with the server's status and words, which the preview turns into its message", async () => {
    vi.stubGlobal('fetch', async () => ({
      ok: false, status: 503, statusText: 'Service Unavailable',
      json: async () => ({ statusCode: 503, message: 'The runner is offline. Try again when it is online.' }),
    }) as unknown as Response);

    const error = await getWorktreeFile('s1', 'a.png').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(503);
    expect((error as ApiError).message).toBe('The runner is offline. Try again when it is online.');
  });
});

describe('decideApproval', () => {
  it('sends Create and start only when it was chosen, so every other answer reads as before', async () => {
    const fetchMock = vi.fn(async () => okJson({ id: 'a1', status: 'ALLOWED' }));
    vi.stubGlobal('fetch', fetchMock);

    await decideApproval('s1', 'a1', 'allow', undefined, undefined, undefined, true);
    await decideApproval('s1', 'a1', 'allow');
    await decideApproval('s1', 'a1', 'allow', undefined, undefined, undefined, false);

    const sent = fetchMock.mock.calls.map((call) => {
      const [url, init] = call as unknown as [string, RequestInit];
      return { url, body: JSON.parse(String(init.body)) as Record<string, unknown> };
    });
    expect(sent[0].url).toContain('/api/sessions/s1/approvals/a1/decision');
    expect(sent[0].body).toEqual({ behavior: 'allow', startAfterCreate: true });
    expect(sent[1].body).toEqual({ behavior: 'allow' });
    expect(sent[2].body).toEqual({ behavior: 'allow' });
  });
});

/** docs/sandbox-design.md S39: an older apiserver ignores `kind` and answers every type of sandbox. */
describe('listAccountSandboxesPage', () => {
  const answer = (body: unknown) => {
    const fetchMock = vi.fn(async (_url: string) => okJson(body));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };

  it('asks for one type and takes the answer that names it', async () => {
    const page = { items: [], nextCursor: null, total: 4, kind: 'MACOS' };
    const fetchMock = answer(page);
    await expect(listAccountSandboxesPage({ scope: 'active', kind: 'MACOS' })).resolves.toEqual(page);
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/sandboxes\/account\/page\?scope=active&kind=MACOS$/);
  });

  it('refuses an answer that does not, and takes it when no type was asked for', async () => {
    const page = { items: [], nextCursor: null, total: 8 };
    answer(page);
    await expect(listAccountSandboxesPage({ kind: 'MACOS' })).rejects.toThrow('This server cannot list one type of sandbox.');
    await expect(listAccountSandboxesPage({})).resolves.toEqual(page);
  });
});
