// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHomeDocument } from '../entry-home-ssr';
import { HomePage } from './HomePage';

let container: HTMLDivElement;
let root: Root | null = null;

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(() => {
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  container.remove();
  vi.unstubAllGlobals();
});

function renderHome() {
  root = createRoot(container);
  act(() => {
    root!.render(
      <MemoryRouter initialEntries={['/']}>
        <HomePage />
      </MemoryRouter>,
    );
  });
}

describe('HomePage hero interactive demo', () => {
  it('lets visitors pick a decision option, submit it, and reset the project scene', () => {
    renderHome();

    const radios = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
    expect(radios).toHaveLength(2);
    expect(radios[0].getAttribute('aria-checked')).toBe('true');
    expect(radios[1].getAttribute('aria-checked')).toBe('false');

    act(() => {
      radios[1].click();
    });
    expect(radios[0].getAttribute('aria-checked')).toBe('false');
    expect(radios[1].getAttribute('aria-checked')).toBe('true');

    const sendAnswer = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Send answer');
    expect(sendAnswer).toBeTruthy();
    act(() => {
      sendAnswer!.click();
    });

    expect(container.textContent).toContain('Decision answered');
    expect(container.textContent).toContain('Removing the v1 webhook endpoint now.');

    const resetBtn = container.querySelector<HTMLButtonElement>('.home-demo-reset');
    expect(resetBtn).toBeTruthy();
    act(() => {
      resetBtn!.click();
    });

    const resetRadios = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
    expect(resetRadios).toHaveLength(2);
    expect(resetRadios[0].getAttribute('aria-checked')).toBe('true');
    expect(container.textContent).toContain('Decision for you');
  });

  it('lets visitors type into the coordinator composer and appends a simulated reply', () => {
    renderHome();

    const input = container.querySelector<HTMLInputElement>('input[placeholder="Message the coordinator"]');
    const sendBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Send message"]');
    expect(input).toBeTruthy();
    expect(sendBtn?.disabled).toBe(true);

    act(() => {
      setInputValue(input!, 'How are the Postgres 16 tests looking?');
    });
    expect(sendBtn?.disabled).toBe(false);

    act(() => {
      input!.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(input!.value).toBe('');
    expect(sendBtn?.disabled).toBe(true);
    expect(container.textContent).toContain('How are the Postgres 16 tests looking?');
    expect(container.textContent).toContain('4-core Orbit Cloud sandbox');
    expect(container.querySelector('.home-demo-link')?.getAttribute('href')).toBe('/login');
  });

  it('supports interactive controls across the other hero scenes', () => {
    renderHome();

    const tab = (label: string) =>
      Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((b) => b.textContent === label);

    act(() => {
      tab('Orbit Cloud')!.click();
    });
    const cloudInput = container.querySelector<HTMLInputElement>('input[placeholder="Reply"]');
    expect(cloudInput).toBeTruthy();
    act(() => {
      setInputValue(cloudInput!, 'Show me the rounding diff');
    });
    act(() => {
      cloudInput!.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(container.textContent).toContain('Show me the rounding diff');
    expect(container.textContent).toContain('Preview · Orbit Cloud');

    act(() => {
      tab('Your machines')!.click();
    });
    const approveBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Approve');
    expect(approveBtn).toBeTruthy();
    act(() => {
      approveBtn!.click();
    });
    expect(container.textContent).toContain('Machine approved');

    act(() => {
      tab('What needs you')!.click();
    });
    const chatBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Chat about this');
    const youInput = container.querySelector<HTMLInputElement>('input[placeholder="Reply"]');
    expect(chatBtn).toBeTruthy();
    expect(youInput).toBeTruthy();
    act(() => {
      chatBtn!.click();
    });
    expect(document.activeElement).toBe(youInput);

    const confirmBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Confirm done');
    act(() => {
      confirmBtn!.click();
    });
    expect(container.textContent).toContain('2 need you');
    expect(container.textContent).toContain('Confirmed done');
  });

  it('prerenders static homepage markup cleanly for SSR', () => {
    const { bodyHtml } = renderHomeDocument('0.1.0-test');
    expect(bodyHtml).toContain('role="radiogroup"');
    expect(bodyHtml).toContain('placeholder="Message the coordinator"');
    expect(bodyHtml).toContain('Send answer');
  });
});
