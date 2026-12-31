import { GUIDE_ACTION_KINDS, type GuideActionKind } from '@orbit/shared';

/**
 * What the guide's model may add to an answer (docs/guide-in-ask-design.md §4.3: "the model picks, the server
 * writes"): one action, named by its kind and the object it is about, on a line of its own that the server reads and
 * takes out of the answer. The model writes no card: not its title, not a value, not a command. Text that reached the
 * prompt through a session's title or a machine's log can at most name an action from the list, about an object the
 * server then checks is the person's.
 */

/** The line a proposal travels on. An answer cut off inside one, or that forgot to close it, ends with it. */
const BLOCK = /<orbit_action>([\s\S]*?)(?:<\/orbit_action>|$)/gu;
/** The start of a line that was cut off inside its own tag. */
const CUT_TAG = /<(?:orbit_[a-z]*)?$/u;

/** A proposal as the model named it: a kind from the list, and whatever it said beside it, unchecked. */
export interface GuideProposal {
  kind: GuideActionKind;
  fields: Readonly<Record<string, unknown>>;
}

/**
 * An answer without its proposal lines, and the proposal the last of them names, if it names one. A line that is not
 * JSON, or names a kind outside GUIDE_ACTION_KINDS, proposes nothing; it is taken out of the answer all the same, so
 * the person never reads one. `brokenFeedback` says that the last of them was a Send feedback card that could not be read, which the
 * person is told: they answered questions for it. `brokenReply` says the same of a reply to a report.
 */
export function splitProposal(answer: string): { text: string; proposal: GuideProposal | null; brokenFeedback: boolean; brokenReply: boolean } {
  let proposal: GuideProposal | null = null;
  let brokenFeedback = false;
  let brokenReply = false;
  const text = answer.replace(BLOCK, (_block, body: string) => {
    brokenFeedback = false;
    brokenReply = false;
    try {
      const { kind, ...fields } = readObject(body);
      proposal = (GUIDE_ACTION_KINDS as readonly unknown[]).includes(kind) ? { kind: kind as GuideActionKind, fields } : null;
    } catch {
      proposal = null;
      brokenFeedback = body.includes('send-feedback');
      brokenReply = body.includes('reply-feedback');
    }
    return '';
  }).replace(CUT_TAG, '').replace(/\n{3,}/gu, '\n\n').trim();
  return { text, proposal, brokenFeedback, brokenReply };
}

/** The object on a proposal line. A model that breaks a long value over lines writes JSON only once they are spaces. */
function readObject(body: string): Record<string, unknown> {
  try {
    return JSON.parse(body) as Record<string, unknown>;
  } catch {
    return JSON.parse(body.replace(/\s+/gu, ' ')) as Record<string, unknown>;
  }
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

/** What a report cannot do without, from the person's own words: what `proposalRules` tells the model to ask for. */
const NEEDED: Readonly<Record<string, readonly string[]>> = { bug: ['did', 'happened', 'often'], request: ['difficulty', 'wish'] };
/** How many times the guide may ask before it offers the card with what it has. */
const FEEDBACK_QUESTIONS = 3;
const asks = (text: string) => /[?？][\s*_)）]*$/mu.test(text);

/**
 * Whether an answer offers its Send feedback card too early: it still asks for a detail the report lacks. The card then
 * waits for the person's reply, unless they were asked FEEDBACK_QUESTIONS times already. `earlier` is the answers before it.
 */
export function feedbackTooEarly(proposal: GuideProposal, text: string, earlier: readonly string[]): boolean {
  if (proposal.kind !== 'send-feedback' || !asks(text) || earlier.filter(asks).length >= FEEDBACK_QUESTIONS) return false;
  const { fields } = proposal;
  return (NEEDED[String(fields.feedback)] ?? []).some((name) => typeof fields[name] !== 'string' || (fields[name] as string).trim() === '');
}

/** The reason the model gave, as a card shows it under "The assistant's reason": one line, cut short. */
export function proposalReason(fields: Readonly<Record<string, unknown>>): string {
  return typeof fields.reason === 'string' ? fields.reason.replace(/\s+/gu, ' ').trim().slice(0, 300) : '';
}

/**
 * What the model is told about proposing, in the part of the prompt that changes per question, with the settings a
 * card can change and each one's value now (owner-requests/settings-change.ts `settingsView`). Left out whole for a
 * question asked with an access token or on a session's behalf, which gets links and explanations only. `ask` is what
 * the model cannot see in the conversation itself: its earlier Send feedback cards, which are taken out of the
 * answers it reads back, the replies it drafted, whether anyone can receive one, and how many
 * more questions this Ask takes.
 */
export function proposalRules(
  settings: ReadonlyArray<{ key: string; title: string; value: unknown }>,
  ask: {
    feedback: ReadonlyArray<{ feedback: string; title: string; sent: boolean }>;
    /** The replies to a report drafted in this conversation. */
    replies: ReadonlyArray<{ note: string; sent: boolean }>;
    receiver: boolean;
    questionsLeft: number;
  },
): string {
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
- {"kind":"send-feedback","feedback":"bug","title":"<one short line>","did":"<what they did>","happened":"<what happened>","expected":"<what they expected>","where":"<page, machine or session>","often":"<how often>"}
  or {"kind":"send-feedback","feedback":"request","title":"<one short line>","difficulty":"<what is difficult today>","wish":"<what they want to be able to do>"}
  Offer it when the person describes Orbit itself failing (an error, something that hangs, or behaviour the articles say should be different) and neither an article nor the account state explains it, also when they never called it a bug; or when they want something Orbit does not do. You fill the report in from the conversation; the person only reads it and confirms, and only then does Orbit send it to the admins of this Orbit. Not for a how-to question, and not for what their own setup causes (a machine offline, an engine signed out, a quota used up, a setting): answer that, or offer its action.
- {"kind":"reply-feedback","reportId":"<the id of a report in <orbit_feedback_reports>>","note":"<the reply, in the person's words>"}
  Offer it when the person asks you to tell the admins something about a report they already sent, or plainly answers what an admin said on one: it works now, it still fails, or what the admin asked for. Not for an ordinary question about the report, which you answer, and not for a new problem, which is a new report. Orbit shows the draft and sends it only when the person confirms.
How to draft a reply:
- Offer the card in this answer when you know what they want to say. Ask one short question only when they said nothing to pass on.
- When it is not clear which report they mean, leave reportId out and say in one sentence that they can pick it on the card. Never guess, and do not list the reports yourself.
- The note says only what the person said, to the admins, in the person's language, under 900 characters, on one line and as valid JSON. No greeting and no thanks they did not say. Never copy keys or passwords.
How to collect a bug report or a feature request:
- If an article, or the cause of a failure, covers it, say that first and offer no card unless they still want to report it.
- If a report in <orbit_feedback_reports> is about the same problem or wish, say where it stands and offer no card, also when they add a detail or say that it still happens: end by asking whether they want to send what is new. When they answer that they do, or at once when the report is "resolved" and the problem is back, offer a reply-feedback card on that report, never a second report.
- Otherwise do not stop at "I don't know": say in one sentence that no article covers it and that you can send a report to the admins, and collect it. This is the one exception to rule 2.
- Before each answer, go through the details of the card. A bug needs did, happened and often from the person's own words; expected may be the plain opposite of what happened; where may be the page they asked from. A request needs difficulty and wish from the person's own words. The report needs nothing else: do not ask which button, what a reload does or what another page shows.
- If one of those is missing, ask for it in one short message and end the answer there, with no <orbit_action> line. Ask at most three times in all, and never the same thing twice.
- If none is missing, or they were asked three times, or the person says they don't know or wants to send it, offer the card in this answer. Then ask nothing, not even whether to send it: the card asks that.
- Take what the person says happened as their account of it. It needs no source.
- Put in the report only what the person said, or what the page, the account state or an image they attached shows. Leave a detail out when nobody gave it: do not write "unknown", do not write that something happens every time unless they said so, and do not turn your own unanswered question into a statement. Name a session, task or machine only when the person did, by its name and never by an id or a link.
- Read the images the person attached, and do not ask for what one already shows. Where a question says that you cannot see its images, say so when they expect you to have read one, and take what it shows from their words. Orbit puts the images on the card by itself.
- Write the values in the person's language, each under 600 characters, on one line and as valid JSON. Never copy keys or passwords.
- When no questions are left in this conversation, offer the card at once and ask nothing.
Name ids and setting keys exactly as given. Never write a card's title (send-feedback's is the one exception) or a command yourself: Orbit writes them, and shows your reason apart as yours. Say in your answer, in a sentence, what you are proposing and why. Never say that something was changed or sent: only the person's approval does that. A report or a reply listed below as sent was sent by the person, and you may say so.
The settings a card can change, each with its value now:
${JSON.stringify(settings)}
The Send feedback cards you already offered in this conversation; do not offer the same report again unless the person asks for it:
${JSON.stringify(ask.feedback)}
The replies you already drafted in this conversation; do not offer the same one again unless the person asks for it:
${JSON.stringify(ask.replies)}${ask.receiver ? '' : '\nThis Orbit has no admin who can receive feedback: collect no report, offer no send-feedback or reply-feedback card, and say so.'}
Questions the person can still ask in this conversation after this one: ${ask.questionsLeft}
</orbit_actions>`;
}
