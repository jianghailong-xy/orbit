// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hoverTooltip } from '../test/tooltipHover';
import { CardActionButton } from './CardAction';
import { ENTER_HINT, SHORTCUT_HINT } from './CardHotkey';
import type { CardKey } from './CardKey';

/** The key on a card's button: a quiet mark on the button, and the key in full in its tip (docs/mocks/card-enter-hint, C). */

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
});

const render = (hotkey: CardKey | null, title?: string) =>
  act(async () => root.render(<CardActionButton hotkey={hotkey} title={title} onClick={() => {}}>Approve</CardActionButton>));
const button = () => container.querySelector('button')!;

describe('the key on a card’s button', () => {
  it('is a mark on the button and spelled out in its tip', async () => {
    await render('enter');
    expect(button().querySelector('.approval-kbd svg')).not.toBeNull();
    expect(button().textContent).toBe(`Approve ${ENTER_HINT}`);
    expect(await hoverTooltip(button(), 200)).toBe(`Approve${ENTER_HINT}`);
  });

  it('comes after the note of a button that has one', async () => {
    await render('chord', 'Stops asking.');
    expect(await hoverTooltip(container.querySelector('.card-action-wrap')!, 200)).toBe(`Stops asking.Approve${SHORTCUT_HINT}`);
  });

  it('leaves with the keys, mark and tip, and the button stays the same element', async () => {
    await render('enter');
    const before = button();
    await render(null);
    expect(button()).toBe(before);
    expect(button().querySelector('.approval-kbd')).toBeNull();
    expect(await hoverTooltip(button(), 200)).toBeNull();
  });
});
