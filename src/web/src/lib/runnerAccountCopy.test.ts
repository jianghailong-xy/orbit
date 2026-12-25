import { describe, expect, it } from 'vitest';
import { loadUiTranslator } from './uiLanguage';
import * as copy from './runnerAccountCopy';

describe('runnerAccountCopy', () => {
  it('says what removing Default from Orbit, and bringing it back, come to', () => {
    expect(copy.runnerAccountRemoveTitle('Default')).toBe('Remove Default?');
    expect(copy.runnerDefaultRemoveDetail('wikova', 'Codex')).toBe(
      'Orbit stops using it on wikova. Its sign-in stays on the machine, and Codex in a terminal there keeps ' +
        'working. Workspaces set to it run on Automatic.',
    );
    expect(copy.runnerAccountRemoveDetailAutomatic('wikova')).toBe(
      'Its sessions move to another account first, then its sign-in is deleted from wikova. Workspaces set to this account run on Automatic.',
    );
    expect(copy.runnerAccountRemoveDetailLast('wikova', 'Default')).toBe(
      'Its sign-in is deleted from wikova. Without it, Orbit uses Default there again, and workspaces set to ' +
        'this account run on it.',
    );
    expect(copy.runnerDefaultRemovedLine('Default', '~/.codex')).toBe('Default · ~/.codex isn’t used by Orbit');
    expect(copy.RUNNER_DEFAULT_USE_AGAIN).toBe('Use again');
    expect(copy.runnerDefaultUseAgainFailed('Default')).toBe('Couldn’t use Default again');
    expect(copy.ACCOUNT_SELECT_DEFAULT_REMOVED).toBe('removed from Orbit — sessions run on Automatic');
    expect(copy.ACCOUNT_SELECT_GONE_AUTOMATIC).toBe('not on this runner — sessions run on Automatic');
  });

  it('says what Set as default does, what it waits on, and what became of it', () => {
    expect(copy.RUNNER_ACCOUNT_SET_DEFAULT).toBe('Set as default');
    expect(copy.RUNNER_ACCOUNT_SET_DEFAULT_HINT).toBe('Moves this login into ~/.claude, so the terminal uses it too');
    expect(copy.RUNNER_ACCOUNT_SET_DEFAULT_OFFLINE).toBe('The runner is offline');
    expect(copy.RUNNER_ACCOUNT_SET_DEFAULT_UPDATE).toBe('Update the runner to set a default Claude Code account on it');
    expect(copy.RUNNER_ACCOUNT_SET_DEFAULT_BUSY).toBe('A default is already being set on this runner');
    expect(copy.runnerAccountSetDefaultTitle('Work')).toBe('Make Work the default?');
    expect(copy.runnerAccountSetDefaultDetail('Work', '~/.claude', 'Default', '~/.orbit/claude-accounts/3fa91c2e', 'wikova')).toBe(
      'Work’s login moves to ~/.claude, and Default’s to ~/.orbit/claude-accounts/3fa91c2e. Claude Code in a terminal on ' +
        'wikova uses Work from then on — restart any that are open. Sessions stay on their accounts, and a turn in ' +
        'progress finishes first. Workspaces keep their account.',
    );
    expect(copy.RUNNER_ACCOUNT_SET_DEFAULT_CONFIRM).toBe('Make default');
    expect(copy.runnerAccountSettingDefault('Work')).toBe('Making Work the default');
    expect(copy.runnerAccountSettingDefaultOne('Work')).toBe('Making Work the default — waiting for 1 session to finish its turn');
    expect(copy.runnerAccountSettingDefaultMany('Work', 3)).toBe('Making Work the default — waiting for 3 sessions to finish their turns');
    expect(copy.RUNNER_ACCOUNT_SETTING_DEFAULT_TERMINAL).toBe('It also waits for Claude Code running in a terminal there to exit.');
    expect(copy.runnerAccountSetDefaultFailed('Work')).toBe('Couldn’t make Work the default');
    expect(copy.RUNNER_ACCOUNT_SET_DEFAULT_UNCHANGED).toBe('Both logins are as they were.');
  });

  it('renders localized zh-Hans sentences from the shared catalog', async () => {
    const zh = await loadUiTranslator('zh-Hans');
    expect(copy.runnerAccountRemoveTitle('Default', zh.t)).toBe(zh.t('settings.runnerAccountRemoveTitle', { name: 'Default' }));
    expect(copy.runnerAccountRemoveTitle('Default', zh.t)).not.toBe(copy.runnerAccountRemoveTitle('Default'));
    expect(copy.runnerAccountSetDefaultTitle('Work', zh.t)).toBe(zh.t('settings.runnerAccountSetDefaultTitle', { name: 'Work' }));
    expect(copy.runnerDefaultSignOutTitle('Default', zh.t)).toBe(zh.t('settings.runnerDefaultSignOutTitle', { name: 'Default' }));
    expect(copy.runnerDefaultSignOutRunningMany(3, 'Default', zh.t)).toBe(
      zh.t('settings.runnerDefaultSignOutRunningMany', { count: '3', name: 'Default' }),
    );
  });
});
