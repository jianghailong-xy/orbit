import { GUIDE_ACTION_KINDS, type GuideActionKind } from '@orbit/shared';

/**
 * What the guide's model may add to an answer (docs/guide-in-ask-design.md §4.3: "the model picks, the server
 * writes"): one action, named by its kind and the object it is about, on a line of its own that the server reads and
 * takes out of the answer. The model writes no card: not its title, not a value, not a command. Text that reached the
 * prompt through a session's title or a machine's log can at most name an action from the list, about an object the
 * server then checks is the person's.
 */

/** The line a proposal travels on. */
const BLOCK = /<orbit_action>([\s\S]*?)<\/orbit_action>/gu;

/** A proposal as the model named it: a kind from the list, and whatever it said beside it, unchecked. */
export interface GuideProposal {
  kind: GuideActionKind;
  fields: Readonly<Record<string, unknown>>;
}

/**
 * An answer without its proposal lines, and the proposal the last of them names, if it names one. A line that is not
 * JSON, or names a kind outside GUIDE_ACTION_KINDS, proposes nothing; it is taken out of the answer all the same, so
 * the person never reads one.
 */
export function splitProposal(answer: string): { text: string; proposal: GuideProposal | null } {
  let proposal: GuideProposal | null = null;
  const text = answer.replace(BLOCK, (_block, body: string) => {
    try {
      const { kind, ...fields } = JSON.parse(body) as Record<string, unknown>;
      proposal = (GUIDE_ACTION_KINDS as readonly unknown[]).includes(kind) ? { kind: kind as GuideActionKind, fields } : null;
    } catch {
      proposal = null;
    }
    return '';
  }).replace(/\n{3,}/gu, '\n\n').trim();
  return { text, proposal };
}

const BLOCK_START = '<orbit_action>';

/**
 * An answer still being written, as the person may read it: without its proposal lines, and without the start of one,
 * down to a last `<` that may yet become one.
 */
export function draftText(answer: string): string {
  const { text } = splitProposal(answer);
  const open = text.indexOf(BLOCK_START);
  if (open >= 0) return text.slice(0, open).trimEnd();
  const last = text.lastIndexOf('<');
  return last >= 0 && BLOCK_START.startsWith(text.slice(last)) ? text.slice(0, last).trimEnd() : text;
}

/** The reason the model gave, as a card shows it under "The assistant's reason": one line, cut short. */
export function proposalReason(fields: Readonly<Record<string, unknown>>): string {
  return typeof fields.reason === 'string' ? fields.reason.replace(/\s+/gu, ' ').trim().slice(0, 300) : '';
}

/**
 * What the model is told about proposing, in the part of the prompt that changes per question, with the settings a
 * card can change and each one's value now (owner-requests/settings-change.ts `settingsView`). Left out whole for a
 * question asked with an access token or on a session's behalf, which gets links and explanations only.
 */
export function proposalRules(settings: ReadonlyArray<{ key: string; title: string; value: unknown }>): string {
  return `<orbit_actions>
You may propose at most one action, and only when it is the next step the person should take. Orbit builds the card and the person decides; you carry nothing out, and you never say that you did. To propose one, end your answer with one line that holds only:
<orbit_action>{"kind":"...", ...}</orbit_action>
The actions, and nothing else:
- {"kind":"check-machine","machineId":"<the id of one machine in the account state>"}
  Offer it when Orbit's own view of a machine looks healthy but work on it fails, so the cause is probably on the machine. The machine collects a few checks (its runner log, its engines, a workspace folder), the person reads them first, and only then are they sent to you.
- {"kind":"copy-command","command":"engine-sign-in" or "engine-install","machineId":"<a machine's id>","engine":"<the engine, as the account state names it>"}
  Offer it when an engine on a machine is signed out or missing. Orbit shows the command for the person to copy and run in a terminal on that machine. Nothing is changed from Orbit.
- {"kind":"change-setting","setting":"<one key from the settings below>","value":<its new value>,"reason":"<one sentence>"}
  Offer it when one of the settings below causes what the person describes. One setting per card. Orbit shows its value now and the new one, and changes it only when the person approves.
- {"kind":"resend-message","sessionId":"<the id of a session in the account state that failed>","reason":"<one sentence>"}
  Offer it when a session stopped on a failure whose cause has passed, so sending its last message again is the next step. Orbit re-sends it only when the person approves.
Name ids and setting keys exactly as given. Never write a card's title or a command yourself: Orbit writes them, and shows your reason apart as yours. Say in your answer, in a sentence, what you are proposing and why. Never say that something was changed or sent: only the person's approval does that.
The settings a card can change, each with its value now:
${JSON.stringify(settings)}
</orbit_actions>`;
}
