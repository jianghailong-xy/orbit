// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { dispatchRefusalNextStep, isRetryableApiErrorText } from '@orbit/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  NEVER_STARTED_TITLE,
  RunNeverStartedCard,
  runNeverStarted,
  type NeverStartedFacts,
  type NeverStartedInput,
} from './RunNeverStartedCard';

/**
 * The card over a conversation whose run never became one, and the two cause sets behind it.
 *
 * Both halves of the discrimination are held here. A session with a SOURCE reads its refusal off
 * its own columns and must give the SAME next step the task's timeline and the coordinator's
 * message carry (`dispatchRefusalNextStep`), never a second phrasing of it. A session without one
 * reads `session.error` against the vocabulary the transcript's repair cards already speak — and
 * only for a run whose engine never spoke, which is what keeps a failure the engine itself reported
 * on the card it already has.
 */

const REF = 'refs/heads/project/34bZ3i4AvgJaaoaw5E9tH';
const TASK = '34bhbVgdYajslnz4aXvVA';

/** The refused run of 2026-10-07, as `GET /sessions/:id` carries it. */
const REFUSED = {
  id: '2PLgNAQaH00wZ56CN8J03M',
  taskId: TASK,
  status: 'FAILED',
  numTurns: 0,
  engineStartedAt: null,
  sourceState: 'REFUSED',
  sourceRef: REF,
  sourceRefusalCode: 'BASE_REF_NOT_FOUND',
  sourceRefusalDetail: {
    ref: REF,
    refAuthority: 'REMOTE',
    remoteName: 'origin',
    stderr: `git: fatal: couldn't find remote ref ${REF}`,
    fixAction: 'FIX_REF',
  },
};

const input = (session: NeverStartedInput['session'], over: Partial<NeverStartedInput> = {}): NeverStartedInput => ({
  session,
  runtime: 'claude',
  runnerName: 'longdeMac-mini.local',
  ...over,
});

const facts = (session: NeverStartedInput['session'], over: Partial<NeverStartedInput> = {}) => {
  const found = runNeverStarted(input(session, over));
  if (!found) throw new Error('expected a never-started card');
  return found;
};

describe('a refused SOURCE', () => {
  it('names the code, the ref and the machine’s own words, off the session’s own columns', () => {
    const card = facts(REFUSED);
    expect(card.cause).toBe('SOURCE_REFUSED');
    expect(card.subject).toBe(`BASE_REF_NOT_FOUND · ${REF}`);
    expect(card.detail).toBe(`git: fatal: couldn't find remote ref ${REF}`);
    expect(card.why).toContain('branch that doesn’t exist yet');
    expect(card.actions).toEqual(['start-again', 'chat-about']);
  });

  it('names the non-git folder, machine and repair without a retry action', () => {
    const card = facts({ ...REFUSED, sourceRefusalCode: 'SOURCE_WORK_DIR_NOT_GIT',
      sourceRefusalDetail: { fixAction: 'CLONE_WORKSPACE_REPO', reason: 'The work folder /repo is not a git checkout.' },
    });
    const copy = JSON.stringify(card);
    for (const part of ['/repo', 'longdeMac-mini.local', 'Clone the project repository', 'remove the project’s codebase binding']) {
      expect(copy).toContain(part);
    }
    expect(copy).not.toMatch(/CLONE_WORKSPACE_REPO|credential|retry|again/i);
    expect(card.actions).toEqual(['chat-about']);
  });

  it('gives the next step the task’s timeline gives, verbatim', () => {
    // The one sentence, from the one function the apiserver writes its comment and the
    // coordinator's message with — a second phrasing here is what this asserts against.
    expect(facts(REFUSED).next).toBe(
      dispatchRefusalNextStep({ fixAction: 'FIX_REF', ref: REF }),
    );
    expect(facts(REFUSED).next).toContain(REF);
  });

  it('gives the same card to a refusal the checkout met — the code in the run’s last words', () => {
    // A DEPENDENCY_BASE_NOT_LANDED refuses AFTER the pin froze, so the session's SOURCE state
    // cannot carry it (§6.1's freeze guard); the runner's error line is where it exists.
    const card = facts({
      ...REFUSED,
      sourceState: 'PINNED',
      sourceRefusalCode: null,
      sourceRefusalDetail: null,
      sourceRef: REF,
      error: 'DEPENDENCY_BASE_NOT_LANDED: commit decda058 is not in the pinned commit',
    });
    expect(card.cause).toBe('SOURCE_REFUSED');
    expect(card.subject).toBe(`DEPENDENCY_BASE_NOT_LANDED · ${REF}`);
    expect(card.why).toContain('has not absorbed it yet');
    expect(card.detail).toBe('commit decda058 is not in the pinned commit');
  });

  it('reads no refusal into a Legacy session whose error merely looks like a code', () => {
    const card = facts({
      ...REFUSED,
      sourceState: 'UNBOUND',
      sourceRefusalCode: null,
      sourceRefusalDetail: null,
      error: 'BASE_REF_NOT_FOUND: some engine error that begins with a code',
    });
    expect(card.cause).not.toBe('SOURCE_REFUSED');
  });
});

describe('a session with no SOURCE refusal', () => {
  it('names an engine this runner cannot run, with the one press that fixes it', () => {
    const card = facts(
      { status: 'QUEUED', numTurns: 0, engineStartedAt: null, error: 'OpenCode requires Orbit runner 0.1.82 or newer; update this runner first' },
      { runtime: 'opencode' },
    );
    expect(card.cause).toBe('RUNNER_UPGRADE');
    expect(card.why).toBe('Waiting for a newer runner');
    expect(card.body).toContain('OpenCode requires Orbit runner 0.1.82 or newer; update this runner first');
    expect(card.body).toContain('The runner updates itself when no session is running on it');
    expect(card.actions).toEqual(['open-runner']);
  });

  it('names an engine that is not installed, with Install', () => {
    const card = facts(
      { status: 'QUEUED', numTurns: 0, engineStartedAt: null, error: 'DSH_NOT_INSTALLED: DeepSeek Harness is not installed on this runner' },
      { runtime: 'dsh' },
    );
    expect(card.cause).toBe('ENGINE_NOT_INSTALLED');
    expect(card.why).toBe('DeepSeek Harness isn’t installed on longdeMac-mini.local');
    // Still queued: the run is claimed once the engine is there, so nothing has to be sent again.
    expect(card.body).toBe('Install it from the Machines & models page, and this run starts as soon as it’s installed.');
    expect(card.actions).toEqual(['install', 'open-runner']);
    // A run that ended on it is over, and its message goes again once the engine is there.
    expect(
      facts(
        { status: 'FAILED', numTurns: 0, engineStartedAt: null, error: "OpenCode isn't installed on this runner and installing it failed (exit status 1)" },
        { runtime: 'opencode' },
      ).body,
    ).toBe('Install it from the Machines & models page, then send your message again.');
  });

  it('names a key problem and sends the reader to the page that holds it', () => {
    const card = facts(
      { status: 'RUNNING', numTurns: 0, engineStartedAt: null, error: 'DSH_CREDENTIAL_INVALID: DeepSeek rejected the key' },
      { runtime: 'dsh', keyName: 'the DeepSeek key “DeepSeek 2”' },
    );
    expect(card.cause).toBe('ENGINE_SIGNED_OUT');
    expect(card.why).toBe('DeepSeek rejected this API key');
    // Which of the DeepSeek keys, by its own name (board 8).
    expect(card.body).toBe('Update the DeepSeek key “DeepSeek 2” on the Machines & models page, then send your message again.');
    expect(card.actions).toEqual(['open-providers', 'send-again']);
  });

  it('calls the missing credential a DeepSeek key, not a key of the engine', () => {
    const card = facts(
      { status: 'QUEUED', numTurns: 0, engineStartedAt: null, error: 'DSH_CREDENTIAL_MISSING: DeepSeek Harness runs on a DeepSeek API key, and this session has none; connect one in Orbit' },
      { runtime: 'dsh' },
    );
    expect(card.why).toBe('DeepSeek Harness needs a DeepSeek key');
    expect(card.body).toBe(
      'This session has no DeepSeek key to run on. Add or re-enable a DeepSeek key on the Machines & models page, then send your message again.',
    );
  });

  it('reads a vanished runner off the reaper’s own sentence', () => {
    const card = facts({ status: 'FAILED', numTurns: 0, engineStartedAt: null, error: 'runner offline' });
    expect(card.cause).toBe('RUNNER_OFFLINE');
    expect(card.why).toBe('The runner holding this session went offline');
    expect(card.body).toContain('longdeMac-mini.local stopped reporting while this run was starting');
    expect(card.foot).toBe('Disconnected — runner went offline');
    expect(card.actions).toEqual(['send-again', 'open-runner']);
  });

  it('blames the working directory, not the engine, when the runner says it is the folder', () => {
    const dir = '/home/me/orbit-repos/notes';
    for (const words of ['is not a directory', 'does not exist', 'is not usable: stat: permission denied']) {
      const card = facts({
        status: 'FAILED',
        numTurns: 0,
        engineStartedAt: null,
        error: `failed to spawn claude: working directory ${dir} ${words}`,
      });
      expect(card.cause).toBe('WORK_DIR');
      expect(card.why).toBe('The working directory on longdeMac-mini.local can’t be used');
      expect(card.detail).toBe(`working directory ${dir} ${words}`);
      expect(card.foot).toBe('Ended · no engine ran · 0 turns');
      expect(card.actions).toEqual(['send-again', 'open-runner']);
    }
  });

  it('reads a folder’s name as a path, not as a cause', () => {
    const card = facts({
      status: 'FAILED',
      numTurns: 0,
      engineStartedAt: null,
      error: 'failed to spawn claude: working directory /srv/offline-not-installed is not a directory',
    });
    expect(card.cause).toBe('WORK_DIR');
  });

  it('leaves a missing binary to the sentence that names it', () => {
    const card = facts({
      status: 'FAILED',
      numTurns: 0,
      engineStartedAt: null,
      error: 'failed to spawn claude: fork/exec /usr/local/bin/claude: not a directory',
    });
    expect(card.cause).toBe('ENGINE_DIED');
  });

  describe('an Antigravity .agents refusal', () => {
    // The runner's own sentences, out of its source: a rewording there that the card no longer reads fails here.
    const go = readFileSync(path.resolve(import.meta.dirname, '../../../runner-go/antigravity_home.go'), 'utf8');
    const said = (start: string, ...values: string[]): string => {
      const format = [...go.matchAll(/fmt\.Errorf\("([^"]+)"/g)].map((m) => m[1]!).find((f) => f.startsWith(start));
      if (!format) throw new Error(`antigravity_home.go no longer says ${start}`);
      return format.replace(/%[sw]/g, () => values.shift()!);
    };
    const refusal = (path: string, noun: string, removal: string) =>
      said("Antigravity didn't start. ", path, noun, removal);
    const row = { status: 'FAILED', numTurns: 0, engineStartedAt: null };
    const antigravity = { runtime: 'antigravity' };

    it('says Orbit refused, names the file, shows the refusal and does not offer to send it again', () => {
      for (const [path, noun, removal] of [
        ['/srv/repo/.agents/mcp_config.json', 'MCP servers', 'the file'],
        ['/srv/repo/.agents/hooks.json', 'hooks', 'the file'],
        ['/srv/repo/.agents/plugins.json', 'plugins', 'the file'],
        ['/srv/repo/.agents/plugins', 'plugins', 'the directory'],
        // Words other causes are read by, in the path.
        ['/srv/offline not installed/.agents/mcp_config.json', 'MCP servers', 'the file'],
      ] as const) {
        const error = refusal(path, noun, removal);
        for (const taskId of [null, TASK]) {
          const card = facts({ ...row, taskId, error }, antigravity);
          expect(card.cause).toBe('PROJECT_CONFIG_REFUSED');
          expect(card.why).toBe(`Orbit refused to start Antigravity because of ${path}`);
          expect(card.body).toBe(error);
          expect(card.actions).toEqual(['open-runner']);
          expect(card.foot).toBe('No engine ran · your message is still here');
        }
      }
    });

    it('leaves a configuration the runner could not read to the AutoRetryCard, and still refuses one it read', () => {
      for (const error of [
        said("cannot safely inspect the checkout's .agents configuration: ", 'input/output error'),
        said('cannot safely inspect %s: ', '/srv/repo/.agents/hooks.json', 'input/output error'),
        said('cannot safely inspect %s: ', '/srv/repo/.agents/hooks.json', 'permission denied'),
        // Words other causes are read by, in the path.
        said('cannot safely inspect %s: ', '/srv/offline not installed/.agents/plugins', 'input/output error'),
      ]) {
        expect(isRetryableApiErrorText(error)).toBe(true);
        expect(runNeverStarted(input({ ...row, retryAt: null, error }, antigravity))).toBeNull();
      }
      // What inspecting the same file says when it is there, a symlink included (the runner reads it with Lstat).
      const refused = refusal('/srv/repo/.agents/hooks.json', 'hooks', 'the file');
      expect(isRetryableApiErrorText(refused)).toBe(false);
      expect(facts({ ...row, retryAt: null, error: refused }, antigravity).cause).toBe('PROJECT_CONFIG_REFUSED');
    });

    it('draws no "engine died" and no Send it again, though the host can send', () => {
      const error = refusal('/srv/repo/.agents/mcp_config.json', 'MCP servers', 'the file');
      const html = renderToStaticMarkup(
        <RunNeverStartedCard
          never={facts({ ...row, error }, antigravity)}
          actions={{ sendAgain: () => {}, startAgain: () => {}, openRunner: () => {} }}
        />,
      );
      expect(html).toContain('/srv/repo/.agents/mcp_config.json defines MCP servers');
      expect(html).not.toContain('engine died');
      expect(html).not.toContain('it again');
      expect(html).toContain('Open the runner');
    });

    it('says nothing of a refusal that is not this run’s, or that stopped an engine that had spoken', () => {
      const error = refusal('/srv/repo/.agents/mcp_config.json', 'MCP servers', 'the file');
      expect(runNeverStarted(input({ ...row, status: 'QUEUED', error }, antigravity))).toBeNull();
      expect(runNeverStarted(input({ ...row, status: 'RUNNING', error }, antigravity))).toBeNull();
      expect(runNeverStarted(input({ ...row, engineStartedAt: '2026-12-18T10:00:00.000Z', error }, antigravity))).toBeNull();
    });

    it('leaves an Antigravity that really failed to start to the engine-died card', () => {
      const card = facts({ ...row, error: 'failed to start Antigravity: exit status 1' }, antigravity);
      expect(card.cause).toBe('ENGINE_DIED');
      expect(card.why).toBe('The engine died before it could read your message');
      expect(card.actions).toEqual(['send-again', 'open-runner']);
    });
  });

  it('claims an engine that died on startup only for a run that produced no turn', () => {
    expect(facts({ status: 'FAILED', numTurns: 0, engineStartedAt: null, error: '' }).cause).toBe('ENGINE_DIED');
    // A failed run with turns behind it is a conversation that broke, not a run that never started.
    expect(runNeverStarted(input({ status: 'FAILED', numTurns: 4, engineStartedAt: null, error: '' }))).toBeNull();
  });

  it('leaves a run whose engine spoke to the cards that already cover it', () => {
    // The engine said something (engineStartedAt stamps its first event), so whatever ended this
    // run is the transcript's story — never "this run never started".
    expect(
      runNeverStarted(
        input({
          status: 'FAILED',
          numTurns: 0,
          engineStartedAt: '2026-10-07T07:45:43.000Z',
          error: 'API Error: Request rejected (429)',
        }),
      ),
    ).toBeNull();
  });

  it('leaves a failure the server is about to re-send to the auto-retry card', () => {
    expect(
      runNeverStarted(
        input({
          status: 'FAILED',
          numTurns: 0,
          engineStartedAt: null,
          error: 'runner offline',
          retryAt: new Date(Date.now() + 60_000).toISOString(),
        }),
      ),
    ).toBeNull();
  });

  it('leaves a retryable startup or checkout inspection error to Transcript’s AutoRetryCard even when retryAt is null', () => {
    expect(
      runNeverStarted(
        input({
          status: 'FAILED',
          numTurns: 0,
          engineStartedAt: null,
          retryAt: null,
          error:
            'cannot safely inspect the checkout\'s .agents configuration: inspect "/home/orbit/orbit/.git": stat /home/orbit/orbit/.git: input/output error',
        }),
      ),
    ).toBeNull();
  });

  it('says nothing at all about a session that is merely waiting to be claimed', () => {
    expect(runNeverStarted(input({ status: 'QUEUED', numTurns: 0, engineStartedAt: null }))).toBeNull();
  });
});

/**
 * P9's rollback drill (§8.1): a Cursor CLI conversation that had already talked was sent a message while
 * no runner could run Cursor CLI. The row went QUEUED with the reason in `error`, and the page said only
 * "Queued" and "Working for …" — because `engineStartedAt` still held the previous run's first word, and
 * only a claim clears it. The sentences below are the server's own (runner-provider-support.ts).
 */
const CURSOR_UPGRADE = 'Cursor CLI requires a newer Orbit runner with Cursor CLI support; update this runner first';
const CURSOR_NOT_INSTALLED = "Cursor CLI isn't installed on this runner; install it from the Machines & models page, then try again";
/** A conversation that has talked: three turns, its last run's engine spoke at 05:29. */
const TALKED = { numTurns: 3, engineStartedAt: '2026-10-25T05:28:02.000Z' };

describe('a conversation that has talked, whose next message waits in the queue', () => {
  it('explains a queued message on a conversation that has talked, whatever an earlier run’s engine said', () => {
    const card = facts({ status: 'QUEUED', ...TALKED, error: CURSOR_UPGRADE }, { runtime: 'cursor' });
    expect(card.cause).toBe('RUNNER_UPGRADE');
    // What it waits for, and how that ends.
    expect(card.why).toBe('Waiting for a newer runner');
    expect(card.body).toBe(`${CURSOR_UPGRADE} The runner updates itself when no session is running on it, and this run starts then.`);
    expect(card.actions).toEqual(['open-runner']);
    expect(card.foot).toBe('No engine ran · your message is still here');
  });

  it('names a Cursor CLI that is not installed on a runner that knows it, and says the queued run starts once it is', () => {
    const card = facts({ status: 'QUEUED', ...TALKED, error: CURSOR_NOT_INSTALLED }, { runtime: 'cursor', runnerName: 'r2' });
    expect(card.cause).toBe('ENGINE_NOT_INSTALLED');
    expect(card.why).toBe('Cursor CLI isn’t installed on r2');
    expect(card.body).toBe('Install it from the Machines & models page, and this run starts as soon as it’s installed.');
    expect(card.actions).toEqual(['install', 'open-runner']);
    // Nothing on it tells the reader to send the queued message a second time.
    expect(`${card.why} ${card.body}`).not.toMatch(/send your message again|newer Orbit runner|update this runner/i);
  });

  it('says nothing about a queued message that is merely waiting for a slot', () => {
    for (const error of [undefined, null, '', '   ']) {
      expect(runNeverStarted(input({ status: 'QUEUED', ...TALKED, error }, { runtime: 'cursor' }))).toBeNull();
    }
  });

  it('leaves a turn that is running, or a run whose engine spoke, to the cards that cover it', () => {
    // A claim cleared the column, so a running row's engineStartedAt is this run's own.
    expect(runNeverStarted(input({ status: 'RUNNING', ...TALKED, error: CURSOR_UPGRADE }, { runtime: 'cursor' }))).toBeNull();
    expect(runNeverStarted(input({ status: 'RUNNING', ...TALKED, error: null }, { runtime: 'cursor' }))).toBeNull();
    expect(runNeverStarted(input({ status: 'AWAITING_INPUT', ...TALKED, error: null }, { runtime: 'cursor' }))).toBeNull();
    expect(runNeverStarted(input({ status: 'FAILED', ...TALKED, error: 'runner offline' }, { runtime: 'cursor' }))).toBeNull();
  });

  it('reads the same causes on every engine’s queued follow-up', () => {
    // The gate is the same for every engine; only the words differ, and they are each engine's own.
    for (const [runtime, error, cause] of [
      ['opencode', 'OpenCode requires Orbit runner 0.1.82 or newer; update this runner first', 'RUNNER_UPGRADE'],
      ['antigravity', 'Antigravity requires a newer Orbit runner; update this runner first', 'RUNNER_UPGRADE'],
      ['dsh', 'DeepSeek Harness requires a newer Orbit runner with dsh support; update this runner first', 'RUNNER_UPGRADE'],
      ['dsh', 'DSH_NOT_INSTALLED: DeepSeek Harness is not installed on this runner, or the runner has not reported it yet; install it from the Machines & models page, then try again', 'ENGINE_NOT_INSTALLED'],
    ] as const) {
      expect(facts({ status: 'QUEUED', ...TALKED, error }, { runtime }).cause, `${runtime}: ${error}`).toBe(cause);
    }
  });
});

describe('the card as it is drawn', () => {
  let root: Root | null = null;
  let container: HTMLElement | null = null;

  afterEach(async () => {
    const mounted = root;
    root = null;
    if (mounted) await act(async () => mounted.unmount());
    container?.remove();
    container = null;
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
  });

  const paint = (facts: NeverStartedFacts, onClick = (): void => {}): HTMLElement => {
    const node = document.createElement('div');
    document.body.appendChild(node);
    container = node;
    root = createRoot(node);
    act(() => {
      root!.render(
        <RunNeverStartedCard
          never={facts}
          actions={{ startAgain: onClick, chatAbout: () => {}, openRunner: () => {} }}
        />,
      );
    });
    return node;
  };

  it('draws the title, the ref, the shared next step and only the presses it was handed', () => {
    const node = paint(facts(REFUSED));
    const html = node.innerHTML;
    expect(html).toContain(NEVER_STARTED_TITLE);
    expect(html).toContain(REF);
    expect(html).toContain(dispatchRefusalNextStep({ fixAction: 'FIX_REF', ref: REF }));
    expect(html).toContain('FROM ORBIT');
    const buttons = [...node.querySelectorAll('button')].map((b) => b.textContent);
    expect(buttons).toEqual(['Start it again', 'Chat about this']);
    expect(node.querySelector('.chat-authfix')?.getAttribute('data-run-never-started')).toBe(
      'SOURCE_REFUSED',
    );
  });

  it('draws no press the host cannot make', () => {
    const node = document.createElement('div');
    document.body.appendChild(node);
    container = node;
    root = createRoot(node);
    act(() => {
      root!.render(<RunNeverStartedCard never={facts(REFUSED)} actions={{}} />);
    });
    expect(node.querySelectorAll('button')).toHaveLength(0);
    expect(node.textContent).toContain(NEVER_STARTED_TITLE);
  });

  it.each([
    ['runner.outdated', 'opencode', 'OpenCode requires Orbit runner 0.1.82 or newer; update this runner first', 'add-a-machine'],
    ['engine.not-installed', 'dsh', 'DSH_NOT_INSTALLED: DeepSeek Harness is not installed on this runner', 'install-or-update-an-engine'],
    ['provider.key-invalid', 'dsh', 'DSH_CREDENTIAL_INVALID: DeepSeek rejected the key', 'api-keys'],
  ] as const)('renders %s on the start failure card', (slug, runtime, error, article) => {
    const never = facts({ status: 'QUEUED', numTurns: 0, engineStartedAt: null, error }, { runtime });
    const card = paint(never).querySelector('.chat-authfix')!;
    expect(card.getAttribute('data-help-error')).toBe(slug);
    expect(card.querySelector('.help-learn-more')?.getAttribute('data-help-article')).toBe(article);
  });

  it('renders runner.offline on the machine failure card', () => {
    const machine = facts({ status: 'FAILED', numTurns: 0, engineStartedAt: null, error: 'runner offline' });
    const html = renderToStaticMarkup(
      <RunNeverStartedCard never={machine} actions={{ sendAgain: () => {}, openRunner: () => {} }} />,
    );
    expect(html).toContain('data-help-error="runner.offline"');
    expect(html).toContain('data-help-article="machine-offline"');
    expect(html).toContain('The runner holding this session went offline');
    expect(html).toContain('Disconnected — runner went offline');
    expect(html).toContain('Send it again');
  });

  it.each(['runner_memory_low', 'runner_disk_busy'])(
    'leaves a run its machine’s memory or disk holds (%s) to the queued notice, whatever an earlier run said',
    (queuedReason) => {
      expect(
        runNeverStarted({ session: { status: 'PENDING', queuedReason, error: 'runner offline' }, runtime: 'claude' }),
      ).toBeNull();
    },
  );

  it('reads a blocked or dropped connection as that, not as a signed-out engine', () => {
    for (const error of [
      'Failed to authenticate. API Error: 403 <title>Attention Required! | Cloudflare</title>',
      'Failed to authenticate: read ECONNRESET',
    ]) {
      expect(
        runNeverStarted({ session: { status: 'FAILED', numTurns: 0, engineStartedAt: null, error }, runtime: 'claude' }),
      ).toBeNull();
    }
  });

  it('flips a signed-out run to ready and promotes Send it again once signed back in', () => {
    const refused =
      'Failed to authenticate: Claude Code is installed on this runner but not signed in — sign in from here, or run `claude auth login` on that machine.';
    const before = facts({ status: 'FAILED', numTurns: 0, engineStartedAt: null, error: refused });
    expect(before.why).toBe('Claude Code needs authentication');
    expect(before.actions).toEqual(['open-providers', 'send-again']);

    const after = facts(
      { status: 'FAILED', numTurns: 0, engineStartedAt: null, error: refused },
      { runnerName: 'Orbit Cloud', signedIn: true },
    );
    expect(after.why).toBe('Claude Code is signed in on “Orbit Cloud”');
    expect(after.body).toBe('This runner is ready. Send your message again to continue.');
    expect(after.actions).toEqual(['send-again', 'open-providers']);

    // The guide explains the failure while there is one, and not on the ready card.
    const html = (never: typeof after) => renderToStaticMarkup(<RunNeverStartedCard never={never} actions={{}} />);
    expect(html(before)).toContain('data-help-error="engine.signed-out"');
    expect(html(after)).not.toContain('data-help-');
  });
});

describe('a checkout refusal the run’s last words carry', () => {
  const CHECKOUT_ERROR =
    'CHECKOUT_FAILED: `git worktree add` failed: fatal: could not create directory: No space left on device';

  it('reads a PINNED run’s CHECKOUT_FAILED as the refusal it is, with the checkout fix', () => {
    const card = facts({
      ...REFUSED,
      sourceState: 'PINNED',
      sourceRefusalCode: null,
      sourceRefusalDetail: null,
      sourceRef: REF,
      error: CHECKOUT_ERROR,
    });
    expect(card.cause).toBe('SOURCE_REFUSED');
    expect(card.subject).toBe(`CHECKOUT_FAILED · ${REF}`);
    expect(card.detail).toBe('`git worktree add` failed: fatal: could not create directory: No space left on device');
    expect(card.why).toContain('could not create or restore');
    expect(card.next).toBe(dispatchRefusalNextStep({ fixAction: 'FIX_RUNNER_CHECKOUT', ref: REF }));
    expect(card.next).not.toContain('isolation');
  });

  it('reads an UNBOUND Turn 1 as the checkout failure it is, never as ENGINE_DIED', () => {
    const card = facts({
      ...REFUSED,
      sourceState: 'UNBOUND',
      sourceRefusalCode: null,
      sourceRefusalDetail: null,
      sourceRef: null,
      error: CHECKOUT_ERROR,
    });
    expect(card.cause).toBe('SOURCE_REFUSED');
    expect(card.cause).not.toBe('ENGINE_DIED');
    expect(card.subject).toBe('CHECKOUT_FAILED');
    expect(card.detail).toContain('No space left on device');
    expect(card.next).toBe(dispatchRefusalNextStep({ fixAction: 'FIX_RUNNER_CHECKOUT', ref: null }));
    expect(card.actions).toEqual(['start-again', 'chat-about']);
  });

  it('keeps the actual reason and recovery on an UNBOUND Turn 2+, which used to draw nothing', () => {
    // The second turn's start died at the checkout: the first turn's engine did speak, so
    // `engineStartedAt` still holds its moment (only a claim clears it) — the gate that reads
    // "no engine ever ran" must not hide the refusal behind that.
    const card = facts({
      ...REFUSED,
      sourceState: 'UNBOUND',
      sourceRefusalCode: null,
      sourceRefusalDetail: null,
      sourceRef: null,
      numTurns: 1,
      engineStartedAt: '2026-12-19T10:00:00.000Z',
      error: CHECKOUT_ERROR,
    });
    expect(card.cause).toBe('SOURCE_REFUSED');
    expect(card.detail).toContain('No space left on device');
    expect(card.why).toContain('could not create or restore');
  });

  it('classifies an old runner’s WORKTREE_REQUIRED on UNBOUND as the checkout failure it is', () => {
    // A Legacy session has no isolation gate to trip (its path degrades to shared instead), so
    // this code in its error line is only ever an older runner spelling CHECKOUT_FAILED — the
    // advice is the checkout fix, never "enable isolation".
    const card = facts({
      ...REFUSED,
      sourceState: 'UNBOUND',
      sourceRefusalCode: null,
      sourceRefusalDetail: null,
      sourceRef: null,
      error: 'WORKTREE_REQUIRED: `git worktree add` failed: fatal: already exists',
    });
    expect(card.cause).toBe('SOURCE_REFUSED');
    expect(card.subject).toBe('WORKTREE_REQUIRED');
    expect(card.why).toContain('could not create or restore');
    expect(card.next).toBe(dispatchRefusalNextStep({ fixAction: 'FIX_RUNNER_CHECKOUT', ref: null }));
    expect(card.next).not.toContain('isolation');
  });

  it('keeps WORKTREE_REQUIRED’s own pairing on a resolved SOURCE', () => {
    const card = facts({
      ...REFUSED,
      sourceState: 'PINNED',
      sourceRefusalCode: null,
      sourceRefusalDetail: null,
      sourceRef: REF,
      error: 'WORKTREE_REQUIRED: the session has no branch to isolate on, and a pinned run may not run in the workDir itself',
    });
    expect(card.cause).toBe('SOURCE_REFUSED');
    expect(card.next).toBe(dispatchRefusalNextStep({ fixAction: 'ENABLE_ISOLATION', ref: REF }));
  });
});
