// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
  accountBase, accountHeaders, accountQuery, appUrl, enterAccount, setAccounts, splitAccountPath, teamColorIndex, type Account,
} from './accounts';

const own: Account = { id: 'me', kind: 'PERSONAL', name: 'Hailong', slug: 'me', role: 'OWNER', memberCount: 1, waitingCount: 0 };
const acme: Account = { id: 'team1', kind: 'TEAM', name: 'Acme', slug: 'acme', role: 'ADMIN', memberCount: 6, waitingCount: 3 };

afterEach(() => enterAccount(null));

describe('an account in an address', () => {
  it('reads the team in front and the page behind it', () => {
    expect(splitAccountPath('/a/acme/tasks/x')).toEqual({ slug: 'acme', path: '/tasks/x' });
    expect(splitAccountPath('/a/acme')).toEqual({ slug: 'acme', path: '/' });
    expect(splitAccountPath('/tasks/x')).toEqual({ slug: null, path: '/tasks/x' });
    expect(splitAccountPath('/admin')).toEqual({ slug: null, path: '/admin' });
  });

  it("puts nothing in front of a person's own", () => {
    expect(accountBase(own)).toBe('');
    expect(accountBase(null)).toBe('');
    expect(accountBase(acme)).toBe('/a/acme');
  });
});

describe('an account in a request', () => {
  it('is named in a team and nowhere else', () => {
    setAccounts([own, acme]);
    expect(accountHeaders()).toEqual({});
    expect(accountQuery()).toBe('');
    expect(appUrl('/tasks/x')).toBe(`${window.location.origin}/tasks/x`);
    enterAccount(acme);
    expect(accountHeaders()).toEqual({ 'x-orbit-account': 'team1' });
    expect(accountQuery()).toBe('&account=team1');
    expect(appUrl('/tasks/x')).toBe(`${window.location.origin}/a/acme/tasks/x`);
  });
});

it("gives a team's name the colour every client gives it", () => {
  expect(['Acme', ' acme ', 'Lab', 'Orbit', '团队', 'Ops'].map(teamColorIndex)).toEqual([7, 7, 4, 7, 5, 3]);
});
