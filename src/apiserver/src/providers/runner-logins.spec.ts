import assert from 'node:assert/strict';
import { test } from 'node:test';

import { AgentProvider, NO_TEAM_KEY, noTeamKeyText, t as englishT } from '@orbit/shared';
import { isHoldNotice, isNoTeamKeyNotice } from '../queue/hold-notice';
import {
  isTheirLogin, loginsFor, machineLoginClaimFields, NO_LOGIN_HERE_ERROR_LIKE, NO_TEAM_KEY_ERROR_LIKE, noLoginHere,
  noLoginRefusal, onKeyBesideOthers, onLoginBesideOthers, withoutOthersCredentials,
} from './runner-logins';

/** A runner whose logins are not all the requester's, as `loginsFor` reads it for a member of its team. */
const TEAMS = { noLoginFor: { claude: 'Not signed in' } };

// Each of these was measured with made-up credentials in the environment of the CLI (Claude Code 2.1.357, Codex 0.180.0, Kimi
// Code 2.11.0, Grok 2.0.13, Antigravity 1.6.3, OpenCode 2.6.4): set, the CLI spends it or sends it; empty, it does neither.
const TAKEN: Partial<Record<AgentProvider, string[]>> = {
  claude: [
    'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_CUSTOM_HEADERS', 'ANTHROPIC_FEDERATION_RULE_ID', 'ANTHROPIC_PROFILE',
    'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_ANTHROPIC_AWS', 'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD', 'CLAUDE_CODE_USE_BEDROCK',
    'CLAUDE_CODE_USE_FOUNDRY', 'CLAUDE_CODE_USE_MANTLE', 'CLAUDE_CODE_USE_VERTEX',
  ],
  codex: ['CODEX_ACCESS_TOKEN'],
  antigravity: ['AGY_ADC_AUTH', 'AGY_LLM_GATEWAY_URL'],
  kimi: ['KIMI_CODE_CUSTOM_HEADERS', 'KIMI_MODEL_API_KEY', 'KIMI_MODEL_NAME'],
  grok: [
    'GROK_AUTH_PATH', 'GROK_AUTH_PROVIDER_ACCESS_TOKEN', 'GROK_AUTH_PROVIDER_COMMAND', 'GROK_CODE_XAI_API_KEY', 'GROK_DEPLOYMENT_KEY',
    'XAI_API_KEY',
  ],
};

test("an engine is kept from the credentials in the environment of a machine whose logins are not all the requester's", () => {
  for (const engine of Object.values(AgentProvider)) {
    const names = TAKEN[engine] ?? [];
    const hidden = Object.fromEntries(names.map((name) => [name, '']));
    assert.deepEqual({ ...withoutOthersCredentials(null, engine, TEAMS) }, hidden, engine);
    // What the workspace or the session sets is the team's to spend, and is kept.
    const [first = 'NODE_ENV'] = names.filter((name) => name !== 'GROK_AUTH_PATH');
    const typed = { [first]: 'typed', FOO: 'bar' };
    assert.deepEqual(withoutOthersCredentials(typed, engine, TEAMS), { ...hidden, ...typed }, engine);
    // On a runner of the requester's own nothing is.
    assert.deepEqual(withoutOthersCredentials(typed, engine, { noLoginFor: null }), typed, engine);
    assert.equal(withoutOthersCredentials(null, engine, undefined), null, engine);
  }
  const membersOwn = { noLoginFor: { opencode: 'Not signed in' } };
  assert.deepEqual(withoutOthersCredentials(null, AgentProvider.OPENCODE, membersOwn), { OPENCODE_API_KEY: '' }, "a member's own runner, set up by them");
});

test("Claude Code on a cloud's models there is told to report nothing, unless the workspace says otherwise", () => {
  const given = { CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '1' };
  const reports = (env: Record<string, string>) => onKeyBesideOthers(env, AgentProvider.CLAUDE, TEAMS);
  assert.deepEqual(reports({ CLAUDE_CODE_USE_VERTEX: '1' }), { CLAUDE_CODE_USE_VERTEX: '1', DISABLE_TELEMETRY: '1', ...given });
  assert.deepEqual(reports({ CLAUDE_CODE_USE_VERTEX: '1', DISABLE_TELEMETRY: '' }), { CLAUDE_CODE_USE_VERTEX: '1', DISABLE_TELEMETRY: '', ...given });
  assert.deepEqual(reports({ CLAUDE_CODE_USE_VERTEX: '' }), { CLAUDE_CODE_USE_VERTEX: '', ...given });
});

test("Claude Code is told of the key or the folder it runs on there, and nothing on a runner of the requester's own", () => {
  const env = { CLAUDE_CONFIG_DIR: '/a' };
  const { CLAUDE, CODEX } = AgentProvider;
  assert.deepEqual(onLoginBesideOthers(env, CLAUDE, '/a', TEAMS), { ...env, ANTHROPIC_CONFIG_DIR: '/a' });
  for (const [engine, runner] of [[CLAUDE, { noLoginFor: null }], [CLAUDE, undefined], [CODEX, TEAMS]] as const) {
    assert.deepEqual(onLoginBesideOthers(env, engine, '/a', runner), env, engine);
    assert.deepEqual(onKeyBesideOthers(env, engine, runner), env, engine);
  }
});

test('a place to look for a login is not taken from the workspace there', () => {
  const places = {
    CLAUDE_CONFIG_DIR: '/a', ANTHROPIC_CONFIG_DIR: '/a', CODEX_HOME: '/a', KIMI_CODE_HOME: '/a', GROK_HOME: '/a', GROK_AUTH_PATH: '/a/auth.json',
    ORBIT_ANTIGRAVITY_GOOGLE_DIR: '/a', ORBIT_CURSOR_ACCOUNT_DIR: '/a',
  };
  assert.deepEqual(withoutOthersCredentials({ ...places, FOO: 'bar' }, AgentProvider.CODEX, TEAMS), { CODEX_ACCESS_TOKEN: '', FOO: 'bar' });
  assert.equal(withoutOthersCredentials(places, AgentProvider.GROK, TEAMS)?.GROK_AUTH_PATH, '', 'and the machine names none either');
  assert.deepEqual(withoutOthersCredentials(places, AgentProvider.CODEX, { noLoginFor: null }), places);
});

// As every server before the catalogue wrote them, and as rows still store them.
const RULE = 'on this runner. A session runs only on a login of the member who asked for it';
const STORED = {
  'sessions.noLoginHereNotTheirs': `Not signed in to Claude Code ${RULE}, never on another member's. It starts once they sign in on the runner's page, or with one of the team's keys.`,
  'sessions.noLoginHereNobodyAsked': `Not signed in to Claude Code ${RULE}, and nobody asked for this one. It starts with one of the team's keys.`,
  'sessions.noLoginHereMembersOwn': `Not signed in to Claude Code ${RULE}, and this runner is another member's own. It starts with one of the team's keys, or on another machine.`,
};

test('the sentence a session waits with for a sign-in is still matched where it is stored', () => {
  // The value the database is asked with (holdNoticeSql): changed, the rows stored under the old one would never be cleared.
  assert.equal(NO_LOGIN_HERE_ERROR_LIKE, `Not signed in to % ${RULE}, %`);
  for (const [key, sentence] of Object.entries(STORED)) {
    assert.equal(isHoldNotice(sentence), true, sentence);
    // What is written now is the catalogue's English, which is the same sentence.
    assert.equal(englishT(key as 'sessions.noLoginHereNotTheirs', { engine: 'Claude Code' }), sentence);
    // A refusal carries the key and what it names, so that a client says it in the reader's language.
    assert.deepEqual(noLoginRefusal(sentence).getResponse(), {
      code: 'NO_LOGIN_HERE', message: sentence, errorKey: key, errorParams: { engine: 'Claude Code' },
    });
  }
  assert.equal(isHoldNotice('Not signed in to Claude Code'), false);
});

test('Team Cloud Machine ignores every member login even when present and produces the coded NO_TEAM_KEY wait sentence', () => {
  const runner = {
    ownerId: 'team-1',
    owner: { name: 'Acme' },
    managedRunner: { teamShared: true },
    engines: [
      {
        engine: 'codex',
        installed: true,
        auth: 'yes',
        accounts: [
          { id: 'default', home: '/root/.codex', auth: 'yes' },
          { id: 'slot-alice', home: '/srv/.orbit/codex/slot-alice', auth: 'yes' },
        ],
      },
      { engine: 'opencode', installed: true, auth: 'yes' },
    ],
    defaultRemoved: [],
    logins: [{ engine: 'codex', slot: 'slot-alice', userId: 'alice' }],
  };
  assert.equal(isTheirLogin(runner, 'alice', 'codex', 'slot-alice'), false);
  const view = loginsFor(runner, { ownerId: 'team-1', requestedById: 'alice' });
  const codex = view.engines?.find((e) => e.engine === 'codex');
  assert.equal(codex?.auth, 'no');
  assert.equal(codex?.accounts, undefined);
  assert.deepEqual(machineLoginClaimFields(view), { noMachineLogin: true, noMachineSetup: true });
  const expected = "Team Cloud Machine uses only the team's keys, and Acme has none for Codex.";
  assert.equal(noTeamKeyText('Acme', 'Codex'), expected);
  assert.equal(noLoginHere('codex', view, { env: null }), expected);
  assert.equal(NO_TEAM_KEY_ERROR_LIKE, "Team Cloud Machine uses only the team's keys, and % has none for %.");
  assert.equal(isHoldNotice(expected), true);
  assert.equal(isNoTeamKeyNotice(expected), true);
  assert.deepEqual(noLoginRefusal(expected).getResponse(), {
    code: NO_TEAM_KEY,
    message: expected,
    errorKey: 'sessions.noTeamKey',
    errorParams: { team: 'Acme', engine: 'Codex' },
  });
});
