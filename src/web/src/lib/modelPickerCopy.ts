import { t as englishT, type createTranslator } from '@orbit/shared';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

const EFFORT_KEY = {
  '': 'sessions.pickerEffortDefault',
  off: 'sessions.pickerEffortOff',
  minimal: 'sessions.pickerEffortMinimal',
  low: 'sessions.pickerEffortLow',
  medium: 'sessions.pickerEffortMedium',
  high: 'sessions.pickerEffortHigh',
  xhigh: 'sessions.pickerEffortXhigh',
  max: 'sessions.pickerEffortMax',
  ultra: 'sessions.pickerEffortUltra',
} as const;

/** An effort's name in the reader's language. A level the clients have no word for keeps the engine's own. */
export function effortName(option: { value: string; label: string }, t: TranslateFn = englishT): string {
  const key = EFFORT_KEY[option.value as keyof typeof EFFORT_KEY];
  // A model that names the level its own way (Kimi's "On", a catalogue's own label) keeps that name.
  return key && englishT(key) === option.label ? t(key) : option.label;
}

const NOTE_KEY = {
  'partly enforced, edits inside the workspace still run': 'sessions.pickerNotePartly',
  'unavailable on a root runner': 'sessions.pickerNoteRoot',
  'not available on this model, runs as Default': 'sessions.pickerNoteNoAuto',
  'not enforced here, everything is allowed': 'sessions.pickerNoteAllAllowed',
  'not enforced here, unapproved actions are denied': 'sessions.pickerNoteUnapprovedDenied',
} as const;
const UNSUPPORTED = /^unsupported on (.+); session configuration is rejected$/;

/** What the Mode menu says beside a mode, in the reader's language: the short notes `permissionSemantics`
 *  writes in English, which the server and the agents read too. A note without a translation stays as written. */
export function permissionNote(note: string | null | undefined, t: TranslateFn = englishT): string | undefined {
  if (!note) return undefined;
  const engine = UNSUPPORTED.exec(note)?.[1];
  if (engine) return t('sessions.pickerNoteUnsupported', { engine });
  const key = NOTE_KEY[note as keyof typeof NOTE_KEY];
  return key ? t(key) : note;
}

const WINDOW_KEYS = new Map(
  (
    [
      'settings.runnerQuotaFiveHour',
      'sessions.composerWindowFiveHourLimit',
      'sessions.composerWindowDailyLimit',
      'sessions.composerWindowWeeklyLimit',
      'sessions.composerWindowMonthlyLimit',
      'sessions.composerWindowAnnualLimit',
      'sessions.composerWindowWeeklyAll',
      'sessions.composerWindowUsageLimit',
      'sessions.composerWindowSecondaryLimit',
      'sessions.composerWindowFiveHour',
      'sessions.composerWindowFiveHourShort',
      'sessions.composerWindowDaily',
      'sessions.composerWindowWeekly',
      'sessions.composerWindowMonthly',
      'sessions.composerWindowAnnual',
      'sessions.composerWindowUsage',
      'sessions.composerWindowSecondary',
    ] as const
  ).map((key) => [englishT(key), key] as const),
);

/** A usage window's name (`planUsage`'s rows, `compactWindowLabel`) in the reader's language, with a bucket's or a
 *  model's own name kept. */
export function windowName(label: string, t: TranslateFn = englishT): string {
  const key = WINDOW_KEYS.get(label);
  if (key) return t(key);
  // "Weekly · Opus", and beside an account "Weekly Opus".
  if (label.startsWith('Weekly ')) return t('sessions.composerWindowWeekly') + label.slice('Weekly'.length);
  // A Codex bucket with one window: "codex_other 5h limit".
  for (const [english, suffix] of WINDOW_KEYS) {
    if (label.endsWith(` ${english}`)) return label.slice(0, -english.length) + t(suffix);
  }
  return label;
}
