import { useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { AgentProvider } from '@orbit/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyOutlined, PlusOutlined } from '@ant-design/icons';
import { api } from '../api';
import { MovePool } from '../components/accounts/MovePool';
import {
  availabilityOf,
  PoolAccountsModal,
  PoolEngineMark,
  PoolGauge,
  PoolMembers,
} from '../components/AccountPools';
import { CodexSignInModal } from '../components/CodexSignIn';
import { ProviderTile } from '../components/ProviderGallery';
import { AddKeyModal, ReplaceKeyModal, WhoCanUseItCard } from '../components/SharedPool';
import { SettingsCard, SettingsRow, SettingsSection } from '../components/settings';
import { Button } from '../components/ui/Button';
import { Dialog } from '../components/ui/Dialog';
import { Popconfirm } from '../components/ui/Popconfirm';
import { Radio, RadioGroup } from '../components/ui/Radio';
import { Spinner } from '../components/ui/Spinner';
import { codexLoginPath, isLoginPool, loginName, poolLogins, type CodexLogin } from '../lib/codexLogin';
import { useManagesAccount, useTeam } from '../lib/accounts';
import { encodeId, routeId } from '../lib/idCodec';
import { useLocale } from '../lib/locale';
import { PROVIDERS_BASE, PROVIDERS_LIST_KEY, type ProviderRow } from '../lib/providerAdmin';
import {
  poolRefusals,
  providerPoolsQuery,
  type PoolMember,
  type PoolRefusals,
  type ProviderPool,
} from '../lib/providerPools';
import {
  canAddAccount,
  canAddKey,
  hasPeople,
  ownPoolWithAccess,
  ownsPool,
  poolAccessQuery,
  poolOwner,
  runsTeamPool,
  SHARED_POOLS_BASE,
  sharedPoolAsProviderPool,
  sharedPoolsQuery,
  type SharedPool,
  type SharedPoolKey,
} from '../lib/sharedPools';
import { useToast } from '../lib/toast';

/**
 * One account pool (/settings/providers/pools/:id), linkable like a provider's own page: its accounts with
 * where each stands, and the ways to change it — add an account, take one out, delete the pool.
 * Taking an account out or deleting the pool leaves the provider itself standing. The same address
 * opens a Codex pool (CodexPoolPage): one of the user's own, or one somebody added them to.
 */
export function ProviderPoolPage() {
  const { t } = useLocale();
  const message = useToast();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const manages = useManagesAccount();
  const location = useLocation();
  const poolId = routeId(useParams().id);
  const pools = useQuery(providerPoolsQuery());
  const shared = useQuery(sharedPoolsQuery());
  const keys = useQuery({
    queryKey: PROVIDERS_LIST_KEY,
    meta: { entities: ['provider'] },
    queryFn: () => api<ProviderRow[]>(PROVIDERS_BASE),
  });
  const [adding, setAdding] = useState(false);
  const pool = pools.data?.find((row) => routeId(row.id) === poolId);
  // A Codex pool of the user's own: who can use it and its API keys, read beside its accounts.
  const access = useQuery({ ...poolAccessQuery(pool?.id ?? ''), enabled: !!pool && isLoginPool(pool) });

  const refresh = () => void qc.invalidateQueries({ queryKey: ['providers'] });
  const removeMember = useMutation({
    mutationFn: (member: PoolMember) =>
      api(`/providers/pools/${encodeId(poolId!)}/members/${encodeId(member.id)}`, { method: 'DELETE' }),
    onSuccess: (_, member) => {
      refresh();
      message.success(t('settings.poolLeftToast', { label: member.label }));
    },
    onError: (e: Error) => message.error(t('settings.poolRemoveAccountFailed'), e.message),
  });
  const removePool = useMutation({
    mutationFn: () => api(`/providers/pools/${encodeId(poolId!)}`, { method: 'DELETE' }),
    onSuccess: () => {
      refresh();
      message.success(t('settings.poolDeletedToast'));
      navigate('/settings/providers/pools');
    },
    onError: (e: Error) => message.error(t('settings.poolDeleteFailed'), e.message),
  });

  if (pools.isPending || shared.isPending || access.isLoading) {
    return (
      <div style={{ padding: 48, textAlign: 'center' }}>
        <Spinner />
      </div>
    );
  }
  const sharedPool = shared.data?.find((row) => routeId(row.id) === poolId);
  if (sharedPool) return <CodexPoolPage access={sharedPool} signInFirst={false} />;
  // "New pool" sends a pool of one's own ChatGPT account here to sign it in straight away.
  const signInFirst = (location.state as { signIn?: boolean } | null)?.signIn === true;
  if (pool && isLoginPool(pool)) return <CodexPoolPage own={pool} access={access.data} signInFirst={signInFirst} />;
  const refusals = poolRefusals(keys.data ?? []);
  if (!pool) {
    return (
      <div className="provider-form">
        <Link className="provider-back" to="/settings/providers/pools">
          {t('settings.poolBackAccountPools')}
        </Link>
        <div style={{ marginTop: 16, color: 'var(--text-3)' }}>{t('settings.providersPoolGone')}</div>
      </div>
    );
  }

  return (
    <div style={{ maxWidth: 900, margin: '0 auto' }}>
      <Link className="provider-back" to="/settings/providers/pools">
        {t('settings.poolBackAccountPools')}
      </Link>
      <div className="pool-page-head">
        <div style={{ minWidth: 0 }}>
          <h1 className="page-title" style={{ marginBottom: 0 }}>
            {pool.label}
          </h1>
          <div style={{ color: 'var(--text-3)', fontSize: 12 }}>
            {t('settings.poolAccountPoolSubtitle', { availability: availabilityOf(pool, refusals, t) })}
          </div>
        </div>
        {manages && (
          <Button variant="primary" disabled={keys.isPending} onClick={() => setAdding(true)}>
            {t('settings.poolAddAccount')}
          </Button>
        )}
      </div>

      <div className="re-card pool-card pool-detail" data-pool={pool.id}>
        <div className="re-head">
          <span className="re-runner">{t('settings.poolAccountsHeader')}</span>
          <span className="re-head-sp" />
          <PoolGauge pool={pool} />
        </div>
        <PoolMembers pool={pool} refusals={refusals} onRemove={manages ? (member) => removeMember.mutate(member) : undefined} />
      </div>

      {manages && (
        <SettingsSection title={t('settings.dangerZone')} danger className="pool-danger">
          <SettingsCard>
            <SettingsRow
              title={t('settings.poolDeletePool')}
              description={t('settings.poolDeleteAccountsStay')}
              control={
                <Popconfirm
                  title={t('settings.poolDeleteTitle', { label: pool.label })}
                  description={t('settings.poolDeleteAccountsStay')}
                  confirmText={t('common.delete')}
                  danger
                  onConfirm={() => removePool.mutate()}
                  trigger={
                    <Button danger loading={removePool.isPending}>
                      {t('settings.poolDeletePool')}
                    </Button>
                  }
                />
              }
            />
          </SettingsCard>
        </SettingsSection>
      )}

      {adding && <PoolAccountsModal rows={keys.data ?? []} pool={pool} onClose={() => setAdding(false)} />}
    </div>
  );
}

/** No key of a shared pool is one of the user's own provider rows, so none is refused as one — and
 *  neither is the ChatGPT account of a Codex pool of one's own. */
const NO_REFUSALS: PoolRefusals = new Map();

/** What the page has open: the choice of what to add, the sign-in — of one more account, or of one OpenAI
 *  signed out — Add a key, or Replace key for one OpenAI refused. */
type Dialog =
  | { kind: 'choose' }
  | { kind: 'signIn'; login: CodexLogin | null }
  | { kind: 'addKey' }
  | { kind: 'replace'; key: SharedPoolKey };

/**
 * A Codex pool's page (docs/mocks/account-pool-access/), drawn for whoever reads it. Its owner sees each
 * ChatGPT account and API key in it, says who else can use it, and adds and takes out accounts, keys and
 * people. Somebody they added reads the same accounts — since 2026-10-03 their sessions run on them too
 * (pool-credential-select.ts) — without what changes one, may put a key of their own in, and may leave.
 *
 * `own` is the pool as its owner's providers read it — its ChatGPT accounts — and `access` its people,
 * accounts and keys. A pool made on the shared pools page (migration 0321) has only the second, and is
 * drawn the same way with no ChatGPT account in it. What each person may do is the server's
 * (SharedPoolsService, CodexLoginService); this offers only that.
 */
function CodexPoolPage({
  own,
  access,
  signInFirst,
}: {
  own?: ProviderPool;
  access?: SharedPool;
  signInFirst: boolean;
}) {
  const { t } = useLocale();
  const message = useToast();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const pool = own ? (access ? ownPoolWithAccess(own, access, t) : own) : sharedPoolAsProviderPool(access!, t);
  const mine = !access || ownsPool(access);
  const team = useTeam();
  // Whose it is to delete: its owner's, and a team's pool its admins'.
  const deletes = mine || (!!access && runsTeamPool(access));
  const people = !!access && (hasPeople(access) || !!access.team);
  const logins = own ? poolLogins(own) : (access?.logins ?? []);
  const keys = access?.keys ?? [];
  // How many ChatGPT accounts the pool holds, to whoever reads it — what the card says about them is the
  // same for its owner and for the people they added (the accounts run everyone's sessions, and a member
  // may sign one of their own in, migration 0371); null for a pool that cannot hold one at all (a Claude
  // pool).
  const accounts = pool.engine === AgentProvider.CODEX ? logins.length : null;
  // Who may put something in: the pool's owner always, and a member while the pool's own rule for that
  // kind says so (an admin of a shared pool counts as the owner's side of both, migration 0371).
  const mayAddAccount = mine || (!!access && canAddAccount(access));
  const mayAddKey = mine || (!!access && canAddKey(access));
  const [dialog, setDialog] = useState<Dialog | null>(
    signInFirst && logins.length === 0 ? { kind: 'signIn', login: null } : null,
  );
  const at = `${SHARED_POOLS_BASE}/${encodeId(pool.id)}`;
  const refresh = () => void qc.invalidateQueries({ queryKey: ['providers'] });
  const signOut = useMutation({
    mutationFn: (login: CodexLogin) =>
      api(`${codexLoginPath(pool.id)}/account?fingerprint=${encodeURIComponent(login.fingerprint)}`, {
        method: 'DELETE',
      }),
    onSuccess: (_, login) => {
      refresh();
      message.success(t('settings.poolSignedOutToast', { label: loginName(login, t) }));
    },
    onError: (e: Error) => message.error(t('settings.poolSignOutFailed'), e.message),
  });
  const switchKey = useMutation({
    mutationFn: ({ key, enabled }: { key: SharedPoolKey; enabled: boolean }) =>
      api(`${at}/keys/${encodeId(key.id)}`, { method: 'PATCH', body: { enabled } }),
    onSuccess: refresh,
    onError: (e: Error, { enabled }) =>
      message.error(enabled ? t('settings.poolEnableKeyFailed') : t('settings.poolDisableKeyFailed'), e.message),
  });
  const removeKey = useMutation({
    mutationFn: (key: SharedPoolKey) => api(`${at}/keys/${encodeId(key.id)}`, { method: 'DELETE' }),
    onSuccess: (_, key) => {
      refresh();
      message.success(t('settings.poolRemovedKeyToast', { label: key.label }));
    },
    onError: (e: Error) => message.error(t('settings.poolRemoveKeyFailed'), e.message),
  });
  // The way out: its owner deletes it — a pool of their own where its accounts are, one made on the
  // shared pools page where its keys are — and anybody else leaves it.
  const goOut = useMutation({
    mutationFn: () =>
      !deletes
        ? api(`${at}/leave`, { method: 'POST' })
        : api(own ? `/providers/pools/${encodeId(pool.id)}` : at, { method: 'DELETE' }),
    onSuccess: () => {
      refresh();
      message.success(deletes ? t('settings.poolDeletedToast') : t('settings.poolLeftPoolToast', { label: pool.label }));
      navigate('/settings/providers/pools');
    },
    onError: (e: Error) => message.error(deletes ? t('settings.poolDeleteFailed') : t('settings.poolLeaveFailed'), e.message),
  });

  // What deleting it takes off the Orbit server: its ChatGPT sign-ins, its API keys, or both.
  const hasSignIns = !!own && (logins.length > 0 || keys.length === 0);
  const hasApiKeys = !own || keys.length > 0;
  const outNote = access?.team
    ? `Its API keys and ChatGPT sign-ins are deleted from the Orbit server, and nobody in ${team?.name ?? 'the team'} can run on it.`
    : !mine
    ? t('settings.poolLeaveNote')
    : hasSignIns && hasApiKeys
      ? logins.length === 1
        ? t(people ? 'settings.poolDeleteNoteSignInAndKeysShared' : 'settings.poolDeleteNoteSignInAndKeysAlone')
        : t(people ? 'settings.poolDeleteNoteSignInsAndKeysShared' : 'settings.poolDeleteNoteSignInsAndKeysAlone')
      : hasSignIns
        ? logins.length === 1
          ? t(people ? 'settings.poolDeleteNoteSignInShared' : 'settings.poolDeleteNoteSignInAlone')
          : t(people ? 'settings.poolDeleteNoteSignInsShared' : 'settings.poolDeleteNoteSignInsAlone')
        : t(people ? 'settings.poolDeleteNoteKeysShared' : 'settings.poolDeleteNoteKeysAlone');
  const owner = access ? poolOwner(access) : undefined;
  // Who can use it, and what each of them runs on — the first thing said of a pool after what it is.
  const who = access?.team
    ? `Everyone in ${team?.name ?? 'the team'}`
    : !mine
    ? t('settings.poolWhose', { owner: owner?.name ?? '' })
    : people
      ? t('settings.poolMeAndOthers', { count: access!.people.length - 1 })
      : t('settings.poolJustMe');
  const how = !mine
    ? accounts
      ? t('settings.poolHowMemberAccounts')
      : t(access!.ownKeyFirst ? 'settings.poolHowMemberKeysOwnFirst' : 'settings.poolHowMemberKeys')
    : !own
      ? t('settings.poolHowKeys')
      : people
        ? t('settings.poolHowShared')
        : t('settings.poolHowJustMe');

  return (
    <div style={{ maxWidth: 900, margin: '0 auto' }}>
      <Link className="provider-back" to="/settings/providers/pools">
        {t('settings.poolBackAccountPools')}
      </Link>
      <div className="pool-page-head">
        <div style={{ minWidth: 0 }}>
          <div className="pool-page-title">
            <PoolEngineMark pool={pool} size={26} />
            <h1 className="page-title">{pool.label}</h1>
            {people && <span className="re-chip pool-shared-chip">{t('settings.poolChipShared')}</span>}
          </div>
          <div className="pool-sub">
            {t('settings.poolCodexPoolTitle')} · <b>{who}</b> · {!mine && !access?.team && `${t('settings.poolCountPeople', { count: access!.people.length })} · `}
            {availabilityOf(pool, NO_REFUSALS, t)} · {how}
          </div>
        </div>
        {/* One ChatGPT account after another, or a key — what kind is the first thing asked — for anyone
            the pool lets put something in: its owner always, a member while its rule for that kind says so
            (migration 0371). A pool whose people are not read yet signs its owner straight in. */}
        {(mayAddAccount || mayAddKey) && (
          <Button
            variant="primary"
            icon={<PlusOutlined />}
            onClick={() =>
              setDialog(
                !mayAddAccount
                  ? { kind: 'addKey' }
                  : mine && !access
                    ? { kind: 'signIn', login: null }
                    : { kind: 'choose' },
              )
            }
          >
            {mayAddAccount ? t('settings.poolAddAccount') : t('settings.poolAddAKey')}
          </Button>
        )}
      </div>

      <div className="re-card pool-card pool-detail" data-pool={pool.id}>
        <div className="re-head">
          <span className="re-runner">
            {t('settings.poolAccountsHeader')}{(mine || access?.team) && <span className="pool-head-count">{pool.members.length}</span>}
          </span>
          <span className="re-head-sp" />
          <PoolGauge pool={pool} />
        </div>
        <PoolMembers
          pool={pool}
          refusals={NO_REFUSALS}
          // Offered to whoever the pool admits (an admin, or a member the rule lets add) and applied
          // per row: PoolMembers knows the people, and so who may do what to which account.
          loginActions={{
            onSignIn: (login) => setDialog({ kind: 'signIn', login }),
            onSignOut: (login) => signOut.mutate(login),
          }}
          keyActions={{
            onReplace: (key) => setDialog({ kind: 'replace', key }),
            onSwitch: (key, enabled) => switchKey.mutate({ key, enabled }),
            onRemove: (key) => removeKey.mutate(key),
          }}
        />
      </div>

      {access && (
        <WhoCanUseItCard
          pool={access}
          accounts={accounts}
          onAddKey={() => setDialog({ kind: 'addKey' })}
        />
      )}

      {access && <MovePool pool={access} />}

      {/* Nobody leaves a team's pool by itself: they are in it as long as they are in the team. */}
      {(deletes || !access?.team) && (
        <SettingsSection title={t('settings.dangerZone')} danger className="pool-danger">
          <SettingsCard>
            <SettingsRow
              title={deletes ? t('settings.poolDeletePool') : t('settings.poolLeavePool')}
              description={<span className="pool-danger-note">{outNote}</span>}
              control={
                <Popconfirm
                  title={deletes ? t('settings.poolDeleteTitle', { label: pool.label }) : t('settings.poolLeaveTitle', { label: pool.label })}
                  description={outNote}
                  confirmText={deletes ? t('common.delete') : t('settings.poolLeave')}
                  danger
                  onConfirm={() => goOut.mutate()}
                  trigger={
                    <Button danger loading={goOut.isPending}>
                      {deletes ? t('settings.poolDeletePool') : t('settings.poolLeavePool')}
                    </Button>
                  }
                />
              }
            />
          </SettingsCard>
        </SettingsSection>
      )}

      {dialog?.kind === 'choose' && (
        <AddAccountModal
          pool={pool}
          mine={mine}
          accounts={logins.length}
          onClose={() => setDialog(null)}
          onContinue={(kind) => setDialog(kind === 'key' ? { kind: 'addKey' } : { kind: 'signIn', login: null })}
        />
      )}
      {dialog?.kind === 'signIn' && (
        <CodexSignInModal pool={own ?? pool} login={dialog.login} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === 'addKey' && access && <AddKeyModal pool={access} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'replace' && access && (
        <ReplaceKeyModal pool={access} poolKey={dialog.key} onClose={() => setDialog(null)} />
      )}
    </div>
  );
}

/**
 * "Add account" (03-1): which kind goes in — a ChatGPT account of the reader's, which runs the whole
 * pool's sessions (its owner's, or one of the people they added's, migration 0371), or an OpenAI API key,
 * which runs everybody's too — said on the choice rather than found out after. Continue goes on to that
 * kind's own dialog: the sign-in, or Add a key.
 */
function AddAccountModal({
  pool,
  mine,
  accounts,
  onContinue,
  onClose,
}: {
  pool: ProviderPool;
  /** The reader is the pool's owner: the account may be shared with others yet, or already is. */
  mine: boolean;
  /** How many ChatGPT accounts the pool holds already. */
  accounts: number;
  onContinue: (kind: 'chatgpt' | 'key') => void;
  onClose: () => void;
}) {
  const { t } = useLocale();
  const [kind, setKind] = useState<'chatgpt' | 'key'>('chatgpt');
  return (
    <Dialog
      open
      width={500}
      className="pool-dialog"
      title={t('settings.poolAddAccountModalTitle', { label: pool.label })}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" onClick={() => onContinue(kind)}>
            {t('settings.poolContinue')}
          </Button>
        </>
      }
    >
      <RadioGroup<'chatgpt' | 'key'>
        name="add-account-kind"
        className="add-kinds"
        aria-label={t('settings.poolWhatToAddAria')}
        value={kind}
        onValueChange={setKind}
      >
        <Radio value="chatgpt" className="add-kind">
          <ProviderTile slug="openai" label="ChatGPT" size={24} />
          <span>
            <span className="add-kind-t">{t('settings.codexSignInTitle')}</span>
            <span className="add-kind-s">
              {accounts > 0 ? t('settings.poolKindChatGptAnother') : t('settings.poolKindChatGptFirst')}{' '}
              <b>{t('settings.poolKindChatGptBold')}</b>
              {mine ? t('settings.poolKindChatGptMineRest') : t('settings.poolKindChatGptMemberRest')}
            </span>
          </span>
        </Radio>
        <Radio value="key" className="add-kind">
          <span className="add-kind-key" aria-hidden="true">
            <KeyOutlined />
          </span>
          <span>
            <span className="add-kind-t">{t('settings.poolKindKeyTitle')}</span>
            <span className="add-kind-s">
              {t('settings.poolKindKeyLead')} <b>{t('settings.poolKindKeyBold')}</b>
              {t('settings.poolKindKeyRest')}
            </span>
          </span>
        </Radio>
      </RadioGroup>
    </Dialog>
  );
}
