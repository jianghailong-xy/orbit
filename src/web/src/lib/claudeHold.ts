/** Where Anthropic explains a hold and takes the appeal: the address Claude Code's own sentence ends with. Written here
 *  rather than read out of the error, so a card never links to an address a failed run chose. */
export const CLAUDE_HOLD_URL = 'https://claude.ai/restricted';

/** Whether a failure is Claude Code's "Your account is on hold and can't use Claude Code. …": Anthropic refuses the
 *  account until a person settles it there. Read by its opening, as the runner's rule does (runner-go claude.go). */
export const isClaudeHold = (text: string | null | undefined): boolean => !!text?.trimStart().startsWith('Your account is on hold');
