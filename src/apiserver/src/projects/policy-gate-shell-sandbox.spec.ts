import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { BadRequestException } from '@nestjs/common';
import type { ProjectLandingPolicyDto } from '@orbit/shared';
import { attributeCandidateFailure } from './landing-fix-handoff';
import {
  POLICY_GATE_ATTEMPT_BUDGET,
  customSandboxImagesInPlan,
  enforceHardGuardrailsInPlan,
  renderPolicyGatePlanningPrompt,
  sameShellStepPlacement,
  validateShellStepSandbox,
  validateSubmittedInspectionPlan,
  type PolicyGateContextBundle,
} from './policy-gate';

/** A sandboxed `SHELL` step (docs/design/agent-first-landing.md §6.4.1): the plan contract and its pure rules. */

function plan(steps: unknown[]): unknown {
  return {
    riskLevel: 'LOW',
    rationale: 'Small change.',
    staticDiffFindings: [],
    wikiSourcesUsed: [],
    stages: [{ stageIndex: 0, steps }],
    explicitlySkipped: [],
  };
}

const shell = (extra: Record<string, unknown> = {}) => ({
  kind: 'SHELL',
  id: 'unit',
  name: 'Unit suite',
  command: 'npm test',
  why: 'The diff touches code.',
  ...extra,
});

const refusal = (fn: () => unknown, pattern: RegExp) =>
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof BadRequestException);
    assert.match(JSON.stringify(err.getResponse()), pattern);
    return true;
  });

describe('SHELL step sandbox: the plan contract', () => {
  test('a step without sandbox runs on the host, as before', () => {
    const parsed = validateSubmittedInspectionPlan(plan([shell()]));
    const step = parsed.stages[0].steps[0];
    assert.equal(step.kind, 'SHELL');
    assert.equal('sandbox' in step, false);
  });

  test('{} is the default image and size; image and cpu are kept', () => {
    const parsed = validateSubmittedInspectionPlan(plan([
      shell({ id: 'a', sandbox: {} }),
      shell({ id: 'b', sandbox: { image: 'ghcr.io/acme/android-sdk:36', cpu: 2.5 } }),
    ]));
    const [a, b] = parsed.stages[0].steps;
    assert.deepEqual(a.kind === 'SHELL' && a.sandbox, {});
    assert.deepEqual(b.kind === 'SHELL' && b.sandbox, { image: 'ghcr.io/acme/android-sdk:36', cpu: 2.5 });
  });

  test('anything else in sandbox is refused, so no field looks honoured that is not', () => {
    refusal(() => validateShellStepSandbox({ treeMode: 'mount' }, 'sandbox'), /accepts only kind, image, cpu and tree/);
    refusal(() => validateShellStepSandbox('yes', 'sandbox'), /must be an object/);
    refusal(() => validateShellStepSandbox([], 'sandbox'), /must be an object/);
  });

  test('cpu is 0.5 to 4 in steps of 0.5', () => {
    for (const cpu of [0, 0.25, 0.7, 4.5, 64, Number.NaN, '2']) {
      refusal(() => validateShellStepSandbox({ cpu }, 'sandbox'), /cpu must be 0.5 to 4/);
    }
    for (const cpu of [0.5, 1, 3.5, 4]) assert.deepEqual(validateShellStepSandbox({ cpu }, 'sandbox'), { cpu });
  });

  test('tree is "copy" or "mount"; copy, the default, is not written', () => {
    assert.deepEqual(validateShellStepSandbox({ tree: 'mount', cpu: 1 }, 'sandbox'), { tree: 'mount', cpu: 1 });
    assert.deepEqual(validateShellStepSandbox({ tree: 'copy' }, 'sandbox'), {});
    for (const tree of ['Mount', 'fuse', '', 1, null]) {
      refusal(() => validateShellStepSandbox({ tree }, 'sandbox'), /sandbox\.tree must be .*copy.* or .*mount/);
    }
    const parsed = validateSubmittedInspectionPlan(plan([shell({ sandbox: { tree: 'mount' } })]));
    const step = parsed.stages[0].steps[0];
    assert.deepEqual(step.kind === 'SHELL' && step.sandbox, { tree: 'mount' });
  });

  test('kind is linux, macos or windows; linux, the default, is not written, and the others take nothing else', () => {
    assert.deepEqual(validateShellStepSandbox({ kind: 'linux', cpu: 1 }, 'sandbox'), { cpu: 1 });
    assert.deepEqual(validateShellStepSandbox({ kind: 'macos' }, 'sandbox'), { kind: 'macos' });
    assert.deepEqual(validateShellStepSandbox({ kind: 'windows', tree: 'copy' }, 'sandbox'), { kind: 'windows' });
    for (const kind of ['android', 'MACOS', '', null, 1]) {
      refusal(() => validateShellStepSandbox({ kind }, 'sandbox'), /kind must be linux, macos or windows/);
    }
    for (const extra of [{ image: 'a:1' }, { cpu: 2 }, { tree: 'mount' }]) {
      refusal(() => validateShellStepSandbox({ kind: 'macos', ...extra }, 'sandbox'), /accepts no image, cpu or mount/);
    }
  });

  test('an image must parse as a reference', () => {
    refusal(() => validateShellStepSandbox({ image: 'Not An Image!' }, 'sandbox'), /sandbox\.image/);
    assert.deepEqual(validateShellStepSandbox({ image: '  ' }, 'sandbox'), {});
  });
});

describe('SHELL step sandbox: where a step runs is part of what it proves', () => {
  test('placement: host only matches host; sandboxes match on image and size', () => {
    assert.equal(sameShellStepPlacement(undefined, null), true);
    assert.equal(sameShellStepPlacement(undefined, {}), false);
    assert.equal(sameShellStepPlacement({}, undefined), false);
    assert.equal(sameShellStepPlacement({}, {}), true);
    assert.equal(sameShellStepPlacement({ image: 'a:1' }, { image: 'a:1' }), true);
    assert.equal(sameShellStepPlacement({ image: 'a:1' }, { image: 'a:2' }), false);
    assert.equal(sameShellStepPlacement({ cpu: 1 }, {}), false);
    assert.equal(sameShellStepPlacement({ kind: 'macos' }, {}), false);
    assert.equal(sameShellStepPlacement({ kind: 'macos' }, { kind: 'windows' }), false);
    assert.equal(sameShellStepPlacement({ kind: 'macos' }, { kind: 'macos' }), true);
    assert.equal(sameShellStepPlacement({ tree: 'mount' }, {}), false);
    assert.equal(sameShellStepPlacement({ tree: 'copy' }, {}), true);
    assert.equal(sameShellStepPlacement({ tree: 'mount' }, { tree: 'mount' }), true);
  });

  const policy: Pick<ProjectLandingPolicyDto, 'hardGuardrails' | 'legacyMergeCheckGuardrail'> = {
    hardGuardrails: [{ kind: 'SHELL', name: 'Unit suite', command: 'npm test' }],
    legacyMergeCheckGuardrail: null,
  };

  test('a hard guardrail is satisfied only on the host', () => {
    const onHost = validateSubmittedInspectionPlan(plan([shell()]));
    assert.deepEqual([...enforceHardGuardrailsInPlan(onHost, policy)], ['unit']);
    const inSandbox = validateSubmittedInspectionPlan(plan([shell({ sandbox: {} })]));
    assert.throws(() => enforceHardGuardrailsInPlan(inSandbox, policy), (err: unknown) => {
      assert.ok(err instanceof BadRequestException);
      assert.equal((err.getResponse() as { code?: string }).code, 'HARD_GUARDRAIL_MISSING');
      return true;
    });
  });

  test('a custom image is listed for the owner; the default image is not', () => {
    const parsed = validateSubmittedInspectionPlan(plan([
      shell({ id: 'a', sandbox: {} }),
      shell({ id: 'b', name: 'Gradle', sandbox: { image: 'ghcr.io/acme/android-sdk:36' } }),
    ]));
    assert.deepEqual(customSandboxImagesInPlan(parsed), [{ stepName: 'Gradle', image: 'ghcr.io/acme/android-sdk:36' }]);
  });

  test('a sandbox that never ran the command goes to the Coordinator, never the author', () => {
    const routed = attributeCandidateFailure({
      failureCode: 'STEP_SANDBOX_FAILED',
      sourceTaskIds: ['0190a0a0-0000-7000-8000-000000000001'],
      stepReceipts: [],
    });
    assert.deepEqual(routed, { attributedTaskId: null, failureMode: 'ERROR' });
  });
});

describe('SHELL step sandbox: the planning prompt', () => {
  const bundle = (
    shellSandbox: PolicyGateContextBundle['shellSandbox'],
    shellHost?: PolicyGateContextBundle['shellHost'],
  ): Omit<PolicyGateContextBundle, 'prompt'> => ({
    candidateId: 'cand-1',
    projectId: 'project-1',
    projectTitle: 'Landing',
    upstreamRef: 'refs/heads/main',
    policy: {
      id: 'policy-1',
      projectId: 'project-1',
      upstreamRef: 'refs/heads/main',
      pendingUpstreamRef: null,
      authority: 'AUTOMATIC',
      policyText: '',
      hardGuardrails: [],
      legacyMergeCheckGuardrail: null,
      policyRevision: 1,
      confirmedAt: null,
      confirmedByUserId: null,
      updatedAt: null,
    } as ProjectLandingPolicyDto,
    effectiveGuardrails: [],
    diff: { baseSha: 'a'.repeat(40), candidateCommitSha: 'b'.repeat(40), candidateTreeSha: 'c'.repeat(40), changedPaths: [] },
    tasks: [],
    trustedWikiEntries: [],
    unverifiedAgentNotes: [],
    priorReceipts: [],
    catchUp: null,
    shellSandbox,
    shellHost,
    attemptBudget: POLICY_GATE_ATTEMPT_BUDGET,
  });

  test('available: the tree, copy or mount, open network and owner review are said', () => {
    const prompt = renderPolicyGatePlanningPrompt(bundle({ available: true, kinds: ['LINUX', 'WINDOWS', 'ANDROID', 'MACOS'] }));
    assert.match(prompt, /## Where Steps Can Run/);
    assert.match(prompt, /only the candidate commit's tree: the project's dependencies and the host's caches are not there/);
    assert.match(prompt, /`"copy"` \(default\): the tree is copied to \/work .* at most 4 GiB/);
    assert.match(prompt, /`"mount"`: the runner's checkout of the candidate is served read-write at \/mnt\/worktree/);
    assert.match(prompt, /cannot be mapped into memory/);
    assert.match(prompt, /not an isolation boundary/);
    assert.match(prompt, /custom `image` puts the plan before the owner/);
  });

  test('available: what each place is, with no advice on which to choose', () => {
    const prompt = renderPolicyGatePlanningPrompt(bundle({ available: true, kinds: ['LINUX', 'WINDOWS', 'ANDROID', 'MACOS'] }));
    const section = prompt.split('## Where Steps Can Run')[1].split('\n## ')[0];
    assert.match(section, /available for this account/);
    assert.match(section, /default image has Go, Node\.js/);
    assert.match(section, /AGENT_CHECK step's verifier can create .*Linux; Windows 11.*; an Android emulator .*; macOS/);
    assert.match(section, /`sandbox: \{ "kind": "macos" \}`.* no Xcode, XCTest, iOS SDK or Simulator/);
    assert.match(section, /`sandbox: \{ "kind": "windows" \}`.* PowerShell 7 .*C:\\work/);
    assert.doesNotMatch(section, /use it when|keep the host|best for|hard guardrail/i);
  });

  test('available: only the kinds this account can have are named', () => {
    const prompt = renderPolicyGatePlanningPrompt(bundle({ available: true, kinds: ['LINUX'] }));
    assert.doesNotMatch(prompt, /macos|windows 11|android emulator|There too/i);
  });

  test('the host: its system and the tools its runner looked for, or nothing when it has not said', () => {
    const at = (host: PolicyGateContextBundle['shellHost']) =>
      renderPolicyGatePlanningPrompt(bundle({ available: true, kinds: ['LINUX'] }, host)).split('\n').find((l) => l.startsWith('- A SHELL step without'));
    assert.match(at({ os: 'linux', tools: { has: ['git', 'go'], lacks: ['swift', 'xcode', 'android-home'] } })!,
      /worktrees\. The host runs Linux\. Its login shell has: git, go\. It does not have: swift, Xcode, an Android SDK at ANDROID_HOME\.$/);
    assert.match(at({ os: 'darwin', tools: null })!, /worktrees\. The host runs macOS\.$/);
    assert.match(at(null)!, /worktrees\.$/);
  });

  test('unavailable: the reason, and not to use it', () => {
    const prompt = renderPolicyGatePlanningPrompt(bundle({ available: false, reason: 'SANDBOXES_TURNED_OFF: off' }));
    assert.match(prompt, /Sandboxes are unavailable for this account \(SANDBOXES_TURNED_OFF: off\)/);
    assert.doesNotMatch(prompt, /candidate commit's tree/);
    assert.doesNotMatch(prompt, /`"mount"`/);
  });

  test('not read: nothing is said', () => {
    assert.doesNotMatch(renderPolicyGatePlanningPrompt(bundle(null)), /Where Steps Can Run/);
  });
});
