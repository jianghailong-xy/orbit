import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AgentProvider, PermissionMode, RunStatus, derivePermissionSemantics } from '@orbit/shared';
import { factsOfWord } from './session-legacy-words.fixture';
import { withSessionCapabilities } from './session-state';
import { reportsCodexSandboxUnavailable } from '../runner-api/codex-sandbox-report';

/**
 * Codex Auto on an Orbit Cloud runner whose sandbox probe failed runs with Codex's own sandbox off
 * (runner-go codex_cloud_sandbox.go). The runner's notice reports it and the session row keeps it as
 * codexSandboxUnavailable, but the Cloud runner's container is the sandbox there, so the session's
 * permissionSemantics read exactly as anywhere else: no "sandbox off" (owner, 2026-12-01).
 */

const NOW = new Date('2026-11-23T12:00:00.000Z');

function session(provider: string, permissionMode: string, codexSandboxUnavailable?: boolean) {
  return {
    ...factsOfWord(RunStatus.RUNNING),
    status: RunStatus.RUNNING,
    endReason: null,
    completedAt: null,
    archivedAt: null,
    deletedAt: null,
    finishedAt: null,
    cancelRequestedAt: null,
    startedAt: NOW,
    numTurns: 1,
    runtimeSessionId: 'runtime-1',
    assignedRunnerId: 'runner-1',
    assignedRunner: { id: 'runner-1', status: 'ONLINE', lastHeartbeatAt: NOW },
    provider,
    providerBuiltin: true,
    permissionMode,
    ...(codexSandboxUnavailable === undefined ? {} : { codexSandboxUnavailable }),
  };
}

const MODES = [
  PermissionMode.DEFAULT,
  PermissionMode.ACCEPT_EDITS,
  PermissionMode.PLAN,
  PermissionMode.AUTO,
  PermissionMode.DONT_ASK,
  PermissionMode.BYPASS,
];

test('every engine and mode, Codex Auto included, keeps its semantics, reported or not', () => {
  for (const provider of Object.values(AgentProvider)) {
    for (const mode of MODES) {
      const before = derivePermissionSemantics(provider, mode);
      for (const flag of [undefined, false, true]) {
        assert.deepEqual(
          withSessionCapabilities(session(provider, mode, flag), NOW.getTime()).permissionSemantics,
          before,
          `${provider} ${mode} reported=${String(flag)}`,
        );
      }
    }
  }
});

test('the ingest reads the report off the runner’s sandbox notice, and nothing else', () => {
  const notice = {
    sandboxUnavailable: true,
    noticeKind: 'codex-sandbox-unavailable',
    provider: 'codex',
    notice: "Codex's own sandbox cannot start on Orbit Cloud, so it is off: your Cloud runner's container isolates its commands instead.",
  };
  assert.equal(reportsCodexSandboxUnavailable([{ type: 'system', payload: notice }]), true);
  // The notice as a runner before this report sent it, any other system event, and a non-system event.
  const { sandboxUnavailable: _omit, ...older } = notice;
  assert.equal(reportsCodexSandboxUnavailable([{ type: 'system', payload: older }]), false);
  assert.equal(reportsCodexSandboxUnavailable([{ type: 'system', payload: { subtype: 'init' } }]), false);
  assert.equal(reportsCodexSandboxUnavailable([{ type: 'assistant', payload: { sandboxUnavailable: true } }]), false);
  assert.equal(reportsCodexSandboxUnavailable([]), false);
});
