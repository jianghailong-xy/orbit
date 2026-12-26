import { describe, expect, it } from 'vitest';
import { t as en } from './i18n/generated/en';
import { t as zh } from './i18n/generated/zh-Hans';
import { ownerRequestDisplayTitle } from './ownerRequestDisplayTitle';
import { settingsChangeTitle } from './settingsTiers';
import { gitIdentityTitle } from './ownerRequestGitIdentity';
import { projectReopenTitle } from './ownerRequestProjectReopen';
import { landingPolicyChangeTitle } from './ownerRequestLandingPolicy';

describe('ownerRequestDisplayTitle', () => {
  it('derives localized titles for all 6 system OwnerRequest kinds in en and zh-Hans', () => {
    const cases = [
      {
        source: {
          kind: 'SETTINGS_CHANGE',
          title: settingsChangeTitle(1),
          payload: { changes: [{ key: 'theme', from: 'system', to: 'dark', tier: 1 }] },
        },
        en: 'Change 1 setting?',
        zh: '更改 1 项设置？',
      },
      {
        source: {
          kind: 'SETTINGS_CHANGE',
          title: settingsChangeTitle(3),
          payload: {
            changes: [
              { key: 'theme', from: 'system', to: 'dark', tier: 1 },
              { key: 'uiLanguage', from: 'system', to: 'zh-Hans', tier: 1 },
              { key: 'recaps', from: true, to: false, tier: 1 },
            ],
          },
        },
        en: 'Change 3 settings?',
        zh: '更改 3 项设置？',
      },
      {
        source: {
          kind: 'BROWSER_SIGN_IN',
          title: 'Sign in to github.com',
          browserSite: 'github.com',
        },
        en: 'Sign in to github.com',
        zh: '登录 github.com',
      },
      {
        source: {
          kind: 'WIKI_CREATE',
          title: 'Create a wiki for lfs-builder?',
          repoUrlNorm: 'github.com/acme/lfs-builder',
        },
        en: 'Create a wiki for lfs-builder?',
        zh: '要为 lfs-builder 创建 Wiki 吗？',
      },
      {
        source: {
          kind: 'GIT_IDENTITY',
          title: gitIdentityTitle('build-box', '/root/orbit'),
          payload: { runnerId: 'r1', runnerName: 'build-box', root: '/root/orbit', workspaceId: 'w1', paused: [] },
        },
        en: 'Git on build-box needs a name and email for orbit',
        zh: 'build-box 上的 Git 需要为 orbit 设置姓名和邮箱',
      },
      {
        source: {
          kind: 'PROJECT_REOPEN',
          title: projectReopenTitle('Language switching'),
          payload: { projectId: 'p1', projectTitle: 'Language switching', statusAtAsk: 'DONE', settledAt: '2026-12-21T00:00:00Z', plannedWork: 'fix', askers: [] },
        },
        en: 'Reopen project “Language switching”?',
        zh: '要重新打开项目“Language switching”吗？',
      },
      {
        source: {
          kind: 'LANDING_POLICY_CHANGE',
          title: landingPolicyChangeTitle('Language switching'),
          payload: { projectId: 'p1', projectTitle: 'Language switching', basePolicyRevision: 1, previousPolicyText: '', proposedPolicyText: 'allow', reason: 'update' },
        },
        en: 'Update landing policy for “Language switching”?',
        zh: '要更新“Language switching”的合入策略吗？',
      },
    ];

    for (const c of cases) {
      expect(ownerRequestDisplayTitle(c.source, en)).toBe(c.en);
      expect(ownerRequestDisplayTitle(c.source, zh)).toBe(c.zh);
    }
  });

  it('falls back to parsing historical canonical English titles for PROJECT_REOPEN and LANDING_POLICY_CHANGE without payload.projectTitle', () => {
    expect(
      ownerRequestDisplayTitle(
        { kind: 'PROJECT_REOPEN', title: 'Reopen project “Legacy”?', payload: { projectId: 'p1' } },
        zh,
      ),
    ).toBe('要重新打开项目“Legacy”吗？');
    expect(
      ownerRequestDisplayTitle(
        { kind: 'LANDING_POLICY_CHANGE', title: 'Update landing policy for “Legacy”?', payload: { projectId: 'p1' } },
        zh,
      ),
    ).toBe('要更新“Legacy”的合入策略吗？');
  });

  it('preserves stored title for agent-authored kinds or missing payload fields', () => {
    expect(ownerRequestDisplayTitle({ kind: 'DECISION', title: 'Pick database' }, zh)).toBe('Pick database');
    expect(ownerRequestDisplayTitle({ kind: 'SECRET', title: 'Provide API key' }, zh)).toBe('Provide API key');
    expect(ownerRequestDisplayTitle({ kind: 'GIT_IDENTITY', title: 'Fallback title', payload: {} }, zh)).toBe('Fallback title');
  });
});
