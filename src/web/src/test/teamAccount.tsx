import { act, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { useAccountSwitcher } from '../components/accounts/AccountSwitcher';
import { Menu } from '../components/ui/Menu';
import { SwitchAccountProvider, type SwitchAccount } from '../lib/accountLinks';
import { enterAccount, setAccounts, useCurrentAccount, type Account, type AccountRole } from '../lib/accounts';
import { resetListScopes } from '../lib/listScope';
import type { TeamMember } from '../lib/teamAccount';

/** A person in their own account and a team of three, for the tests of what a team draws. Ids are UUIDs, as a token's are. */
export const ME = '01a2a127-d4ea-7684-9726-c03cf391349b';
export const MEI = '01a2a127-d517-771f-8f2d-c621f04232ff';
export const VIV = '01a2a127-d59b-724b-8a6b-69bf916991ae';
export const OWN: Account = { id: ME, kind: 'PERSONAL', name: 'Hailong', slug: 'own', role: 'OWNER', memberCount: 1, waitingCount: 0 };
export const acme = (role: AccountRole = 'MEMBER', waitingCount = 0): Account =>
  ({ id: 'acme-id', kind: 'TEAM', name: 'Acme', slug: 'acme', role, memberCount: 3, waitingCount });
export const member = (userId: string, name: string, role: AccountRole): TeamMember =>
  ({ userId, name, role, email: `${name.toLowerCase()}@acme.test`, addedAt: '2026-12-01T00:00:00Z' });
export const PEOPLE = [member(ME, 'Hailong', 'MEMBER'), member(MEI, 'Mei', 'ADMIN'), member(VIV, 'Viv', 'VIEWER')];

/** The account menu's switcher under a button that names the account, for a test that needs no sidebar around it. */
export function SwitcherMenu() {
  const { items, waitingElsewhere } = useAccountSwitcher();
  return (
    <>
      <Menu items={items} trigger={<button type="button" data-switcher data-elsewhere={waitingElsewhere || undefined}>{useCurrentAccount()?.name}</button>} />
    </>
  );
}

let root: Root | null = null;

export const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};

/** Draws `children` for that person, in the account given. */
export async function drawIn(account: Account, accounts: Account[], children: ReactNode, switchTo: SwitchAccount = () => undefined, at = '/'): Promise<void> {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setAccounts(accounts);
  enterAccount(account);
  root = createRoot(document.body.appendChild(document.createElement('div')));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  await act(async () => root!.render(
    <SwitchAccountProvider value={switchTo}>
      <QueryClientProvider client={client}><MemoryRouter initialEntries={[at]}>{children}</MemoryRouter></QueryClientProvider>
    </SwitchAccountProvider>,
  ));
  await settle();
}

export async function clear(): Promise<void> {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  setAccounts(null);
  enterAccount(null);
  resetListScopes();
}

export const text = (): string => document.body.textContent ?? '';
export const button = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll('button')].find((each) => (each.getAttribute('aria-label') ?? each.textContent) === name || each.textContent === name);
export async function press(target: Element | undefined): Promise<void> {
  await act(async () => target!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })));
  await settle();
}
export async function type(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
