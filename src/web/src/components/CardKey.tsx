import type { JSX, ReactElement, ReactNode } from 'react';
import { ENTER_HINT, IS_MAC, SHORTCUT_HINT } from './CardHotkey';
import { Tooltip } from './ui/Tooltip';

/** The key that presses a card's button: the bare Enter, or ⌘/Ctrl + Enter. */
export type CardKey = 'enter' | 'chord';

const hintOf = (hotkey: CardKey): string => (hotkey === 'enter' ? ENTER_HINT : SHORTCUT_HINT);

/**
 * The quiet return mark on the button a key presses (docs/mocks/card-enter-hint, C). It stays on the
 * button, and not only in the tip, because the keys belong to one card at a time: the mark is how the
 * reader sees which one before pressing. Its name is read out in full; the glyph is for the eye.
 */
export function CardKeyMark({ hotkey }: { hotkey: CardKey }): JSX.Element {
  return (
    <>
      {' '}
      <span className="approval-kbd">
        <span className="sr-only">{hintOf(hotkey)}</span>
        <span className="approval-kbd-glyph" data-mod={hotkey === 'chord' ? (IS_MAC ? '⌘' : 'Ctrl') : undefined} aria-hidden="true">
          <svg viewBox="0 0 16 16" fill="none">
            <path d="M13 3.5v4a2 2 0 0 1-2 2H3.5M6.5 6.5l-3 3 3 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      </span>
    </>
  );
}

/** The tip that spells the key out: the button's own words, then the key, under `note` if there is one.
 *  It wraps the button whether or not the card holds the keys, so gaining them remounts nothing. */
export function CardKeyTip({ label, hotkey, note, children }: {
  label: ReactNode;
  hotkey: CardKey | null;
  note?: string;
  children: ReactElement;
}): JSX.Element {
  const key = hotkey && (
    <span className="card-key-tip">
      {label}
      <kbd>{hintOf(hotkey)}</kbd>
    </span>
  );
  return <Tooltip content={note && key ? <>{note}{key}</> : key || note}>{children}</Tooltip>;
}
