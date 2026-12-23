// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { acme, button, clear, drawIn, ME, MEI, OWN, PEOPLE, press, settle, text } from '../../test/teamAccount';

vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api')>()),
  api: vi.fn(),
  tokenUserId: () => ME,
}));
const { api, ApiError } = await import('../../api');
const { CardActionButton, CardActions } = await import('../CardAction');
const { useListScope } = await import('../../lib/listScope');
const { AnsweredBy, useRowWaitsOn, WhereLine, WorkAccessMenu } = await import('./WorkInCharge');
const { MineTeam, WorkLine, WorkMark } = await import('./WorkVisibility');
const { AccountSwitcher } = await import('./AccountSwitcher');
const { TaskAccess } = await import('./MoveTask');
const { TeamMachineSetup } = await import('./TeamAdminOnly');
const { judgmentChip } = await import('../TaskDetailPanel');
const { taskStartJudgedHow } = await import('../../lib/taskStartCard');
const { ToastViewport } = await import('../ToastViewport');
const { registerFeedbackLayer } = await import('../ui/feedbackPortal');
const { PushAsMeCard } = await import('./PushAsMe');

const mei = { userId: MEI, admins: false, you: false };
const work = { kind: 'task' as const, id: 't1', title: 'Billing page', visibility: 'TEAM' as const, requestedById: MEI, responsibleId: MEI };
const written = () => vi.mocked(api).mock.calls.filter(([, options]) => options?.method);
let ask = true;
let refuse: Error | null = null;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  ask = true;
  refuse = null;
  vi.mocked(api).mockReset().mockImplementation((async (path: string, options?: { method?: string }) => {
    if (options?.method) {
      if (refuse) throw refuse;
      if (path === '/account/push-as-me') ask = false;
      return {};
    }
    if (path === '/account/members') return { members: PEOPLE, invites: [] };
    if (path === '/account/push-as-me') return { answer: null, answeredAt: null, ask };
    if (path === '/users/me') return { id: ME, name: 'Hailong', email: 'hailong@acme.test' };
    throw new Error(`unexpected ${path}`);
  }) as never);
});
afterEach(async () => {
  await clear();
  vi.unstubAllGlobals();
});

describe('the where-line on a card that creates work', () => {
  const line = () => document.querySelector('.card-where')?.textContent;

  it("says a team's account, who sees it, who it answers to and whose runner it uses", async () => {
    await drawIn(acme(), [OWN, acme()], <WhereLine visibility="PRIVATE" decider={{ userId: ME, admins: false, you: true }} />);
    expect(line()).toBe("AAcmeOnly you see it · answers to you · runs on Acme's runner");
    expect(document.querySelector('.card-where .work-lock')).not.toBeNull();
    await clear();
    await drawIn(acme(), [OWN, acme()], <WhereLine visibility="TEAM" decider={mei} />);
    expect(line()).toBe("AAcmeEveryone in Acme sees it · answers to Mei · runs on Acme's runner");
  });

  it('says Personal in the own account of somebody who is in a team too', async () => {
    await drawIn(OWN, [OWN, acme()], <WhereLine />);
    expect(line()).toBe('HPersonalOnly you see it · answers to you · runs on your runner');
  });

  it('is not there for somebody in no team', async () => {
    await drawIn(OWN, [OWN], <WhereLine />);
    expect(line()).toBeUndefined();
  });
});

describe('a card that waits for somebody else', () => {
  const card = (decider: typeof mei | { userId: string | null; admins: boolean; you: boolean } | undefined) => (
    <AnsweredBy decider={decider} work={work}>
      <CardActions><CardActionButton tone="primary" onClick={() => undefined}>Approve</CardActionButton></CardActions>
    </AnsweredBy>
  );
  const off = () => button('Approve')!.matches(':disabled');

  it('has its buttons off and says whose answer it waits for, for a member', async () => {
    await drawIn(acme(), [OWN, acme()], card(mei));
    expect(off()).toBe(true);
    expect(text()).toContain('Answers to Mei. Only the person in charge decides.');
    expect(button('Put someone else in charge…')).toBeUndefined();
  });

  it('has them off for an admin too, who puts somebody else in charge instead', async () => {
    await drawIn(acme('ADMIN'), [OWN, acme('ADMIN')], card(mei));
    expect(off()).toBe(true);
    await press(button('Put someone else in charge…'));
    expect(text()).toContain('"Billing page" answers to Mei now.');
    await press(document.querySelector('#in-charge') ?? undefined);
    const choices = [...document.querySelectorAll('[role="option"]')];
    // Not whoever it is now, nor a viewer, who can be in charge of nothing.
    expect(choices.map((each) => each.textContent)).toEqual(['Hailong (you)']);
    await press(choices[0]);
    await press(button('Put in charge'));
    expect(written()).toEqual([['/account/work/task/t1/responsible', { method: 'PATCH', body: { userId: ME } }]]);
  });

  it('says why a hand-over was refused, and stays open', async () => {
    refuse = new ApiError('part of a project', 409, 'WORK_PART_OF_OTHER_WORK');
    await drawIn(acme('ADMIN'), [OWN, acme('ADMIN')], card(mei));
    await press(button('Put someone else in charge…'));
    await press(document.querySelector('#in-charge') ?? undefined);
    await press(document.querySelector('[role="option"]') ?? undefined);
    await press(button('Put in charge'));
    expect(text()).toContain('This belongs to a task or project. Change it there.');
  });

  it('waits for an admin, or for nobody any more', async () => {
    await drawIn(acme(), [OWN, acme()], card({ userId: null, admins: true, you: false }));
    expect(text()).toContain('Answers to an admin.');
    await clear();
    await drawIn(acme(), [OWN, acme()], card({ userId: null, admins: false, you: false }));
    expect(text()).toContain('Nobody is in charge of this any more.');
  });

  it("is the reader's to answer when it is theirs, and always in a personal account", async () => {
    await drawIn(acme(), [OWN, acme()], card({ userId: ME, admins: false, you: true }));
    expect(off()).toBe(false);
    await clear();
    await drawIn(OWN, [OWN], card(undefined));
    expect(off()).toBe(false);
    expect(text()).toBe('Approve');
  });
});

describe('who sees a piece of work', () => {
  const mine = { visibility: 'PRIVATE' as const, requestedById: ME, responsibleId: ME };

  it('puts a lock on what only this person sees, and says who is in charge of what is shared', async () => {
    await drawIn(acme(), [OWN, acme()], (
      <>
        <p id="private"><WorkLine work={mine} scope="mine" /></p>
        <p id="asked"><WorkLine work={{ ...mine, requestedById: MEI }} scope="mine" /></p>
        <p id="team"><WorkLine work={work} scope="team" /></p>
        <p id="mark"><WorkMark work={mine} /></p>
      </>
    ));
    const at = (id: string) => document.getElementById(id)!;
    expect(at('private').textContent).toBe('Only you');
    expect(at('private').querySelector('.work-lock')).not.toBeNull();
    expect(at('asked').textContent).toBe('Only you and Mei');
    expect(at('team').textContent).toBe('In charge: Mei');
    expect(at('team').querySelector('.work-lock')).toBeNull();
    expect(at('mark').querySelector('[aria-label="Only you"] .work-lock')).not.toBeNull();
  });

  it('says nothing in a personal account', async () => {
    await drawIn(OWN, [OWN, acme()], <><WorkLine work={{}} scope="mine" /><WorkMark work={{}} /><WorkAccessMenu work={{ ...work, visibility: undefined }} /></>);
    expect(text()).toBe('');
  });

  it('shares after saying what is shared and with how many, and takes it back the same way', async () => {
    await drawIn(acme(), [OWN, acme()], <WorkAccessMenu work={{ ...work, ...mine }} />);
    await press(button('Who sees this, and who is in charge'));
    const items = () => [...document.querySelectorAll('[role="menuitem"]')];
    expect(items().map((each) => each.textContent)).toEqual(['Share with Acme…', 'Put someone else in charge…']);
    await press(items()[0]);
    expect(text()).toContain('This task, “Billing page”');
    expect(text()).toContain('3 members will see its sessions and comments');
    expect(written()).toEqual([]);
    await press(button('Share'));
    expect(written()).toEqual([['/account/work/task/t1/visibility', { method: 'PATCH', body: { visibility: 'TEAM' } }]]);
  });

  it("offers a member nothing on somebody else's work, and an admin only the hand-over", async () => {
    await drawIn(acme(), [OWN, acme()], <WorkAccessMenu work={work} />);
    expect(button('Who sees this, and who is in charge')).toBeUndefined();
    await clear();
    await drawIn(acme('ADMIN'), [OWN, acme('ADMIN')], <WorkAccessMenu work={work} />);
    await press(button('Who sees this, and who is in charge'));
    expect([...document.querySelectorAll('[role="menuitem"]')].map((each) => each.textContent)).toEqual(['Put someone else in charge…']);
  });
});

describe('moving a task between accounts', () => {
  const mine = { ...work, visibility: 'PRIVATE' as const, requestedById: ME, responsibleId: ME };
  const alone = { status: 'OPEN', autoRunWhenReady: false };
  const items = () => [...document.querySelectorAll('[role="menuitem"]')];

  it('goes into a team at once, says who sees it there, and opens there', async () => {
    const switchTo = vi.fn();
    await drawIn(OWN, [OWN, acme()], <TaskAccess work={mine} task={alone} />, switchTo);
    await press(button('Which account this is in'));
    expect(items().map((each) => each.textContent)).toEqual(['Move to Acme…']);
    await press(items()[0]);
    expect(text()).toContain("Still only you · it becomes Acme's");
    expect(written()).toEqual([]);
    await press(button('Move'));
    expect(written()).toEqual([['/account/work/task/t1/move-in', { method: 'POST', headers: { 'x-orbit-account': 'acme-id' } }]]);
    expect(switchTo).toHaveBeenCalledWith(expect.objectContaining({ id: 'acme-id' }), '/tasks/t1', { say: true });
  });

  it('out of a team is asked of an admin', async () => {
    const switchTo = vi.fn();
    await drawIn(acme(), [OWN, acme()], <TaskAccess work={mine} task={alone} />, switchTo);
    await press(button('Who sees this, and who is in charge'));
    await press(items().find((each) => each.textContent === 'Move to Personal…'));
    expect(text()).toContain('An admin of Acme decides.');
    await press(button('Ask to move'));
    expect(written()).toEqual([['/account/work/task/t1/move-out', { method: 'POST' }]]);
    expect(switchTo).not.toHaveBeenCalled();
  });

  it('is not offered for a task that has work around it, to a viewer, or to a person in no team', async () => {
    for (const [accounts, task] of [
      [[OWN, acme()], { ...alone, projectId: 'p1' }], [[OWN, acme()], { ...alone, status: 'IN_PROGRESS' }],
      [[OWN, acme('VIEWER')], alone], [[OWN], alone],
    ] as const) {
      await drawIn(OWN, [...accounts], <TaskAccess work={mine} task={task} />);
      expect(text()).toBe('');
      await clear();
    }
  });
});

describe('Mine | Team', () => {
  function List() {
    const [scope, setScope] = useListScope('tasks');
    return <><MineTeam scope={scope} onChange={setScope} mine={2} team={7} /><p data-scope>{scope}</p></>;
  }
  const scope = () => document.querySelector('[data-scope]')?.textContent;

  it('opens on Mine and shows Team when it is pressed', async () => {
    await drawIn(acme(), [OWN, acme()], <List />);
    expect(scope()).toBe('mine');
    expect([...document.querySelectorAll('[role="radio"]')].map((each) => each.closest('label')?.textContent ?? each.textContent)).toEqual(['Mine2', 'Team7']);
    await press([...document.querySelectorAll('[role="radio"]')][1]);
    expect(scope()).toBe('team');
  });

  it('is not there in a personal account, whose list is one person’s', async () => {
    await drawIn(OWN, [OWN, acme()], <List />);
    expect(document.querySelectorAll('[role="radio"]')).toHaveLength(0);
    expect(scope()).toBe('mine');
  });
});

describe('pushing to GitHub under my name', () => {
  it('is asked once, in the team it is about, and goes when it is answered', async () => {
    await drawIn(acme(), [OWN, acme()], <PushAsMeCard />);
    expect(text()).toContain('Let Acme push to GitHub under your name?');
    await press(button('Don’t allow'));
    await settle();
    expect(written()).toEqual([['/account/push-as-me', { method: 'PUT', body: { answer: 'REFUSED' } }]]);
    expect(text()).toBe('');
  });

  it('is not asked of a viewer, nor in a personal account', async () => {
    await drawIn(acme('VIEWER'), [OWN, acme('VIEWER')], <PushAsMeCard />);
    expect(text()).toBe('');
    await clear();
    await drawIn(OWN, [OWN, acme()], <PushAsMeCard />);
    expect(text()).toBe('');
    expect(vi.mocked(api)).not.toHaveBeenCalledWith('/account/push-as-me');
  });
});

describe('the account row', () => {
  it('keeps a viewer out of managing a team, and marks what waits in another account', async () => {
    await drawIn(acme('VIEWER'), [{ ...OWN, waitingCount: 1 }, acme('VIEWER')], <AccountSwitcher />);
    const row = document.querySelector<HTMLButtonElement>('.account-row')!;
    expect(row.getAttribute('aria-label')).toBe('Account: Acme, team. Something is waiting on you in another account');
    await press(row);
    expect(text()).not.toContain('Manage Acme');
  });
});

describe("connecting a team's machine", () => {
  it('is for its owners and admins; a member reads whom to ask', async () => {
    await drawIn(acme(), [OWN, acme()], <TeamMachineSetup>the steps</TeamMachineSetup>);
    expect(text()).toContain("An owner or admin connects Acme's machines");
    expect(text()).not.toContain('the steps');
    for (const account of [acme('ADMIN'), OWN]) {
      await clear();
      await drawIn(account, [OWN, acme('ADMIN')], <TeamMachineSetup>the steps</TeamMachineSetup>);
      expect(text()).toBe('the steps');
    }
  });
});

describe('the toasts of an account just switched to', () => {
  it('are drawn on the page when the dialog that switched is gone but still counted as open', async () => {
    const gone = registerFeedbackLayer(document.createElement('div'), 1);
    await drawIn(acme(), [OWN, acme()], <ToastViewport />);
    expect(document.querySelector('.toast-layer')?.parentElement).toBe(document.body);
    gone();
  });
});

describe('who a task confirmed by a person waits for', () => {
  it('is the person in charge in a team, and the account owner in a personal account', async () => {
    const chip = () => judgmentChip({ completionCriterion: 'OWNER_CONFIRMED' } as never)?.text;
    await drawIn(acme(), [OWN, acme()], null);
    expect(chip()).toBe('Judged by · the person in charge');
    expect(taskStartJudgedHow({ completionCriterion: 'OWNER_CONFIRMED' } as never)).toMatch(/^The person in charge confirms it/);
    await clear();
    await drawIn(OWN, [OWN, acme()], null);
    expect(chip()).toBe('Judged by · the account owner');
  });
});

describe('what an opened project waits for', () => {
  it("is asked of the whole team where the project is shared, of the reader alone where it is theirs, and as ever in a personal account", async () => {
    const { projectOpenItemsPath } = await import('../../lib/queries');
    const { QueryClient } = await import('@tanstack/react-query');
    const reads = vi.mocked(api).mockImplementation((async (path: string) => ({ id: path, visibility: path.endsWith('shared') ? 'TEAM' : 'PRIVATE' })) as never);
    const client = new QueryClient();
    await drawIn(acme(), [OWN, acme()], null);
    expect(await projectOpenItemsPath(client, 'shared')).toBe('/projects/shared/open-items?scope=team');
    expect(await projectOpenItemsPath(client, 'mine')).toBe('/projects/mine/open-items');
    await projectOpenItemsPath(client, 'shared');
    expect(reads.mock.calls.filter(([path]) => path === '/projects/shared')).toHaveLength(1);
    // Who sees it was changed: the answer kept is not trusted.
    reads.mockImplementation((async () => ({ visibility: 'PRIVATE' })) as never);
    await client.invalidateQueries({ queryKey: ['project', 'shared'] });
    expect(await projectOpenItemsPath(client, 'shared')).toBe('/projects/shared/open-items');
    await clear();
    reads.mockClear();
    await drawIn(OWN, [OWN, acme()], null);
    expect(await projectOpenItemsPath(client, 'other')).toBe('/projects/other/open-items');
    expect(reads.mock.calls.filter(([path]) => path === '/projects/other')).toHaveLength(0);
  });
});

describe("the row of somebody else's conversation that asks", () => {
  const Row = ({ asks = true }: { asks?: boolean }) => <p>{useRowWaitsOn({ id: 's1', responsibleId: MEI }, asks) ?? 'mine to answer'}</p>;
  const served = (mine: object[], team: object[], approvals: object[] = []) =>
    vi.mocked(api).mockImplementation((async (path: string) => {
      if (path.startsWith('/owner-requests')) return { requests: path.includes('scope=team') ? team : mine };
      if (path === '/account/approvals') return approvals;
      return { members: PEOPLE, invites: [] };
    }) as never);
  const admins = (you: boolean) => ({ id: 'r1', askedBySessionId: 's1', decider: { userId: null, admins: true, you } });

  it('names who the card waits for, and leaves the row as it is where that is the reader', async () => {
    served([], []);
    await drawIn(acme(), [OWN, acme()], <Row />);
    expect(text()).toContain('Waiting on Mei');
    await clear();
    // About the team's own machines: an admin's, whoever's conversation it is asked in.
    served([], [admins(false)]);
    await drawIn(acme(), [OWN, acme()], <Row />);
    expect(text()).toContain('Waiting on an admin');
    await clear();
    served([admins(true)], []);
    await drawIn(acme('ADMIN'), [OWN, acme('ADMIN')], <Row />);
    expect(text()).toContain('mine to answer');
    await clear();
    served([], [], [{ id: 'a1', sessionId: 's1' }]);
    await drawIn(acme(), [OWN, acme()], <Row />);
    expect(text()).toContain('mine to answer');
  });

  it('names nobody until it knows who', async () => {
    vi.mocked(api).mockImplementation((async (path: string) =>
      path === '/account/members' ? { members: PEOPLE, invites: [] } : new Promise(() => undefined)) as never);
    await drawIn(acme(), [OWN, acme()], <Row />);
    expect(text()).toContain('Waiting for an answer');
    expect(text()).not.toContain('Mei');
  });

  it('asks the server nothing where nothing waits', async () => {
    served([], []);
    await drawIn(acme(), [OWN, acme()], <Row asks={false} />);
    expect(vi.mocked(api).mock.calls.filter(([path]) => /owner-requests|approvals/.test(path))).toHaveLength(0);
  });
});
