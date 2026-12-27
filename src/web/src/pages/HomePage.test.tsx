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

describe('homepage pricing', () => {
  it('shows RMB throughout the live and prerendered orbitd.work pricing section', () => {
    vi.stubGlobal('location', new URL('https://orbitd.work/'));
    renderHome();
    const { bodyHtml, headHtml } = renderHomeDocument('1.0.0', 'CNY');
    const doc = new DOMParser().parseFromString(bodyHtml, 'text/html');
    expect(headHtml).toContain('"priceCurrency":"CNY"');
    for (const page of [container, doc]) {
      const pricing = page.querySelector('#pricing')!.textContent!;
      expect(pricing).not.toContain('$');
      expect(pricing).not.toContain('estimates');
      expect(pricing).toContain('Own logins · ¥0 markup');
      expect(pricing).toContain('Try Pro for ¥1');
      expect(pricing).toContain('renews at ¥99 / month');
      expect(pricing).toContain('¥149/ seat / month');
      expect(pricing).toContain('¥0.2 per core-hour');
    }
  });

  it('keeps USD on unrelated hosts', () => {
    vi.stubGlobal('location', new URL('https://orbitd.work.example/'));
    renderHome();
    expect(container.querySelector('#pricing')!.textContent).toContain('Try Pro for $1');
  });
});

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

  describe('live URLs', () => {
    const section = () => container.querySelector<HTMLElement>('#deploys')!;
    const press = (label: string) => {
      const button = [...section().querySelectorAll('button')].find((b) => b.textContent === label);
      expect(button, label).toBeTruthy();
      act(() => button!.click());
    };
    const previewTag = () => section().querySelector('.home-tag')?.textContent;

    it('sits between Orbit Cloud and work from anywhere, with both panels and three points', () => {
      renderHome();
      expect(section().previousElementSibling?.id).toBe('cloud');
      expect(section().nextElementSibling?.id).toBe('anywhere');
      expect(section().querySelectorAll('.home-panel')).toHaveLength(2);
      expect(section().querySelectorAll('.home-points > p')).toHaveLength(3);
      expect(section().querySelector('.home-log')?.textContent).toContain('key=[REDACTED]');
    });

    it('makes the preview public only once confirmed, and resets', () => {
      renderHome();
      expect(previewTag()).toBe('Owner-only');
      expect(section().textContent).toContain('Make preview public?');

      press('Allow public (30m)');
      expect(previewTag()).toBe('Public · 30m');
      expect(section().querySelector('.home-card--done')?.textContent).toContain('Preview is public');

      press('Reset');
      expect(previewTag()).toBe('Owner-only');
      expect(section().querySelector('.home-card--done')).toBeNull();
      expect(section().querySelector('.home-demo-reset')).toBeNull();
    });

    it('keeps the preview owner-only when declined', () => {
      renderHome();
      press('Keep owner-only');
      expect(previewTag()).toBe('Owner-only');
      expect(section().querySelector('.home-card--done')?.textContent).toContain('Kept owner-only');
      press('Reset');
      expect(section().textContent).toContain('Make preview public?');
    });
  });

  describe('work from anywhere', () => {
    const device = (name: 'desktop' | 'handset') => container.querySelector<HTMLElement>(`#anywhere .home-${name}`)!;
    const press = (name: 'desktop' | 'handset', label: string) => {
      const button = [...device(name).querySelectorAll('button')].find((b) => b.textContent === label);
      expect(button, `${label} on ${name}`).toBeTruthy();
      act(() => button!.click());
    };

    it('settles a merge from the phone on the computer too, delivers the queued message, and resets', () => {
      renderHome();
      press('handset', 'Merge to main');

      for (const name of ['desktop', 'handset'] as const) {
        expect(device(name).querySelector('.home-card--done')?.textContent).toContain('Landed');
        expect(device(name).querySelector('.home-demo-entry')?.textContent).toContain('cap webhook retry backoff');
      }
      expect(device('desktop').textContent).toContain('All clear');
      expect(device('handset').textContent).not.toContain('Queued for next turn');

      press('desktop', 'Reset');
      for (const name of ['desktop', 'handset'] as const) {
        expect(device(name).textContent).toContain('Ready to land');
        expect(device(name).querySelector('.home-demo-entry')).toBeNull();
      }
      expect(device('handset').textContent).toContain('Queued for next turn');
    });

    it('opens the diff only on the device that asked for it', () => {
      renderHome();
      press('handset', 'Inspect diff');
      expect(device('handset').querySelector('.home-mdiff')).not.toBeNull();
      expect(device('desktop').querySelector('.home-mdiff')).toBeNull();
      press('handset', 'Hide diff');
      expect(device('handset').querySelector('.home-mdiff')).toBeNull();
    });

    it('steers the queued message once, and a later merge does not deliver it again', () => {
      renderHome();
      press('handset', 'Steer');
      expect(device('handset').textContent).not.toContain('Queued for next turn');
      expect(device('desktop').textContent).toContain('Steered into the running turn');
      press('desktop', 'Merge to main');
      expect(device('handset').querySelectorAll('.home-demo-entry')).toHaveLength(1);
    });

    it('shows a message sent from the phone on both screens', () => {
      renderHome();
      const input = device('handset').querySelector<HTMLInputElement>('input')!;
      act(() => setInputValue(input, 'Hold the docs task'));
      act(() => {
        input.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      expect(input.value).toBe('');
      expect(device('handset').textContent).toContain('Hold the docs task');
      expect(device('desktop').textContent).toContain('Hold the docs task');
    });
  });

  it('prerenders static homepage markup cleanly for SSR', () => {
    const { bodyHtml } = renderHomeDocument('0.1.0-test');
    expect(bodyHtml).toContain('role="radiogroup"');
    expect(bodyHtml).toContain('placeholder="Message the coordinator"');
    expect(bodyHtml).toContain('Send answer');
  });
});
