import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createTranslator, type t as englishT } from '@orbit/shared';
import { messages } from '@orbit/shared/i18n/zh-Hans';
import { describe, expect, it } from 'vitest';
import {
  INLINE_LANDING_COPY,
  OWNER_REVIEW_LANDING_COPY,
  LANDING_POLICY_SETTINGS_COPY,
  START_LANDING_POLICY_COPY,
  compactLandingCopy,
  inlineLandingCopy,
  landingPolicyChangeCopy,
  landingPolicySettingsCopy,
  ownerReviewLandingCopy,
  startLandingPolicyCopy,
} from './landingPolicy';

const repoRoot = resolve(__dirname, '../../../..');
const swiftPolicyPath = resolve(repoRoot, 'src/macos/OrbitKit/Sources/OrbitKit/App/LandingPolicyCopy.swift');
const kotlinPolicyPaths = [
  'src/android/core/src/main/kotlin/io/orbitd/android/core/landing/LandingPolicyModels.kt',
  // The start card draws its policy rows' names itself.
  'src/android/app/src/main/kotlin/io/orbitd/android/projects/StartLandingPolicy.kt',
];

const swiftSource = readFileSync(swiftPolicyPath, 'utf8');
const kotlinSource = kotlinPolicyPaths.map((path) => readFileSync(resolve(repoRoot, path), 'utf8')).join('\n');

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

/** Draws a copy table as its catalog keys instead of its words. */
const keyOf = ((key: string) => key) as typeof englishT;
const zh = createTranslator('zh-Hans', messages).t;
const zhWords = zh as (key: string) => string;

/** Every fixed entry of a web copy table is one catalog key, drawn under the same key by OrbitKit and Android. */
function expectSharedKeys(entries: Array<[string, string]>): void {
  expect(entries.length).toBeGreaterThan(0);
  for (const [label, key] of entries) {
    const [, namespace, name] = /^(projects|common|sessions|settings)\.([a-z][A-Za-z0-9]*)$/.exec(key) ?? [];
    expect(name, `${label} is not one catalog key: ${key}`).toBeTruthy();
    const table = namespace[0].toUpperCase() + namespace.slice(1);
    const swift = table === 'Projects' ? '(?:PK|OrbitL10n\\.Projects)' : `OrbitL10n\\.${table}`;
    expect(swiftSource, `OrbitKit does not draw ${label} (${key})`).toMatch(new RegExp(`\\b${swift}\\.${name}\\b`));
    expect(kotlinSource, `Android does not draw ${label} (${key})`).toMatch(new RegExp(`\\b${table}\\.${name}\\b`));
  }
}

describe('3-client Agent-First Landing copy parity (Web -> Swift -> Kotlin)', () => {
  it('locks every LANDING_POLICY_SETTINGS_COPY key across Web, OrbitKit, and Android', () => {
    expectSharedKeys(collectStringValues(landingPolicySettingsCopy(keyOf), 'LANDING_POLICY_SETTINGS_COPY'));
    expect(LANDING_POLICY_SETTINGS_COPY.INTO_BRANCH('main')).toBe('Into main');
    expect(LANDING_POLICY_SETTINGS_COPY.HARD_GUARDRAILS_COUNT(1)).toBe('1 guardrail');
    expect(LANDING_POLICY_SETTINGS_COPY.HARD_GUARDRAILS_COUNT(3)).toBe('3 guardrails');
  });

  it('locks every START_LANDING_POLICY_COPY key across Web, OrbitKit, and Android', () => {
    expectSharedKeys(collectStringValues(startLandingPolicyCopy(keyOf), 'START_LANDING_POLICY_COPY'));
    expect(START_LANDING_POLICY_COPY.INTO_BRANCH('main')).toBe('Into main');
    expect(START_LANDING_POLICY_COPY.GROUNDED_IN_WIKI(1)).toBe('Grounded in 1 verified Repo Wiki guide');
    expect(START_LANDING_POLICY_COPY.GROUNDED_IN_WIKI(4)).toBe('Grounded in 4 verified Repo Wiki guides');
  });

  it('locks every LANDING_POLICY_CHANGE_COPY key across Web, OrbitKit, and Android', () => {
    expectSharedKeys(collectStringValues(landingPolicyChangeCopy(keyOf), 'LANDING_POLICY_CHANGE_COPY'));
  });

  it('locks every INLINE_LANDING_COPY key across Web, OrbitKit, and Android', () => {
    // The tool's own name is an identifier, the same in every language.
    const { TOOL_LABEL, ...drawn } = inlineLandingCopy(keyOf);
    expect(swiftSource).toContain(`"${TOOL_LABEL}"`);
    expect(kotlinSource).toContain(`"${TOOL_LABEL}"`);
    expectSharedKeys(collectStringValues(drawn, 'INLINE_LANDING_COPY'));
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

  it('locks the shared no-result and decision keys across Web, OrbitKit, and Android', () => {
    const shared: Array<keyof typeof OWNER_REVIEW_LANDING_COPY> = [
      'NO_RESULT',
      'NO_RESULT_YET',
      'NO_RESULT_COORDINATOR_HANDLES',
      'VERIFIER_NOTE',
      'NEEDS_A_DECISION',
    ];
    const keys = ownerReviewLandingCopy(keyOf);
    expectSharedKeys(shared.map((name) => [`OWNER_REVIEW_LANDING_COPY.${name}`, keys[name] as string]));
    expect(OWNER_REVIEW_LANDING_COPY.NO_RESULT).toBe('No result');
  });

  it('locks the owner-review card keys across Web, OrbitKit, and Android', () => {
    expectSharedKeys([
      ...collectStringValues(ownerReviewLandingCopy(keyOf), 'OWNER_REVIEW_LANDING_COPY'),
      ...collectStringValues(compactLandingCopy(keyOf), 'COMPACT_LANDING_COPY'),
    ]);
    expect(OWNER_REVIEW_LANDING_COPY.SHELL_CHECKS_PASSED(6)).toBe('6 shell checks passed');
    expect(OWNER_REVIEW_LANDING_COPY.ONE_QUESTION_BEFORE_LANDING('main')).toBe('One question before landing into main');
    expect(OWNER_REVIEW_LANDING_COPY.APPLIES_TO_TREE('01e76c4')).toBe('Applies to tree 01e76c4 only');
    expect(OWNER_REVIEW_LANDING_COPY.DECLINE_LEAD('main')).toBe('Nothing is pushed to main. The coordinator is told your reason.');
    expect(OWNER_REVIEW_LANDING_COPY.TREE_NOTHING_PUSHED('01e76c4', 'main')).toBe('tree 01e76c4 · nothing pushed to main');
    for (const fn of ['shellChecksPassed', 'oneQuestionBeforeLanding', 'appliesToTree', 'declineLead', 'treeNothingPushed']) {
      expect(swiftSource, `OrbitKit missing OwnerReviewLandingCopy.${fn}`).toContain(`static func ${fn}(`);
    }
  });

  it('draws each table in Chinese under the same keys', () => {
    for (const [name, table] of Object.entries({
      landingPolicySettingsCopy, startLandingPolicyCopy, landingPolicyChangeCopy, inlineLandingCopy,
      ownerReviewLandingCopy, compactLandingCopy,
    })) {
      const keys = collectStringValues(table(keyOf));
      const words = new Map(collectStringValues(table(zh)));
      for (const [label, key] of keys) expect(words.get(label), `${name}.${label}`).toBe(key.includes('.') ? zhWords(key) : key);
      expect([...words.values()].some((word) => /[\u4e00-\u9fff]/.test(word)), name).toBe(true);
    }
    expect(landingPolicySettingsCopy(zh).INTO_BRANCH('main')).toBe(zh('projects.landingIntoBranch', { branch: 'main' }));
    const zhInline = inlineLandingCopy(zh);
    expect(zhInline.QUEUED_TO_LAND_POS(2)).toBe(zh('projects.landingCardQueuedToLandPos', { position: '2' }));
    expect(zhInline.QUEUED_TO_LAND_POS(1, true)).toBe(zh('projects.landingCardQueuedToLandPriorityPos', { position: '1' }));
    expect(zhInline.APPROVED_QUEUED_POS(3)).toBe(zh('projects.landingCardApprovedQueuedPos', { position: '3' }));
    expect(zhInline.FAST_CARRIED_ONTO('main', '1111111', '2222222')).toBe(
      zh('projects.landingCardFastCarriedOntoRebased', { branch: 'main', from: '1111111', to: '2222222' }),
    );
    expect(zhInline.FAST_CARRIED_STEP_DETAIL('1111111')).toBe(
      zh('projects.landingCardFastCarriedStepDetail', { sha: '1111111' }),
    );
    expect(zhInline.APPROVAL_CARRIED('abcdef12')).toBe(
      zh('projects.landingCardApprovalCarriedDigest', { digest: 'abcdef12' }),
    );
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
