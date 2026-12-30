import type { GuideFeedbackKind } from '@orbit/shared';

/**
 * A report from Admin → User feedback on the message a session starts with (docs/mocks/guide-in-ask board 10): the
 * message ends in a link naming it, which the server gives the agent the whole report for
 * (apiserver tasks/reference-expansion.ts), and a client draws as a card.
 */
export interface FeedbackAttachment {
  id: string;
  title: string;
  kind: GuideFeedbackKind;
  sender: string;
  /** Copies of its screenshots, already uploaded, which are sent with it. */
  images: { id: string; mime: string; name: string }[];
}

/** After the words rather than before them, so a slash command still opens its message. */
export function withFeedbackReference(text: string, report: Pick<FeedbackAttachment, 'id' | 'title'>): string {
  return [text, `[${report.title.replace(/[\\[\]]/g, '\\$&')}](orbit-feedback:${report.id})`].filter(Boolean).join('\n\n');
}

const REFERENCE_RE = /(?:^|\n\n)\[((?:\\.|[^\\\]\n])*)\]\(orbit-feedback:([0-9A-Za-z-]+)\)\s*$/;

/** The report a message ends in and the words before it, or null. */
export function readFeedbackReference(content: string): { text: string; id: string; title: string } | null {
  const match = REFERENCE_RE.exec(content);
  return match && { text: content.slice(0, match.index), id: match[2], title: match[1].replace(/\\(.)/g, '$1') };
}
