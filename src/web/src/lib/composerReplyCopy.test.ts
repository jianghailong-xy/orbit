import { createTranslator } from '@orbit/shared';
import { messages } from '@orbit/shared/i18n/zh-Hans';
import { describe, expect, it } from 'vitest';
import { ACCEPTANCE_PLAN_CHANGE_PREFIX, acceptancePlanChangePlaceholder } from '../components/AcceptanceConfirmationCard';
import { decliningPrefix } from '../components/ApprovalPanel';
import { DECISION_SEND_BACK_LABEL, DECISION_SENDING_BACK_PREFIX } from '../components/EvidenceDecisionCard';
import { OWNER_SEND_BACK_LABEL, OWNER_SENDING_BACK_PREFIX } from '../components/OwnerConfirmationCard';
import { replyBanner, replyPlaceholder } from './composerReplyCopy';
import { COORDINATOR_CHAT_PLACEHOLDER, EXCEPTION_CHAT_PREFIX, MERGE_CHAT_PREFIX, PAUSE_CHAT_PREFIX, QUESTION_CHAT_PREFIX } from './coordinatorChat';
import { MAIN_CHECKOUT_ASK_PLACEHOLDER } from './mainCheckout';
import { OWNER_REQUEST_CHAT_PLACEHOLDER, OWNER_REQUEST_CHAT_PREFIX } from './ownerRequests';

const zh = createTranslator('zh-Hans', messages).t;
const HAN = /\p{Script=Han}/u;

/** Each is read off the card's own file: one reworded there alone would reach a Chinese reader in English. */
describe('composerReplyCopy', () => {
  it('says what every card asks for', () => {
    for (const english of [
      OWNER_REQUEST_CHAT_PLACEHOLDER,
      COORDINATOR_CHAT_PLACEHOLDER,
      MAIN_CHECKOUT_ASK_PLACEHOLDER,
      OWNER_SEND_BACK_LABEL,
      DECISION_SEND_BACK_LABEL,
      acceptancePlanChangePlaceholder(),
      acceptancePlanChangePlaceholder('START'),
      acceptancePlanChangePlaceholder('CRITERIA_CHANGE'),
    ]) {
      expect(replyPlaceholder(english)).toBe(english);
      expect(replyPlaceholder(english, zh), english).toMatch(HAN);
    }
    expect(replyPlaceholder('Something new', zh)).toBe('Something new');
  });

  it('says what the reply is about, with the title as it is', () => {
    const declined = [
      'orbit_dag_change',
      'orbit_blocker_resolve',
      'orbit_integration_skip_merge_check',
      'orbit_project_update_integration',
      'orbit_runner_delete',
      'orbit_browser_clear_logins',
      'orbit_agent_update',
      'orbit_task_batch',
    ].map(decliningPrefix);
    const phrases = [
      ...declined,
      OWNER_REQUEST_CHAT_PREFIX,
      OWNER_SENDING_BACK_PREFIX,
      DECISION_SENDING_BACK_PREFIX,
      ACCEPTANCE_PLAN_CHANGE_PREFIX,
      EXCEPTION_CHAT_PREFIX,
      PAUSE_CHAT_PREFIX,
      MERGE_CHAT_PREFIX,
      QUESTION_CHAT_PREFIX,
    ];
    expect(new Set(phrases).size).toBe(phrases.length);
    for (const phrase of phrases) {
      expect(replyBanner(`${phrase}Fix {login}`)).toBe(`${phrase}Fix {login}`);
      const said = replyBanner(`${phrase}Fix {login}`, zh);
      expect(said, phrase).toMatch(HAN);
      expect(said.endsWith('Fix {login}'), phrase).toBe(true);
    }
    expect(replyBanner('Something new: Fix login', zh)).toBe('Something new: Fix login');
  });
});
