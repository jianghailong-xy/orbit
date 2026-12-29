import { Fragment, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircleFilled,
  EllipsisOutlined,
  ExclamationCircleFilled,
  UserAddOutlined,
  WarningFilled,
} from '@ant-design/icons';
import { api, ApiError } from '../api';
import { useTeam } from '../lib/accounts';
import { encodeId } from '../lib/idCodec';
import { renderSegments, useLocale } from '../lib/locale';
import {
  hasPeople,
  maskTyped,
  ownsPool,
  personColor,
  personShare,
  poolOwner,
  runsTeamPool,
  SHARED_POOLS_BASE,
  type SharedPool,
  type SharedPoolKey,
  type SharedPoolPerson,
} from '../lib/sharedPools';
import { useToast } from '../lib/toast';
import { Button } from './ui/Button';
import { Checkbox } from './ui/Checkbox';
import { useConfirm } from './ui/ConfirmDialog';
import { Dialog } from './ui/Dialog';
import { Input } from './ui/Input';
import { Menu, type MenuItem } from './ui/Menu';
import { MultiSelect } from './ui/MultiSelect';
import { PasswordInput } from './ui/PasswordInput';
import { Segmented } from './ui/Segmented';
import { Switch } from './ui/Switch';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from './ui/Tooltip';

/**
 * What a Codex pool's people and its API keys (organization/project OpenAI API keys several people run
 * Codex on) add to the pool page and Infrastructure: who can use it and how it is shared, and the
 * ways a key goes in — "Add a key", and "Replace key" for one OpenAI refused. The key a person pastes goes
 * to the server once and is never shown again: from then on it is `sk-…` and its last four characters.
 */

const poolPath = (pool: SharedPool) => `${SHARED_POOLS_BASE}/${encodeId(pool.id)}`;

/** A person: a circle with their initial, in their colour in this pool. */
export function PersonMark({
  pool,
  userId,
  name,
  size = 28,
}: {
  pool: SharedPool;
  userId: string;
  name: string;
  size?: number;
}) {
  return (
    <span
      className="pool-av"
      style={{ background: personColor(pool, userId), width: size, height: size, fontSize: Math.round(size * 0.42) }}
      aria-hidden="true"
    >
      {(name.trim()[0] ?? '?').toUpperCase()}
    </span>
  );
}

/** Who shares the pool, overlapping, for a card's head. */
export function PeopleStack({ pool }: { pool: SharedPool }) {
  const shown = pool.people.slice(0, 5);
  const more = pool.people.length - shown.length;
  return (
    <Tooltip content={pool.people.map((person) => person.name).join(', ')} delay={TEXT_TOOLTIP_DELAY_MS}>
      <span className="pool-people pool-wide">
        {shown.map((person) => (
          <PersonMark key={person.userId} pool={pool} userId={person.userId} name={person.name} size={20} />
        ))}
        {more > 0 && <span className="pool-people-more">+{more}</span>}
      </span>
    </Tooltip>
  );
}

/** A write to a shared pool, after which every provider read — the pool's page, its card, the
 *  pickers — reads again. `failed` names the write in the toast when it doesn't go through. */
function usePoolWrite<T>(failed: string, write: (input: T) => Promise<unknown>, onDone?: () => void) {
  const qc = useQueryClient();
  const message = useToast();
  return useMutation({
    mutationFn: write,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['providers'] });
      onDone?.();
    },
    onError: (e: Error) => message.error(failed, e.message),
  });
}

/** `a`, `a and b`, `a, b and c`: names in a sentence. */
const listOf = (items: string[]): string =>
  items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

/**
 * "Who can use it" (docs/mocks/account-pool-access/02): its owner keeps the pool to themselves (Just me)
 * or adds people by the email of their Orbit account (Me and people I add). Who can use a pool is its
 * people and nothing else, so the switch adds people — through Share — or, after asking, takes every one
 * of them out. Each person's row says what their sessions run on, how many keys they put in, how many
 * sessions they started this month and their share of this month's API key use, which everyone in the
 * pool sees. The people the owner added read all of it and change none of it. While a pool shared with
 * people has no API key, its owner is told at the foot of the card that none of them can start a session
 * on it yet (02, the boundary state), and offered Add an API key.
 *
 * `accounts` is how many ChatGPT accounts of the owner's the pool holds — null for a pool made on the
 * shared pools page, which never holds one — and `onAddKey` opens Add a key.
 */
export function WhoCanUseItCard({
  pool,
  accounts,
  onAddKey,
}: {
  pool: SharedPool;
  accounts: number | null;
  onAddKey: () => void;
}) {
  const { t } = useLocale();
  const [confirm, confirmation] = useConfirm();
  const mine = ownsPool(pool);
  // A team's pool names its people even while there is one: they are the team's members, which nothing here changes.
  const team = useTeam();
  const people = hasPeople(pool) || !!pool.team;
  // Everybody in it but its owner: the people they added.
  const added = pool.people.filter((person) => !person.creator);
  const [sharing, setSharing] = useState(false);
  const keysRule = pool.team
    ? { title: 'Members can add their own API keys', hint: 'Off: only the team’s admins put keys in. A key a member adds runs everyone’s sessions here, theirs first.' }
    : { title: t('settings.poolRuleKeysTitle'), hint: t('settings.poolRuleKeysHint') };
  const accountsRule = pool.team
    ? { title: 'Members can add their own ChatGPT accounts', hint: 'Off: only the team’s admins sign ChatGPT accounts in. An account a member signs in runs everyone’s sessions here too, and only they can sign it in again.' }
    : { title: t('settings.poolRuleAccountsTitle'), hint: t('settings.poolRuleAccountsHint') };
  const save = usePoolWrite(
    t('settings.poolChangeSettingFailed'),
    (rules: { membersCanAdd?: boolean; membersCanAddAccounts?: boolean }) =>
      api(poolPath(pool), { method: 'PATCH', body: rules }),
  );
  // Back to Just me: everybody but its owner out, and their keys and session tokens with them.
  const keepToSelf = usePoolWrite(t('settings.poolKeepToSelfFailed'), async () => {
    for (const person of pool.people) {
      if (!person.creator) await api(`${poolPath(pool)}/people/${encodeId(person.userId)}`, { method: 'DELETE' });
    }
  });
  const justMine = () =>
    void confirm({
      title: t('settings.poolJustMineTitle', { label: pool.label }),
      description: <JustMineCost pool={pool} accounts={accounts} />,
      confirmText: t('settings.poolJustMineConfirm'),
      danger: true,
      onConfirm: () => keepToSelf.mutateAsync(undefined),
    });
  return (
    <div className="re-card pool-card pool-sub-sec who-card">
      <div className="re-head">
        <span className="re-runner">
          {t('settings.poolWhoCanUseIt')}{people && <span className="pool-head-count">{pool.people.length}</span>}
        </span>
        <span className="re-head-sp" />
        {people && (
          <span className="pool-head-note">
            {mine || pool.team
              ? t('settings.poolShareNote')
              : t('settings.poolSetByShareNote', { owner: poolOwner(pool)?.name ?? '' })}
          </span>
        )}
        {mine && people && (
          <Button size="small" icon={<UserAddOutlined />} onClick={() => setSharing(true)}>
            {t('settings.poolAddPeople')}
          </Button>
        )}
      </div>
      {mine && (
        <div className="who-mode">
          {/* What it says is the pool's people: a press opens what changes them, and the pool's next
              read moves it. */}
          <Segmented
            aria-label={t('settings.poolWhoCanUseIt')}
            value={people ? 'people' : 'me'}
            options={[
              { value: 'me', label: t('settings.poolJustMe') },
              { value: 'people', label: t('settings.poolMeAndPeople') },
            ]}
            onValueChange={(value) => (value === 'people' ? setSharing(true) : justMine())}
          />
          <span className="who-mode-h">
            {people
              ? t('settings.poolTheySeeWeb', { label: pool.label })
              : t('settings.poolNobodyElse')}
          </span>
        </div>
      )}
      {people && pool.people.map((person) => <PersonRow key={person.userId} pool={pool} person={person} accounts={accounts} />)}
      {pool.team && (
        <div className="who-foot">
          <span>
            These are the members of {team?.name ?? 'the team'}. People join and leave the pool with the team.{' '}
            <Link to="/settings/team/members">Team members</Link>
          </span>
        </div>
      )}
      {((mine && people) || runsTeamPool(pool)) && (
        <>
          <div className="pool-rule">
            <div>
              <div className="pool-rule-t">{keysRule.title}</div>
              <div className="pool-rule-h">
                {keysRule.hint}
              </div>
            </div>
            <Switch
              checked={pool.membersCanAdd}
              loading={save.isPending}
              onCheckedChange={(on) => save.mutate({ membersCanAdd: on })}
              aria-label={keysRule.title}
            />
          </div>
          <div className="pool-rule">
            <div>
              <div className="pool-rule-t">{accountsRule.title}</div>
              <div className="pool-rule-h">
                {accountsRule.hint}
              </div>
            </div>
            <Switch
              checked={pool.membersCanAddAccounts}
              loading={save.isPending}
              onCheckedChange={(on) => save.mutate({ membersCanAddAccounts: on })}
              aria-label={accountsRule.title}
            />
          </div>
        </>
      )}
      {mine && people && accounts !== null && accounts > 0 && (
        <div className="who-foot">
          <WarningFilled />
          <span>
            <b>{t('settings.poolWhoFootLead')}</b>{t('settings.poolWhoFootRest')}
          </span>
        </div>
      )}
      {mine && people && pool.keys.length === 0 && (accounts === null || accounts === 0) && (
        <div className="who-warn">
          <WarningFilled />
          <span>
            <b>{t('settings.poolWhoWarnLead', { names: listOf(added.map((person) => person.name)) })}</b>
            {accounts !== null
              ? t('settings.poolWhoWarnNoKeyNoAccount', { label: pool.label })
              : t('settings.poolWhoWarnNoKey', { label: pool.label })}
          </span>
          <Button size="small" variant="primary" onClick={onAddKey}>
            {t('settings.poolAddApiKey')}
          </Button>
        </div>
      )}
      {sharing && (
        <SharePoolModal pool={pool} accounts={accounts} onAddKey={onAddKey} onClose={() => setSharing(false)} />
      )}
      {confirmation}
    </div>
  );
}

/** One person: what their sessions run on — said to the owner, as the rule it is — the keys they put in,
 *  the sessions they started this month, and their share of this month's API key use. */
function PersonRow({
  pool,
  person,
  accounts,
}: {
  pool: SharedPool;
  person: SharedPoolPerson;
  accounts: number | null;
}) {
  const { t } = useLocale();
  const mine = ownsPool(pool);
  // Nothing has run on the pool's keys this month: there is no share to draw yet.
  const ran = pool.people.some((row) => row.usage.costUsd > 0);
  const share = personShare(pool, person);
  const sessions = t('settings.poolCountSessions', { count: person.sessions });
  // Everyone's sessions run on the pool's ChatGPT accounts first while it holds any (2026-10-03); in a
  // pool of keys alone — a shared pool, or one whose accounts have all been taken out — on its API keys.
  const everything = accounts !== null && accounts > 0;
  return (
    <div className="pool-person" data-person={person.userId}>
      <div className="pool-person-id">
        <PersonMark pool={pool} userId={person.userId} name={person.name} />
        <div style={{ minWidth: 0 }}>
          <div className="pool-person-name">
            <span>{person.name}</span>
            {person.you && <span className="pool-you">{t('settings.poolYou')}</span>}
            {person.creator ? (
              <span className="re-chip">{t('settings.poolChipOwner')}</span>
            ) : (
              person.role === 'ADMIN' && <span className="re-chip">{t('settings.poolChipAdmin')}</span>
            )}
          </div>
          <div className="pool-person-meta">
            {!mine ? (
              `${person.keys ? t('settings.poolCountKeys', { count: person.keys }) : t('settings.poolNoKey')} · ${sessions}`
            ) : everything ? (
              <>
                <span className="pool-runs all">{t('settings.poolRunsOnEverything')}</span> · {sessions}
              </>
            ) : (
              <>
                <span className="pool-runs">{t('settings.poolRunsOnKeys')}</span> ·{' '}
                {person.keys ? t('settings.poolCountKeys', { count: person.keys }) : t('settings.poolNoKeyLower')} · {sessions}
              </>
            )}
          </div>
        </div>
      </div>
      <div className="pool-share">
        {ran && (
          <>
            <span className="runner-util">
              <span className="runner-util-fill" style={{ width: `${share}%` }} />
            </span>
            <span className="pool-share-pct">{share}%</span>
          </>
        )}
      </div>
      <div className="pool-person-more">{mine && !person.creator && <PersonMenu pool={pool} person={person} />}</div>
    </div>
  );
}

/** The owner's say over somebody they added: whether they stay — and, in a pool made on the shared pools
 *  page, which may have more admins than its maker, whether they are one. */
function PersonMenu({ pool, person }: { pool: SharedPool; person: SharedPoolPerson }) {
  const { t } = useLocale();
  const [confirm, confirmation] = useConfirm();
  const trigger = useRef<HTMLButtonElement>(null);
  const at = `${poolPath(pool)}/people/${encodeId(person.userId)}`;
  const setRole = usePoolWrite(t('settings.poolChangeRoleFailed'), (role: 'ADMIN' | 'MEMBER') =>
    api(at, { method: 'PATCH', body: { role } }),
  );
  const remove = usePoolWrite(t('settings.poolRemovePersonFailed'), () => api(at, { method: 'DELETE' }));
  const items: MenuItem[] = [
    ...(pool.shared
      ? [{
          key: 'role',
          label: person.role === 'ADMIN' ? t('settings.poolMakeMember') : t('settings.poolMakeAdmin'),
          onSelect: () => setRole.mutate(person.role === 'ADMIN' ? 'MEMBER' : 'ADMIN'),
        }]
      : []),
    {
      key: 'remove',
      label: t('settings.poolRemoveFromPool'),
      danger: true,
      onSelect: () =>
        void confirm({
          title: t('settings.poolRemovePersonTitle', { name: person.name, pool: pool.label }),
          description: t('settings.poolRemovePersonNote'),
          confirmText: t('settings.poolRemove'),
          danger: true,
          onConfirm: () => remove.mutateAsync(undefined),
          returnFocus: trigger,
        }),
    },
  ];
  return (
    <>
      <Menu
        items={items}
        trigger={<Button ref={trigger} size="small" variant="text" icon={<EllipsisOutlined />} aria-label={t('settings.poolManageLabel', { label: person.name })} />}
      />
      {confirmation}
    </>
  );
}

/** What going back to Just me costs (03-5): who loses the pool, which keys go with them — a key goes with
 *  whoever added it — and what stays. */
function JustMineCost({ pool, accounts }: { pool: SharedPool; accounts: number | null }) {
  const { t } = useLocale();
  const others = pool.people.filter((person) => !person.creator);
  const owner = poolOwner(pool);
  const keysOf = (userId: string) =>
    pool.keys.filter((key) => key.contributor.userId === userId).map((key) => key.label);
  const leaving = others.flatMap((person) => {
    const keys = keysOf(person.userId);
    return keys.length > 0 ? [{ person, keys }] : [];
  });
  const staying = [
    ...(accounts ? [t('settings.poolJustMineYourAccounts', { count: accounts })] : []),
    ...(owner ? keysOf(owner.userId) : []),
  ];
  return (
    <>
      {t('settings.poolJustMineLose', { names: listOf(others.map((person) => person.name)), count: others.length })}
      {leaving.length > 0 && (
        <>
          {' '}
          {leaving.map(({ person, keys }, at) => (
            <Fragment key={person.userId}>
              {at > 0 && (at === leaving.length - 1 ? ' and ' : ', ')}
              <b>
                {t('settings.poolJustMineLeaves', { keys: listOf(keys), count: keys.length, name: person.name })}
              </b>
            </Fragment>
          ))}
          {t('settings.poolJustMineLeavesBecause', { clauses: '' })}
        </>
      )}
      {staying.length > 0 &&
        ` ${t('settings.poolJustMineStay', { items: listOf(staying), count: staying.length > 1 || (accounts ?? 0) > 1 ? 2 : 1 })}`}
    </>
  );
}

/**
 * "Share <pool>" (03-4): who to add, by the email of their Orbit account, and — before they are in — what
 * that means: the pool on their pages, its API keys to run on and never the owner's ChatGPT accounts, and
 * everybody's share of the keys' use shown to everybody. A pool with no key yet says first that they could
 * not start a session on it, and offers to add one first.
 */
function SharePoolModal({
  pool,
  accounts,
  onAddKey,
  onClose,
}: {
  pool: SharedPool;
  accounts: number | null;
  onAddKey: () => void;
  onClose: () => void;
}) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const message = useToast();
  const [emails, setEmails] = useState<string[]>([]);
  // An address typed but not yet turned into a tag still counts.
  const [typing, setTyping] = useState('');
  const [canAdd, setCanAdd] = useState(pool.membersCanAdd);
  const typed = [...new Set([...emails, typing].map((email) => email.trim()).filter(Boolean))];
  const noKey = pool.keys.length === 0;
  // Nothing the people added could run on: no key to fall to, and no ChatGPT account signed in either —
  // the accounts run everyone's sessions (2026-10-03). The one case a share is worth warning about.
  const empty = noKey && !(accounts && accounts > 0);
  const share = useMutation({
    mutationFn: async () => {
      const missed: string[] = [];
      for (const email of typed) {
        // One unknown address doesn't stop the rest: it is named once they are in.
        await api(`${poolPath(pool)}/people`, { method: 'POST', body: { email } }).catch((e: Error) =>
          missed.push(`${email} (${e.message})`),
        );
      }
      if (!noKey && canAdd !== pool.membersCanAdd) {
        await api(poolPath(pool), { method: 'PATCH', body: { membersCanAdd: canAdd } });
      }
      return missed;
    },
    onSuccess: (missed) => {
      void qc.invalidateQueries({ queryKey: ['providers'] });
      if (missed.length) message.warning(t('settings.poolShareNotAdded', { missed: missed.join(', ') }));
      else message.success(t('settings.poolAddedTo', { label: pool.label }));
      onClose();
    },
    onError: (e: Error) => {
      void qc.invalidateQueries({ queryKey: ['providers'] });
      message.error(t('settings.poolShareFailed'), e.message);
    },
  });
  const footer = empty ? (
    <>
      <Button onClick={onClose}>{t('common.cancel')}</Button>
      <Button disabled={typed.length === 0} loading={share.isPending} onClick={() => share.mutate()}>
        {t('settings.poolShareAnyway')}
      </Button>
      <Button
        variant="primary"
        onClick={() => {
          onClose();
          onAddKey();
        }}
      >
        {t('settings.poolAddApiKeyFirst')}
      </Button>
    </>
  ) : (
    <>
      <Button onClick={onClose}>{t('common.cancel')}</Button>
      <Button variant="primary" disabled={typed.length === 0} loading={share.isPending} onClick={() => share.mutate()}>
        {t('settings.poolShareAction')}
      </Button>
    </>
  );
  return (
    <Dialog open width={500} className="pool-dialog" title={t('settings.poolShareTitle', { label: pool.label })} footer={footer} onClose={onClose}>
      <div className="np-field">
        <span className="np-field-l">{t('settings.poolEmailsPlaceholder')}</span>
        <MultiSelect
          mode="tags"
          className="pool-share-emails"
          options={[]}
          value={emails}
          onValueChange={(next) => {
            setEmails(next);
            setTyping('');
          }}
          onSearch={setTyping}
          searchValue={typing}
          tokenSeparators={[',', ' ']}
          open={false}
          aria-label={t('settings.poolPeopleToAddAria')}
        />
      </div>
      {empty ? (
        <div className="pa-risk">
          <WarningFilled />
          <span>
            <b>{t('settings.poolShareRiskLead', { label: pool.label })}</b>
            {accounts !== null ? t('settings.poolShareRiskRestWithAccounts') : t('settings.poolShareRiskRest')}
          </span>
        </div>
      ) : (
        <>
          <ul className="pa-facts">
            <li>
              <b>{t('settings.poolShareFactSeeLead', { label: pool.label })}</b>
              {t('settings.poolShareFactSeeRestWeb')}
            </li>
            <li>
              {noKey ? (
                <>
                  <b>{t('settings.poolShareFactStartAccountsLead')}</b>
                  {t('settings.poolShareFactStartAccountsWaitRest')}
                </>
              ) : accounts && accounts > 0 ? (
                <>
                  <b>{t('settings.poolShareFactStartAccountsLead')}</b>
                  {t('settings.poolShareFactStartAccountsFallRest', { keys: listOf(pool.keys.map((key) => key.label)) })}
                </>
              ) : (
                <>
                  <b>{t('settings.poolShareFactRunKeysLead')}</b>
                  {t('settings.poolShareFactRunKeysRest', { count: pool.keys.length, keys: listOf(pool.keys.map((key) => key.label)) })}
                </>
              )}
            </li>
            {pool.membersCanAddAccounts && (
              <li>
                <b>{t('settings.poolShareFactAddAccountsLead')}</b>
                {t('settings.poolShareFactAddAccountsRest')}
              </li>
            )}
            <li>
              <b>{t('settings.poolShareFactShareLead')}</b>
              {t('settings.poolShareFactShareRest')}
            </li>
          </ul>
          <Checkbox checked={canAdd} onCheckedChange={setCanAdd}>
            {t('settings.poolRuleKeysTitle')}
          </Checkbox>
        </>
      )}
    </Dialog>
  );
}

/** Who put in the key a second add was refused over, as the refusal names them. */
type AddedBy = { name: string; you: boolean };

const duplicateOf = (e: unknown, fallbackName: string): AddedBy | null => {
  if (!(e instanceof ApiError) || e.code !== 'POOL_KEY_DUPLICATE') return null;
  const by = e.body?.addedBy as Partial<AddedBy> | undefined;
  return { name: typeof by?.name === 'string' ? by.name : fallbackName, you: by?.you === true };
};

/** The Key field of "Add a key" and "Replace key": what was typed is sent once, and all that is said of
 *  it here and ever after is its fingerprint. */
function KeyField({
  value,
  onChange,
  error,
}: {
  value: string;
  onChange: (value: string) => void;
  error: string | null;
}) {
  const { t, segments } = useLocale();
  return (
    <div className="np-field">
      <span className="np-field-l">{t('settings.providersKeyHeader')}</span>
      <PasswordInput
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="sk-…"
        autoComplete="off"
        aria-label={t('settings.providersKeyHeader')}
        invalid={!!error}
      />
      {error ? (
        <div className="np-field-h np-field-err">{error}</div>
      ) : (
        <div className="np-field-h">
          {renderSegments(segments('settings.poolKeyFieldHint', { fingerprint: maskTyped(value) }), { 0: (text) => <b>{text}</b> })}
        </div>
      )}
    </div>
  );
}

type AddStep = 'consent' | 'form' | 'done' | 'dup';

/**
 * "Add a key": what putting one's key in means (and the notice that it is not to be resold), then its
 * name, the key and what the others may spend on it, then how it went — in, shown as its fingerprint,
 * or refused because the same key is in the pool already.
 */
export function AddKeyModal({ pool, onClose }: { pool: SharedPool; onClose: () => void }) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const [step, setStep] = useState<AddStep>('consent');
  const [label, setLabel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [cap, setCap] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<{ label: string; fingerprint: string } | null>(null);
  const [addedBy, setAddedBy] = useState<AddedBy | null>(null);
  const me = pool.people.find((person) => person.you);

  const add = useMutation({
    mutationFn: async () => {
      // Which keys were there before, read now: the pool on screen may already have been re-read
      // with the new key in it by the time the answer arrives.
      const before = new Set(pool.keys.map((key) => key.id));
      const typed = { label: label.trim(), fingerprint: maskTyped(apiKey) };
      const next = await api<SharedPool>(`${poolPath(pool)}/keys`, {
        method: 'POST',
        body: { label: typed.label, apiKey: apiKey.trim(), shareCap: cap === '' ? null : Number(cap) },
      });
      const key: SharedPoolKey | undefined = next.keys.find((row) => !before.has(row.id));
      return key ?? typed;
    },
    onSuccess: (key) => {
      void qc.invalidateQueries({ queryKey: ['providers'] });
      setAdded({ label: key.label, fingerprint: key.fingerprint });
      setApiKey('');
      setStep('done');
    },
    onError: (e: Error) => {
      const by = duplicateOf(e, t('settings.poolSomeone'));
      if (by) {
        setAddedBy(by);
        setStep('dup');
        return;
      }
      setError(e.message || t('common.statusFailed'));
    },
  });

  const footer =
    step === 'consent' ? (
      <>
        <Button onClick={onClose}>{t('common.cancel')}</Button>
        <Button variant="primary" onClick={() => setStep('form')}>
          {t('settings.poolContinue')}
        </Button>
      </>
    ) : step === 'form' ? (
      <>
        <Button onClick={onClose}>{t('common.cancel')}</Button>
        <Button
          variant="primary"
          disabled={!label.trim() || !apiKey.trim()}
          loading={add.isPending}
          onClick={() => {
            setError(null);
            add.mutate();
          }}
        >
          {t('settings.poolAddKeyButton')}
        </Button>
      </>
    ) : step === 'dup' ? (
      <>
        <Button onClick={onClose}>{t('common.close')}</Button>
        <Button
          variant="primary"
          onClick={() => {
            setApiKey('');
            setStep('form');
          }}
        >
          {t('settings.poolAddAnotherKey')}
        </Button>
      </>
    ) : (
      <Button variant="primary" onClick={onClose}>
        {t('common.done')}
      </Button>
    );

  return (
    <Dialog open width={500} className="pool-dialog" title={t('settings.poolAddKeyTitle', { label: pool.label })} footer={footer} onClose={onClose}>
      {step === 'consent' && (
        <div className="pa-consent">
          <div className="pa-lead">{t('settings.poolAddKeyLeadWeb')}</div>
          <ul className="pa-facts">
            <li>
              <b>{t('settings.poolAddKeyFactEveryoneLead', { label: pool.label })}</b>
              {t('settings.poolAddKeyFactEveryoneRest', { count: pool.people.length })}
            </li>
            <li>
              <b>{t('settings.poolAddKeyFactServerLead')}</b>
              {t('settings.poolAddKeyFactServerRest')}
            </li>
            <li>
              <b>{t('settings.poolAddKeyFactTakeOutLead')}</b>
              {t('settings.poolAddKeyFactTakeOutRestWeb')}
            </li>
          </ul>
          <div className="pa-risk">
            <WarningFilled />
            <span>
              <b>{t('settings.poolAddKeyRiskLead')}</b>
              {t('settings.poolAddKeyRiskRest')}
            </span>
          </div>
        </div>
      )}
      {step === 'form' && (
        <div className="pa-form">
          <div className="pa-lead">{t('settings.poolAddKeyFormLead')}</div>
          <label className="np-field">
            <span className="np-field-l">{t('settings.name')}</span>
            <Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} autoFocus />
          </label>
          <KeyField
            value={apiKey}
            onChange={(value) => {
              setApiKey(value);
              setError(null);
            }}
            error={error}
          />
          <div className="np-field">
            <span className="np-field-l">{t('settings.poolLimitLabel')}</span>
            <Input
              prefix="$"
              suffix={t('settings.poolLimitSuffix')}
              value={cap}
              inputMode="numeric"
              placeholder={t('settings.poolNoLimit')}
              aria-label={t('settings.poolLimitLabel')}
              onChange={(e) => setCap(e.target.value.replace(/\D/g, ''))}
            />
            <div className="np-field-h">
              {t('settings.poolLimitHint', { label: pool.label })}
            </div>
          </div>
        </div>
      )}
      {step === 'done' && added && (
        <div className="pa-added">
          <div className="pa-done">
            <CheckCircleFilled />
            <div>
              <div className="pa-done-t">
                {t('settings.poolAddKeyDoneTitle', { label: added.label, pool: pool.label })}
              </div>
              <div className="pa-done-s">
                <b>{added.fingerprint}</b>
                {t('settings.poolAddKeyDoneDetail')}
              </div>
            </div>
          </div>
          {me && (
            <div className="pa-acct">
              <PersonMark pool={pool} userId={me.userId} name={me.name} />
              <div>
                <div className="pa-acct-t">{added.label}</div>
                <div className="pa-acct-s">
                  {t('settings.poolAddKeyDoneRow', { name: me.name, fingerprint: added.fingerprint })}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
      {step === 'dup' && (
        <div className="pa-done pa-dup">
          <ExclamationCircleFilled />
          <div>
            <div className="pa-done-t">{t('settings.poolAddKeyDupTitle', { pool: pool.label })}</div>
            <div className="pa-done-s">
              {t('settings.poolAddKeyDupDetail', { who: addedBy?.you ? t('settings.poolYouCap') : (addedBy?.name ?? t('settings.poolSomeone')) })}
            </div>
          </div>
        </div>
      )}
    </Dialog>
  );
}

/** "Replace key": a working key pasted over one OpenAI refused, by its contributor or an admin. It keeps
 *  its name, its contributor and its cap. */
export function ReplaceKeyModal({
  pool,
  poolKey,
  onClose,
}: {
  pool: SharedPool;
  poolKey: SharedPoolKey;
  onClose: () => void;
}) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const message = useToast();
  const [apiKey, setApiKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const replace = useMutation({
    mutationFn: () =>
      api(`${poolPath(pool)}/keys/${encodeId(poolKey.id)}/secret`, {
        method: 'PUT',
        body: { apiKey: apiKey.trim() },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['providers'] });
      message.success(t('settings.poolReplaceKeyDone', { label: poolKey.label, pool: pool.label }));
      onClose();
    },
    onError: (e: Error) => {
      const by = duplicateOf(e, t('settings.poolSomeone'));
      setError(
        by
          ? t('settings.poolReplaceKeyDup', { pool: pool.label, who: by.you ? t('settings.poolYou') : by.name })
          : e.message || t('common.statusFailed'),
      );
    },
  });
  return (
    <Dialog
      open
      width={500}
      className="pool-dialog"
      title={t('settings.poolReplaceKeyTitle', { label: poolKey.label })}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button
            variant="primary"
            disabled={!apiKey.trim()}
            loading={replace.isPending}
            onClick={() => {
              setError(null);
              replace.mutate();
            }}
          >
            {t('settings.poolReplaceKey')}
          </Button>
        </>
      }
    >
      <div className="pa-lead">
        {t('settings.poolReplaceKeyLead', { fingerprint: poolKey.fingerprint, label: poolKey.label })}
      </div>
      <KeyField
        value={apiKey}
        onChange={(value) => {
          setApiKey(value);
          setError(null);
        }}
        error={error}
      />
    </Dialog>
  );
}
