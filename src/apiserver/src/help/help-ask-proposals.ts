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

/** The reason the model gave, as a card shows it under "The guide's reason": one line, cut short. */
export function proposalReason(fields: Readonly<Record<string, unknown>>): string {
  return typeof fields.reason === 'string' ? fields.reason.replace(/\s+/gu, ' ').trim().slice(0, 300) : '';
}

/**
 * What the model is told about proposing, in the part of the prompt that changes per question. Left out whole for a
 * question asked with an access token or on a session's behalf, which gets links and explanations only.
 */
export const PROPOSAL_RULES = `<orbit_actions>
You may propose at most one action, and only when it is the next step the person should take. Orbit builds the card and the person decides; you carry nothing out, and you never say that you did. To propose one, end your answer with one line that holds only:
<orbit_action>{"kind":"...", ...}</orbit_action>
The actions, and nothing else:
- {"kind":"check-machine","machineId":"<the id of one machine in the account state>"}
  Offer it when Orbit's own view of a machine looks healthy but work on it fails, so the cause is probably on the machine. The machine collects a few checks (its runner log, its engines, a workspace folder), the person reads them first, and only then are they sent to you.
Name ids exactly as the account state gives them. Never write a card's title, a setting's value or a command yourself: Orbit writes them. Say in your answer, in a sentence, what you are proposing and why.
</orbit_actions>`;
