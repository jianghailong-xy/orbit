import { describe, expect, it } from 'vitest';
import { t as zh } from './i18n/generated/zh-Hans.js';
import { askerNotSignedInText, noLoginHereOf, noLoginHereText, noTeamKeyOf, noTeamKeyText, routeReasonText, signInHoldText } from './noLoginHere';

describe('why a run waits for its person to sign in', () => {
  it.each([
    ['NOT_THEIRS', '未在此运行器上登录 Claude Code。会话只使用其发起成员的登录，绝不使用其他成员的登录。该成员在运行器页面登录后，会话就会开始；也可以使用团队的密钥启动。'],
    ['NOBODY_ASKED', '未在此运行器上登录 Claude Code。会话只使用其发起成员的登录，而此会话没有发起成员。使用团队的密钥即可启动。'],
    ['MEMBERS_OWN', '未在此运行器上登录 Claude Code。会话只使用其发起成员的登录，而此运行器属于另一位成员。使用团队的密钥或换一台机器即可启动。'],
  ] as const)('says in Chinese what the stored English names: %s', (why, chinese) => {
    const named = noLoginHereOf(noLoginHereText('Claude Code', why));
    expect(named).toEqual({ engine: 'Claude Code', why });
    expect(noLoginHereText(named!.engine, named!.why, zh)).toBe(chinese);
  });

  it('names nothing out of any other error', () => {
    for (const error of [null, undefined, '', 'Not signed in to Claude Code', noLoginHereText('', 'NOT_THEIRS')]) expect(noLoginHereOf(error)).toBeNull();
  });

  it('parses and localizes the Team Cloud Machine no-team-key wait sentence', () => {
    const stored = noTeamKeyText('Acme', 'Codex');
    expect(stored).toBe("Team Cloud Machine uses only the team's keys, and Acme has none for Codex.");
    const parsed = noTeamKeyOf(stored);
    expect(parsed).toEqual({ team: 'Acme', engine: 'Codex' });
    expect(noTeamKeyText(parsed!.team, parsed!.engine, zh)).toBe('团队云端机器只使用团队密钥，Acme 还没有 Codex 的密钥。');
    for (const error of [null, undefined, '', 'Not signed in to Codex', noTeamKeyText('', 'Codex'), noTeamKeyText('Acme', '')]) {
      expect(noTeamKeyOf(error)).toBeNull();
    }
  });

  it('says why the router left a provider out, whatever the machine is called', () => {
    for (const where of ["the parent's runner", 'lab on 3', 'office-lab']) {
      const stored = askerNotSignedInText('claude', where);
      expect(stored).toBe(`whoever asked for this work is not signed in to claude on ${where}`);
      expect(routeReasonText(stored, zh)).toBe(`发起此工作的人未在 ${where} 上登录 claude`);
    }
    expect(routeReasonText('its key is paused', zh)).toBe('its key is paused');
  });

  it('says whose sign-in a held task waits for', () => {
    const hold = { engineLabel: 'Claude Code', runnerName: 'office-lab' };
    expect(signInHoldText({ ...hold, askedBy: { name: 'Blair' } })).toBe('Blair is not signed in to Claude Code on office-lab');
    expect(signInHoldText({ ...hold, askedBy: { name: 'Blair' } }, zh)).toBe('Blair 未在 office-lab 上登录 Claude Code');
    expect(signInHoldText({ ...hold, askedBy: { name: null } })).toBe('The member who asked for it is not signed in to Claude Code on office-lab');
    expect(signInHoldText({ ...hold, askedBy: { name: null } }, zh)).toBe('发起此任务的成员未在 office-lab 上登录 Claude Code');
    expect(signInHoldText(hold, zh)).toBe('Claude Code 在 office-lab 上已退出登录');
  });
});
