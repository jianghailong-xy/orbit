import { t as englishT, type createTranslator } from '@orbit/shared';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/** What the box asks for while a card's reply is armed, by the English its card's file writes. */
const ASKS = new Map(
  (
    [
      'sessions.ownerRequestChatPlaceholder',
      'sessions.composerReplyCoordinator',
      'sessions.composerReplyMainCheckout',
      'sessions.composerReplyMissing',
      'sessions.composerReplyNextVersion',
      'sessions.composerReplyDone',
      'sessions.composerReplyBeforeStart',
      'sessions.composerReplyCriteria',
    ] as const
  ).map((key) => [englishT(key), key] as const),
);

/** What the bar over the box says the reply is about: the card's phrase, then the thing's own title. */
const ABOUTS = (
  [
    'sessions.composerReplyAboutRequest',
    'sessions.composerReplyReplyingTo',
    'sessions.composerReplySendingBack',
    'sessions.composerReplyAboutPlan',
    'sessions.composerReplyAboutException',
    'sessions.composerReplyAboutPause',
    'sessions.composerReplyAboutMerge',
    'sessions.composerReplyAboutQuestion',
    'sessions.composerReplyGraphKept',
    'sessions.composerReplyLeftOpen',
    'sessions.composerReplyChecked',
    'sessions.composerReplyCheckKept',
    'sessions.composerReplyKept',
    'sessions.composerReplyLoginsKept',
    'sessions.composerReplyAsItIs',
    'sessions.composerReplyNotCreated',
  ] as const
).map((key) => [englishT(key, { title: '' }), key] as const);

/** The placeholder a card armed the composer with, in the reader's language. The cards' files write it in English;
 *  one this doesn't know stays as written. OrbitKit `ComposerWords`. */
export function replyPlaceholder(english: string, t: TranslateFn = englishT): string {
  const key = ASKS.get(english);
  return key ? t(key) : english;
}

/** The bar over the armed composer, in the reader's language. The banner it is made from stays English: it also tells
 *  the prompt optimizer what is being replied to. */
export function replyBanner(english: string, t: TranslateFn = englishT): string {
  const about = ABOUTS.find(([phrase]) => english.startsWith(phrase));
  return about ? t(about[1], { title: english.slice(about[0].length) }) : english;
}
