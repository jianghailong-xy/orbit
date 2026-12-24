import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  COMPACT_LANDING_COPY,
  INLINE_LANDING_COPY,
  OWNER_REVIEW_LANDING_COPY,
  LANDING_POLICY_CHANGE_COPY,
  LANDING_POLICY_SETTINGS_COPY,
  START_LANDING_POLICY_COPY,
} from './landingPolicy';

const repoRoot = resolve(__dirname, '../../../..');
const swiftPolicyPath = resolve(repoRoot, 'src/macos/OrbitKit/Sources/OrbitKit/App/LandingPolicyCopy.swift');
const kotlinPolicyPath = resolve(
  repoRoot,
  'src/android/core/src/main/kotlin/io/orbitd/android/core/landing/LandingPolicyModels.kt',
);

const swiftSource = readFileSync(swiftPolicyPath, 'utf8').replace(/"\s*\+\s*"/g, '');
const kotlinSource = readFileSync(kotlinPolicyPath, 'utf8').replace(/"\s*\+\s*"/g, '');

function collectStringValues(obj: Record<string, unknown>, prefix = ''): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const [key, value] of Object.entries(obj)) {
    const label = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') {
      out.push([label, value]);
    } else if (value && typeof value === 'object') {
      out.push(...collectStringValues(value as Record<string, unknown>, label));
    }
  }
  return out;
}

describe('3-client Agent-First Landing copy parity (Web -> Swift -> Kotlin)', () => {
  it('locks every LANDING_POLICY_SETTINGS_COPY literal across Web, OrbitKit, and Android', () => {
    for (const [key, value] of collectStringValues(LANDING_POLICY_SETTINGS_COPY, 'LANDING_POLICY_SETTINGS_COPY')) {
      expect(swiftSource, `OrbitKit missing ${key} = "${value}"`).toContain(`"${value}"`);
      expect(kotlinSource, `Android missing ${key} = "${value}"`).toContain(`"${value}"`);
    }
    expect(LANDING_POLICY_SETTINGS_COPY.INTO_BRANCH('main')).toBe('Into main');
    expect(LANDING_POLICY_SETTINGS_COPY.HARD_GUARDRAILS_COUNT(1)).toBe('1 guardrail');
    expect(LANDING_POLICY_SETTINGS_COPY.HARD_GUARDRAILS_COUNT(3)).toBe('3 guardrails');
  });

  it('locks every START_LANDING_POLICY_COPY literal across Web, OrbitKit, and Android', () => {
    for (const [key, value] of collectStringValues(START_LANDING_POLICY_COPY, 'START_LANDING_POLICY_COPY')) {
      expect(swiftSource, `OrbitKit missing ${key} = "${value}"`).toContain(`"${value}"`);
      expect(kotlinSource, `Android missing ${key} = "${value}"`).toContain(`"${value}"`);
    }
    expect(START_LANDING_POLICY_COPY.INTO_BRANCH('main')).toBe('Into main');
    expect(START_LANDING_POLICY_COPY.GROUNDED_IN_WIKI(1)).toBe('Grounded in 1 verified Repo Wiki guide');
    expect(START_LANDING_POLICY_COPY.GROUNDED_IN_WIKI(4)).toBe('Grounded in 4 verified Repo Wiki guides');
  });

  it('locks every LANDING_POLICY_CHANGE_COPY literal across Web, OrbitKit, and Android', () => {
    for (const [key, value] of collectStringValues(LANDING_POLICY_CHANGE_COPY, 'LANDING_POLICY_CHANGE_COPY')) {
      expect(swiftSource, `OrbitKit missing ${key} = "${value}"`).toContain(`"${value}"`);
      expect(kotlinSource, `Android missing ${key} = "${value}"`).toContain(`"${value}"`);
    }
  });

  it('locks every INLINE_LANDING_COPY literal across Web, OrbitKit, and Android', () => {
    for (const [key, value] of collectStringValues(INLINE_LANDING_COPY, 'INLINE_LANDING_COPY')) {
      expect(swiftSource, `OrbitKit missing ${key} = "${value}"`).toContain(`"${value}"`);
      expect(kotlinSource, `Android missing ${key} = "${value}"`).toContain(`"${value}"`);
    }
    expect(INLINE_LANDING_COPY.MERGE_INTO('main')).toBe('Merge into main');
    expect(INLINE_LANDING_COPY.LANDING_INTO('main', 3, true)).toBe('Landing into main · 3 tasks batched');
    expect(INLINE_LANDING_COPY.LANDED_INTO('main', 3, '8a4f2c1')).toBe('Landed into main · 8a4f2c1 · 3 tasks');
    expect(INLINE_LANDING_COPY.READY_TO_MERGE('main', 2)).toBe('Ready to merge into main · 2 tasks');
    expect(INLINE_LANDING_COPY.READY_FOR_APPROVAL('main')).toBe('Ready for your approval · main');
    expect(INLINE_LANDING_COPY.QUIET_FOR(15)).toBe('Quiet for 15m');
    expect(INLINE_LANDING_COPY.VERIFIED_TREE('8a4f2c1')).toBe('verified tree 8a4f2c1');
    expect(INLINE_LANDING_COPY.VERIFIED_EQUALS_LANDED('8a4f2c1', '8a4f2c1')).toBe(
      'verified tree 8a4f2c1 == landed tree 8a4f2c1',
    );
    expect(INLINE_LANDING_COPY.ALL_CHECKS_VERIFIED(3, '8a4f2c1')).toBe('All 3 checks verified on tree 8a4f2c1');
    expect(INLINE_LANDING_COPY.NOTHING_PUSHED('main')).toBe('nothing pushed to main');
    expect(INLINE_LANDING_COPY.QUEUED_TO_LAND_POS(2)).toBe('Queued to land (#2)');
    expect(INLINE_LANDING_COPY.QUEUED_TO_LAND_POS(1, true)).toBe('Queued to land (#1 · priority)');
    expect(INLINE_LANDING_COPY.APPROVED_QUEUED_POS(3)).toBe('Approved · Queued (#3)');
    expect(INLINE_LANDING_COPY.FAST_CARRIED_ONTO('main', '1111111', '2222222')).toBe(
      'Fast-carried onto main · rebased 1111111 → 2222222',
    );
    expect(INLINE_LANDING_COPY.FAST_CARRIED_STEP_DETAIL('1111111')).toBe('Carried from verified receipt on 1111111');
    expect(INLINE_LANDING_COPY.APPROVAL_CARRIED('abcdef12')).toBe('Owner approval carried · patch unchanged (abcdef12)');
  });

  it('locks the shared no-result and decision literals across Web, OrbitKit, and Android', () => {
    const shared: Array<keyof typeof OWNER_REVIEW_LANDING_COPY> = [
      'NO_RESULT',
      'NO_RESULT_YET',
      'NO_RESULT_COORDINATOR_HANDLES',
      'VERIFIER_NOTE',
      'NEEDS_A_DECISION',
    ];
    for (const key of shared) {
      const value = OWNER_REVIEW_LANDING_COPY[key];
      expect(swiftSource, `OrbitKit missing OWNER_REVIEW_LANDING_COPY.${key} = "${value}"`).toContain(`"${value}"`);
      expect(kotlinSource, `Android missing OWNER_REVIEW_LANDING_COPY.${key} = "${value}"`).toContain(`"${value}"`);
    }
  });

  it('locks the owner-review card literals across Web, OrbitKit, and Android', () => {
    for (const [key, value] of [
      ...collectStringValues(OWNER_REVIEW_LANDING_COPY, 'OWNER_REVIEW_LANDING_COPY'),
      ...collectStringValues(COMPACT_LANDING_COPY, 'COMPACT_LANDING_COPY'),
    ]) {
      expect(swiftSource, `OrbitKit missing ${key} = "${value}"`).toContain(`"${value}"`);
      expect(kotlinSource, `Android missing ${key} = "${value}"`).toContain(`"${value}"`);
    }
    expect(OWNER_REVIEW_LANDING_COPY.SHELL_CHECKS_PASSED(6)).toBe('6 shell checks passed');
    expect(OWNER_REVIEW_LANDING_COPY.ONE_QUESTION_BEFORE_LANDING('main')).toBe('One question before landing into main');
    expect(OWNER_REVIEW_LANDING_COPY.APPLIES_TO_TREE('01e76c4')).toBe('Applies to tree 01e76c4 only');
    expect(OWNER_REVIEW_LANDING_COPY.DECLINE_LEAD('main')).toBe('Nothing is pushed to main. The coordinator is told your reason.');
    expect(OWNER_REVIEW_LANDING_COPY.TREE_NOTHING_PUSHED('01e76c4', 'main')).toBe('tree 01e76c4 · nothing pushed to main');
    for (const fn of ['shellChecksPassed', 'oneQuestionBeforeLanding', 'appliesToTree', 'declineLead', 'treeNothingPushed']) {
      expect(swiftSource, `OrbitKit missing OwnerReviewLandingCopy.${fn}`).toContain(`static func ${fn}(`);
    }
  });

  it('prunes dead v1 landing-check UI files and copy constants across Web, Apple, and Android', () => {
    const prunedFiles = [
      'src/web/src/components/ProjectLandingChanges.tsx',
      'src/web/src/components/TaskLandingExempt.tsx',
      'src/macos/OrbitApp/Sources/OrbitApp/Views/LandingMeasuredViews.swift',
      'src/android/app/src/main/kotlin/io/orbitd/android/projects/LandingMeasured.kt',
    ];
    for (const rel of prunedFiles) {
      expect(existsSync(resolve(repoRoot, rel)), `Dead v1 file should be deleted: ${rel}`).toBe(false);
    }

    const landingCheckSrc = readFileSync(resolve(repoRoot, 'src/web/src/lib/landingCheck.ts'), 'utf8');
    for (const dead of ['LANDING_MODE_COPY', 'LANDING_CHECK_ORIGIN_COPY', 'CHANGES_COPY', 'TASK_EXEMPT_COPY']) {
      expect(landingCheckSrc).not.toContain(dead);
    }

    const projectStartSrc = readFileSync(resolve(repoRoot, 'src/web/src/lib/projectStart.ts'), 'utf8');
    for (const dead of ['RUN_ESCALATE_AFTER', 'RUN_ESCALATE_HINT', 'RUN_MERGE_CHECK_TIMEOUT', 'RUN_LANDING_CHECK_NOT_USED']) {
      expect(projectStartSrc).not.toContain(dead);
    }
  });
});
