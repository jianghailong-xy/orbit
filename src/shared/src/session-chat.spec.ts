import { describe, expect, it } from 'vitest';
import { sessionOriginTag } from './driveChat';
import { sessionAnswersToLine, sessionChatBadge } from './session-chat';

describe('sessions opened from Feishu and DingTalk', () => {
  it('tags the row with the app alone', () => {
    expect(sessionOriginTag('FEISHU')).toBe('Feishu');
    expect(sessionOriginTag('DINGTALK')).toBe('DingTalk');
  });

  it('names the group or the person in the header badge', () => {
    expect(sessionChatBadge('FEISHU', { source: 'FEISHU', kind: 'GROUP', name: 'Release crew' })).toBe('Feishu · Release crew');
    expect(sessionChatBadge('FEISHU', { source: 'FEISHU', kind: 'PERSON', name: 'Li Wei' })).toBe('Feishu · Li Wei');
    expect(sessionChatBadge('DINGTALK', { source: 'DINGTALK', kind: 'GROUP', name: null })).toBe('DingTalk group');
    expect(sessionChatBadge('DINGTALK', null)).toBe('DingTalk');
    expect(sessionChatBadge('SCHEDULE_CHAT', null)).toBeNull();
    expect(sessionChatBadge(null, undefined)).toBeNull();
  });

  it('says who else reads the next answer', () => {
    expect(sessionAnswersToLine({ source: 'FEISHU', kind: 'GROUP', name: 'Release crew' }))
      .toBe('The answer is also posted in the Feishu group Release crew.');
    expect(sessionAnswersToLine({ source: 'DINGTALK', kind: 'GROUP', name: null })).toBe('The answer is also posted in a DingTalk group.');
    expect(sessionAnswersToLine({ source: 'FEISHU', kind: 'PERSON', name: 'Li Wei' })).toBe('The answer is also sent to Li Wei in Feishu.');
    expect(sessionAnswersToLine({ source: 'FEISHU', kind: 'PERSON', name: null })).toBe('The answer is also sent to someone else in Feishu.');
    expect(sessionAnswersToLine(null)).toBeNull();
  });
});
