/**
 * Which of an account's quota windows a usage-limit failure says ran out, in the runtime's own
 * terms. Keyed on the whole phrase the runtime uses ("hit your weekly limit"), not on "weekly limit"
 * loose in the text: naming the wrong window tells the reader to wait days for a quota that comes
 * back in hours. Codex names no window at all, and is `OTHER`.
 *
 * One judgment for both places that name the window: the transcript's quota notice
 * (`Transcript.tsx`) and the pause line of an evidence version waiting for its coordinator
 * (`EvidenceDecisionCard.tsx`), so the card can never name another window than the notice above it.
 * Whether a failure is a usage limit at all is `isUsageLimitErrorText`'s answer, not this one's.
 */
export type QuotaWindowKind = 'FIVE_HOUR' | 'WEEKLY' | 'OTHER';

export function quotaWindowKind(message: string): QuotaWindowKind {
  const m = message.toLowerCase();
  if (m.includes('hit your session limit')) return 'FIVE_HOUR';
  if (m.includes('hit your 5-hour limit')) return 'FIVE_HOUR';
  if (m.includes('hit your weekly limit')) return 'WEEKLY';
  return 'OTHER';
}

/**
 * The model a model's own limit ("You've hit your Fable limit") offers to carry on with: the first of
 * the composer's own options listed after the spent one that is not that model again, so the card's
 * button names something the model menu would offer too. Null when the spent model is not in the list
 * or nothing follows it: the card then offers the menu alone. The runtime names the model by its family
 * ("Fable"), the list by label and version ("Fable 5.2"), so either may carry the name.
 */
export function modelAfterLimit<T extends { value: string; label: string }>(
  limited: string,
  options: readonly T[],
): T | null {
  const name = limited.toLowerCase();
  const isLimited = (option: T): boolean =>
    option.label.toLowerCase().split(/\s+/)[0] === name || option.value.toLowerCase().includes(name);
  const at = options.findIndex(isLimited);
  if (at < 0) return null;
  return options.slice(at + 1).find((option) => !isLimited(option) && option.value !== 'default') ?? null;
}

/**
 * The model a provider-error card offers to carry on with when the provider could not answer on the
 * session's model (an overloaded model, Antigravity's "Output retries exhausted"): the composer's next
 * option after the current one, wrapping round to the first, so the button names something the model
 * menu offers too. Null when the current model is not listed or nothing else is.
 */
export function modelAfterCurrent<T extends { value: string; label: string }>(
  current: string,
  options: readonly T[],
): T | null {
  const at = options.findIndex((option) => option.value === current);
  if (at < 0) return null;
  const others = (option: T): boolean => option.value !== current && option.value !== 'default';
  return options.slice(at + 1).find(others) ?? options.slice(0, at).find(others) ?? null;
}
