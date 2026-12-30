import { useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { EllipsisOutlined, PlayCircleOutlined, RightOutlined, TeamOutlined } from '@ant-design/icons';
import { api } from '../api';
import { accountIsPaused, usePauseClock } from '../lib/accountPause';
import { AccountHealthLoginLine, AccountHealthProviderLine } from './AccountHealthLine';
import { AccountPauseActions, AccountPauseStatus, type AccountPauseControls } from './AccountPause';
import { isLoginPool, loginLine, type CodexLogin } from '../lib/codexLogin';
import { foldFromAnywhere } from '../lib/foldHead';
import { encodeId, routeId } from '../lib/idCodec';
import { englishTranslator, renderSegments, useLocale, type Translator } from '../lib/locale';
import { currentPlanUsageRows, type PlanUsageDisplayRow } from '../lib/planUsage';
import {
  availableCount,
  formatResetTime,
  memberQuota,
  memberRefusal,
  memberStatus,
  poolHeadline,
  poolRunsCodex,
  type PoolMember,
  type PoolRefusals,
  type ProviderPool,
} from '../lib/providerPools';
import type { ProviderRow } from '../lib/providerAdmin';
import { compactWindowLabel } from '../lib/sessionProviderChoices';
import { windowName } from '../lib/modelPickerCopy';
import {
  allOutOfBudget,
  canAddAccount,
  canPauseAccount,
  canPauseKey,
  canRemoveKey,
  canReplaceKey,
  canSignInAgain,
  canSignOutAccount,
  formatCapReset,
  hasPeople,
  ownsPool,
  poolOwner,
  SHARED_POOLS_BASE,
  type SharedPool,
  type SharedPoolKey,
} from '../lib/sharedPools';
import { useManagesAccount, useTeam } from '../lib/accounts';
import { useIsMobile } from '../lib/useMediaQuery';
import { useToast } from '../lib/toast';
import { CodexSignInModal } from './CodexSignIn';
import { ProviderTile } from './ProviderGallery';
import { PeopleStack, PersonMark, ReplaceKeyModal } from './SharedPool';
import { Button } from './ui/Button';
import { Checkbox } from './ui/Checkbox';
import { useConfirm } from './ui/ConfirmDialog';
import { Dialog } from './ui/Dialog';
import { Input } from './ui/Input';
import { Menu, type MenuItem } from './ui/Menu';
import { MultiSelect } from './ui/MultiSelect';
import { Radio, RadioGroup } from './ui/Radio';
import { Segmented } from './ui/Segmented';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from './ui/Tooltip';

// Which pool cards the user folded or unfolded, by pool id. A card nobody has touched follows the
// window: open on a desktop, where its rows fit, and folded to its head line on a phone.
const FOLD_KEY = 'orbit:providers-pool-fold';

function readFold(): Record<string, boolean> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(FOLD_KEY) ?? '{}');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return Object.fromEntries(Object.entries(raw).filter(([, open]) => typeof open === 'boolean'));
  } catch {
    return {};
  }
}

const resolveT = (t?: Translator['t']): Translator['t'] => (typeof t === 'function' ? t : englishTranslator.t);

/** Whether `pool` is drawn for one of the people its owner added rather than for its owner. A team's is every member's. */
const readByMember = (pool: ProviderPool): boolean => !!pool.shared && !pool.shared.team && !ownsPool(pool.shared);

/** What a pool's members are to whoever reads it: to its owner, accounts — each ChatGPT account and API
 *  key of a Codex pool, each subscription of a Claude one — and to the people they added, what they can
 *  run on: the pool's ChatGPT accounts and its keys, whichever of the two it holds. */
const memberNoun = (pool: ProviderPool, n: number, t?: Translator['t']) => {
  const tr = resolveT(t);
  if (!readByMember(pool)) return tr('settings.poolNounAccounts', { count: n });
  const accounts = pool.members.some((member) => member.login);
  const keys = pool.members.some((member) => member.key);
  if (accounts && keys) return tr('settings.poolNounAccountsAndKeysYouCanRunOn', { count: n });
  return tr(keys ? 'settings.poolNounKeysYouCanRunOn' : 'settings.poolNounAccountsYouCanRunOn', { count: n });
};

/** "2 of 3 accounts available" — "2 of 2 accounts and keys you can run on available" for somebody the
 *  owner added: the members a session could start on right now. */
export const availabilityOf = (pool: ProviderPool, refusals: PoolRefusals, t?: Translator['t']): string => {
  const tr = resolveT(t);
  const available = availableCount(pool, refusals);
  const total = pool.members.length;
  if (!readByMember(pool)) return tr('settings.poolAvailableAccounts', { available: String(available), total });
  const accounts = pool.members.some((member) => member.login);
  const keys = pool.members.some((member) => member.key);
  if (accounts && keys) return tr('settings.poolAvailableAccountsAndKeysYouCanRunOn', { available: String(available), total });
  return tr(keys ? 'settings.poolAvailableKeysYouCanRunOn' : 'settings.poolAvailableAccountsYouCanRunOn', { available: String(available), total });
};

/** The same words for a head line, where a phone drops "accounts" to keep the pool's name. */
function Availability({ pool, refusals }: { pool: ProviderPool; refusals: PoolRefusals }) {
  const { t } = useLocale();
  return <span className="re-summary">{availabilityOf(pool, refusals, t)}</span>;
}

/** The engine a pool runs on, as the session picker draws it: Codex for a shared pool of OpenAI keys and
 *  for a pool of one's own ChatGPT account, Claude for an account pool of Claude keys. */
export function PoolEngineMark({ pool, size = 18 }: { pool: ProviderPool; size?: number }) {
  return poolRunsCodex(pool) ? (
    <ProviderTile slug="openai" label="Codex" size={size} />
  ) : (
    <ProviderTile slug="anthropic" label="Claude" size={size} />
  );
}

/**
 * The head's gauge: the member the next session runs on, by name, with the bar of its tightest window
 * and that window's name ("Weekly 97%") — the pool's real answer, where an average would show half a
 * quota no account has. With no member to run on it says when the first one frees up (the earliest
 * reset, not the latest), and with none that can run at all, why (the server's `unavailable`).
 */
export function PoolGauge({ pool }: { pool: ProviderPool }) {
  const { t, resolved } = useLocale();
  const head = poolHeadline(pool, t);
  // Only a pool of nothing but keys is capped: a ChatGPT account in it is spent, and comes back by the hour.
  const keysOnly = !!pool.shared && !pool.members.some((member) => member.login);
  if (head.kind === 'spent') {
    // A shared pool's keys are capped rather than spent, and come back with the month — unless what
    // stopped them is OpenAI's own out-of-budget mark, which comes back at a date of its own.
    const spent = !keysOnly
      ? t('settings.poolAllSpent')
      : allOutOfBudget(pool.shared!)
        ? t('settings.poolAllOutOfBudget')
        : t('settings.poolAllAtCap');
    return (
      <span className="pool-gauge spent">
        {head.resetsAt ? (
          // One inline run, so the gauge's flex gap doesn't open up inside the sentence.
          <span>
            <span className="pool-wide">{spent} · </span>
            {t('settings.poolResetsWhen', {
              when: keysOnly ? formatCapReset(head.resetsAt, resolved) : formatResetTime(head.resetsAt, Date.now(), resolved, t),
            })}
          </span>
        ) : (
          spent
        )}
      </span>
    );
  }
  if (head.kind === 'none') return <span className="pool-gauge none">{head.reason}</span>;
  const { member, quota } = head;
  return (
    <Tooltip content={t('settings.poolNextSessionStartsOn', { label: member.label })} delay={TEXT_TOOLTIP_DELAY_MS}>
      <span className="pool-gauge">
        {/* A pool of one's own ChatGPT account with one account has nothing to choose between, so it is
            named; holding several, "Next:" says which of them the next session starts on — and once other
            people use the pool, that it is the viewer's next session, theirs running elsewhere. */}
        <span className="pool-gauge-name">
          {pool.shared && hasPeople(pool.shared)
            ? t('settings.poolNextForYou', { label: member.label })
            : member.login && pool.members.length === 1
              ? member.label
              : t('settings.poolNext', { label: member.label })}
        </span>
        {quota ? (
          <>
            <span className={`runner-util ${quota.nearLimit ? 'full' : ''}`}>
              <span className="runner-util-fill" style={{ width: `${quota.percent}%` }} />
            </span>
            <span className={`pool-gauge-pct${quota.nearLimit ? ' near-limit' : ''}`}>
              {`${windowName(compactWindowLabel(quota.label), t)} ${quota.percent}%`}
            </span>
          </>
        ) : (
          // A key with no cap has nothing to fill; an account that reports no quota says so.
          <span className="pool-gauge-none">{member.key ? t('settings.poolNoLimit') : t('settings.poolNoQuotaReported')}</span>
        )}
      </span>
    </Tooltip>
  );
}

const poolPauseEndpoint = (poolId: string, memberId: string) =>
  `/providers/pools/${encodeId(poolId)}/members/${memberId.startsWith('login:') ? encodeURIComponent(memberId) : encodeId(memberId)}/pause`;

const quotaWindows = (member: PoolMember): PlanUsageDisplayRow[] => (member.planUsage ? currentPlanUsageRows(member.planUsage) : []);

/** What pausing `member` takes, or null where this reader may not pause it. `manages`: the account's own pools are theirs to change. */
function pauseOf(pool: ProviderPool, member: PoolMember, manages = true): PauseTarget | null {
  const permitted = !pool.shared ? manages : (member.login
    ? canPauseAccount(pool.shared, member.login)
    : member.key && canPauseKey(pool.shared, member.key));
  if (!permitted) return null;
  return { shared: !!pool.shared && hasPeople(pool.shared), until: member.pausedUntil, endpoint: poolPauseEndpoint(pool.id, member.id),
    windows: quotaWindows(member) };
}

interface PauseTarget {
  shared: boolean;
  until?: string | null;
  endpoint: string;
  windows: PlanUsageDisplayRow[];
}

/**
 * A pool row's actions (docs/mocks/settings-buttons, board 02). The way back for an account that needs
 * one stays a visible button — Resume Now, and the row's `recovery` (Replace key, Re-add key, Sign in
 * again); everything else sits behind a borderless ⋯: pausing first, then the row's `items`, and taking
 * it out (`removal`) last, in red, under a line.
 */
function PoolRowActions({
  name,
  pause,
  recovery,
  items = [],
  removal,
}: {
  name: string;
  pause: PauseTarget | null;
  recovery?: ReactNode;
  items?: MenuItem[];
  removal?: MenuItem;
}) {
  const { t } = useLocale();
  const render = (controls?: AccountPauseControls) => {
    const menu: MenuItem[] = [
      ...(controls
        ? [{ key: 'pause', label: controls.paused ? t('settings.poolChangeDuration') : t('settings.poolPauseEllipsis'), disabled: controls.pending, onSelect: controls.choose }]
        : []),
      ...items,
    ];
    if (removal) menu.push(...(menu.length > 0 ? [{ type: 'separator' as const, key: 'sep' }] : []), removal);
    return (
      <>
        {controls?.paused && (
          <Button size="small" icon={<PlayCircleOutlined />} loading={controls.pending} onClick={controls.resume}>
            {t('settings.poolResumeNow')}
          </Button>
        )}
        {recovery}
        {menu.length > 0 && (
          <Menu
            align="end"
            items={menu}
            trigger={<Button size="small" variant="text" className="pool-more" icon={<EllipsisOutlined />} aria-label={t('settings.moreForItem', { title: name })} />}
          />
        )}
      </>
    );
  };
  return (
    <div className="re-act">
      {pause ? (
        <AccountPauseActions pool shared={pause.shared} name={name} until={pause.until} endpoint={pause.endpoint} windows={pause.windows}>
          {render}
        </AccountPauseActions>
      ) : (
        render()
      )}
    </div>
  );
}

/** One account in a pool: who it is, where it stands, its own gauge, and what can be done about it.
 *  `refusal` is why the pool would no longer admit it (memberRefusal). */
function MemberRow({
  pool,
  member,
  refusal,
  onRemove,
}: {
  pool: ProviderPool;
  member: PoolMember;
  refusal: string | null;
  onRemove?: () => void;
}) {
  const { t, resolved } = useLocale();
  const navigate = useNavigate();
  const manages = useManagesAccount();
  const now = usePauseClock(member.pausedUntil);
  const status = memberStatus({ ...member, pausedUntil: null }, now, refusal, t, resolved);
  const quota = memberQuota(member);
  return (
    <div className={`re-row pool-row${accountIsPaused(member.pausedUntil, now) ? ' account-paused' : ''}`} data-member={member.id}>
      <div className="re-id">
        <ProviderTile slug={member.presetSlug ?? member.slug} label={member.label} size={28} />
        <div style={{ minWidth: 0 }}>
          <Tooltip content={member.label} truncatedOnly align="start">
            <div className="re-name">
              <span className="pool-member-label">{member.label}</span>
              {member.next && !accountIsPaused(member.pausedUntil, now) && <span className="re-chip">{t('settings.poolChipNext')}</span>}
            </div>
          </Tooltip>
          <AccountHealthProviderLine providerId={member.id} />
        </div>
      </div>
      <AccountPauseStatus dot className="pool-status" until={member.pausedUntil} now={now} detail={member.login?.state === 'ACTIVE' ? t('settings.poolSignedIn') : undefined} status={status} />
      <div className="re-quota">
        {quota ? (
          <>
            <div className="re-quota-head">
              <b>{quota.label}</b>
              <span>{quota.percent}%</span>
            </div>
            <div className={`runner-util ${quota.nearLimit ? 'full' : ''}`}>
              <span className="runner-util-fill" style={{ width: `${quota.percent}%` }} />
            </div>
          </>
        ) : (
          <span className="re-quota-none">—</span>
        )}
      </div>
      <PoolRowActions
        name={member.label}
        pause={pauseOf(pool, member, manages)}
        recovery={
          // A refused key is final for the key, not for the account: a new one is the way back, and
          // it is pasted on the provider's own page.
          manages && member.state === 'REFUSED' && (
            <Button size="small" onClick={() => navigate(`/settings/providers/keys/${encodeId(member.id)}`)}>
              {t('settings.poolReaddKey')}
            </Button>
          )
        }
        // Asks nothing: taking an account out is undone by adding it back.
        removal={onRemove && { key: 'remove', label: t('settings.poolRemoveFromPool'), danger: true, onSelect: onRemove }}
      />
      {refusal && <div className="pool-why">{refusal}</div>}
    </div>
  );
}

/** What can be done to a shared pool's key where it is shown — paste a working key over it, switch it
 *  off and on, take it out. Each is offered only to whom the server lets do it. */
export interface KeyActions {
  onReplace?: (key: SharedPoolKey) => void;
  onSwitch?: (key: SharedPoolKey, enabled: boolean) => void;
  onRemove?: (key: SharedPoolKey) => void;
}

/** Whose sessions a credential of a pool shared with people runs, said on its owner's page: since
 *  2026-10-03 a ChatGPT account runs everybody's as a key does (pool-credential-select.ts), so the one
 *  mark says the one thing. What stays the owner's alone — signing an account in or out, adding one — is
 *  said by the actions a member is not offered. */
function RunsFor() {
  const { t } = useLocale();
  return (
    <span className="pool-runs-for all">
      <TeamOutlined />
      {t('settings.poolEveryoneHere')}
    </span>
  );
}

/** One key of a shared pool: whose it is and its fingerprint, where it stands, what the others spent on
 *  it this month against the cap its contributor set, and what the viewer may do about it. `tagged` says
 *  it runs everybody's sessions. */
function KeyRow({
  pool,
  member,
  actions,
  tagged = false,
}: {
  pool: SharedPool;
  member: PoolMember;
  actions: KeyActions;
  tagged?: boolean;
}) {
  const { t, resolved } = useLocale();
  const key = member.key!;
  const now = usePauseClock(member.pausedUntil);
  const status = memberStatus({ ...member, pausedUntil: null }, now, undefined, t, resolved);
  const cap = key.shareCap;
  const spent = key.usage.othersCostUsd;
  const percent = cap === null ? null : cap > 0 ? Math.min(100, Math.round((spent / cap) * 100)) : 100;
  const invalid = key.state === 'INVALID';
  // The contributor's own switch; replacing and removing are theirs and every admin's.
  const replace = invalid && canReplaceKey(pool, key) ? actions.onReplace : undefined;
  const toggle = key.contributor.you ? actions.onSwitch : undefined;
  const remove = canRemoveKey(pool, key) ? actions.onRemove : undefined;
  const [confirm, confirmHolder] = useConfirm();
  return (
    <div className={`re-row pool-row pool-row-key${accountIsPaused(member.pausedUntil, now) ? ' account-paused' : ''}`} data-member={key.id}>
      <div className="re-id">
        <PersonMark pool={pool} userId={key.contributor.userId} name={key.contributor.name} />
        <div style={{ minWidth: 0 }}>
          <Tooltip content={key.label} truncatedOnly align="start">
            <div className="re-name">
              <span className="pool-member-label">{key.label}</span>
              {key.contributor.you && <span className="pool-you">{t('settings.poolYou')}</span>}
              {member.next && !accountIsPaused(member.pausedUntil, now) && <span className="re-chip">{t('settings.poolChipNext')}</span>}
            </div>
          </Tooltip>
          <div className="pool-key-mask">
            {key.contributor.name} · {key.fingerprint}
            {tagged && (
              <>
                {' · '}
                <RunsFor />
              </>
            )}
          </div>
        </div>
      </div>
      <AccountPauseStatus dot className="pool-status" until={member.pausedUntil} now={now} detail={member.login?.state === 'ACTIVE' ? t('settings.poolSignedIn') : undefined} status={status} />
      <div className="re-quota pool-key-money">
        {/* Short on purpose: what the others spent on it, against the cap its contributor set — the
            whole sentence is the cell's tooltip. */}
        <Tooltip
          content={cap === null ? t('settings.poolOthersTooltip') : t('settings.poolOthersTooltipCap', { cap: String(cap) })}
          align="end"
          delay={TEXT_TOOLTIP_DELAY_MS}
        >
          <div className="re-quota-head">
            <b>{t('settings.poolOthers')}</b>
            <span>
              {cap === null ? `$${spent.toFixed(2)}` : t('settings.poolSpentOfCap', { spent: `$${spent.toFixed(2)}`, cap: String(cap) })}
            </span>
          </div>
        </Tooltip>
        {percent !== null && (
          <div className={`runner-util ${percent >= 90 ? 'full' : ''}`}>
            <span className="runner-util-fill" style={{ width: `${percent}%` }} />
          </div>
        )}
      </div>
      <PoolRowActions
        name={key.label}
        pause={canPauseKey(pool, key) ? { shared: hasPeople(pool), until: member.pausedUntil, endpoint: poolPauseEndpoint(pool.id, member.id), windows: quotaWindows(member) } : null}
        recovery={
          replace && (
            <Button size="small" variant="primary" onClick={() => replace(key)}>
              {t('settings.poolReplaceKey')}
            </Button>
          )
        }
        items={
          toggle
            ? [{ key: 'switch', label: key.enabled ? t('settings.poolDisable') : t('settings.poolEnable'), onSelect: () => toggle(key, !key.enabled) }]
            : []
        }
        removal={
          remove && {
            key: 'remove',
            label: t('settings.poolRemoveFromPool'),
            danger: true,
            onSelect: () =>
              void confirm({
                title: t('settings.poolRemoveKeyTitle', { label: key.label }),
                description: t('settings.poolRemoveKeyNote'),
                confirmText: t('settings.poolRemove'),
                danger: true,
                onConfirm: () => remove(key),
              }),
          }
        }
      />
      {confirmHolder}
      {invalid && (
        <div className="pool-why">
          {canReplaceKey(pool, key)
            ? t('settings.poolKeyRejectedReplace')
            : t('settings.poolKeyRejectedAdmins', { name: key.contributor.name })}
        </div>
      )}
    </div>
  );
}

/** What can be done to a Codex pool's ChatGPT account where it is shown: sign it in again once OpenAI
 *  signed it out, and sign it out. Who is offered which is the row's own to say (migration 0371): the
 *  person who signed the account in is the only one who can sign it in again — nobody, an admin
 *  included, has a credential for it — and taking it out is theirs and the pool's admins'.
 *  `canSignInAgain`/`canSignOut` say what this reader may do to THIS account. */
export interface LoginActions {
  onSignIn?: (login: CodexLogin) => void;
  onSignOut?: (login: CodexLogin) => void;
  canSignInAgain?: (login: CodexLogin) => boolean;
  canSignOut?: (login: CodexLogin) => boolean;
}

/** The ChatGPT account a Codex pool runs on: whose it is and its plan, where it stands, each of its
 *  windows with when it resets — and, once OpenAI signed it out, why and the way back. `tagged` says it
 *  runs everyone's sessions here. */
function LoginRow({
  pool,
  member,
  actions,
  tagged = false,
  contributor,
}: {
  pool: ProviderPool;
  member: PoolMember;
  actions: LoginActions;
  tagged?: boolean;
  /** The person who signed it in, when the pool's people are read — named on the row like a key's own. */
  contributor?: { name: string; you: boolean };
}) {
  const { t, resolved } = useLocale();
  const login = member.login!;
  const now = usePauseClock(member.pausedUntil);
  const status = memberStatus({ ...member, pausedUntil: null }, now, undefined, t, resolved);
  const windows = login.usage ? currentPlanUsageRows(login.usage) : [];
  const signedOut = member.state === 'SIGNED_OUT';
  const { onSignIn, onSignOut, canSignInAgain, canSignOut } = actions;
  const signInAgain = signedOut && onSignIn && (canSignInAgain?.(login) ?? true);
  const signOut = onSignOut && (canSignOut?.(login) ?? true);
  // One account the pool: signing it out leaves nothing running on the pool. Holding others, it keeps
  // running on them, and the confirmation says so in the plural when more than one stays.
  const others = pool.members.length - 1;
  const [confirm, confirmHolder] = useConfirm();
  return (
    <div className={`re-row pool-row pool-row-login${accountIsPaused(member.pausedUntil, now) ? ' account-paused' : ''}`} data-member={member.id}>
      <div className="re-id">
        <ProviderTile slug="openai" label="ChatGPT" size={28} />
        <div style={{ minWidth: 0 }}>
          <Tooltip content={member.label} truncatedOnly align="start">
            <div className="re-name">
              <span className="pool-member-label">{member.label}</span>
              {/* With one account there is nothing to choose between, so the mark would say nothing. */}
              {member.next && !accountIsPaused(member.pausedUntil, now) && pool.members.length > 1 && <span className="re-chip">{t('settings.poolChipNext')}</span>}
            </div>
          </Tooltip>
          <AccountHealthLoginLine poolId={pool.id} accountId={member.id.replace(/^login:/, '')} />
          <div className="pool-key-mask">
            {contributor && `${contributor.name} · `}
            {loginLine(login)}
            {tagged && (
              <>
                {' · '}
                <RunsFor />
              </>
            )}
          </div>
        </div>
      </div>
      <AccountPauseStatus dot className="pool-status" until={member.pausedUntil} now={now} detail={member.login?.state === 'ACTIVE' ? t('settings.poolSignedIn') : undefined} status={status} />
      <div className="re-quota pool-login-quota">
        {windows.length > 0 ? (
          windows.map((row) => (
            <div key={row.key} className="pool-login-window">
              <div className="re-quota-head">
                <b>{windowName(row.label, t)}</b>
                <span>{row.percent}%</span>
              </div>
              <div className={`runner-util ${row.nearLimit ? 'full' : ''}`}>
                <span className="runner-util-fill" style={{ width: `${row.percent}%` }} />
              </div>
              {row.window.resetsAt && (
                <div className="pool-login-reset">
                  {t('settings.poolResetsWhen', { when: formatResetTime(row.window.resetsAt, now, resolved, t) })}
                </div>
              )}
            </div>
          ))
        ) : (
          // Nothing has read this account's quota yet — which is not a refusal: it runs.
          <span className="re-quota-none">{t('settings.poolNoQuotaReported')}</span>
        )}
      </div>
      <PoolRowActions
        name={member.label}
        pause={pauseOf(pool, member)}
        recovery={
          signInAgain && (
            <Button size="small" variant="primary" onClick={() => onSignIn!(login)}>
              {t('settings.poolSignInAgain')}
            </Button>
          )
        }
        removal={
          signOut
            ? {
                key: 'signout',
                label: t('settings.poolSignOut'),
                danger: true,
                onSelect: () =>
                  void confirm({
                    title: t('settings.poolSignOutTitle', { label: member.label }),
                    description:
                      others > 0
                        ? t('settings.poolSignOutNoteOthers', { pool: pool.label, count: others })
                        : t('settings.poolSignOutNoteAlone'),
                    confirmText: t('settings.poolSignOut'),
                    danger: true,
                    onConfirm: () => onSignOut!(login),
                  }),
              }
            : undefined
        }
      />
      {confirmHolder}
      {signedOut && (
        <div className="pool-why">
          {signInAgain
            ? t('settings.poolSignedOutReason')
            : t('settings.poolSignedOutReasonNotYours', { name: contributor ? contributor.name : t('settings.poolPersonWhoSignedIn') })}
        </div>
      )}
    </div>
  );
}

/** A pool's members, with what a pool of fewer than two accounts is worth saying about itself. A pool's
 *  keys are KeyRow, with `keyActions` what can be done to them here; its ChatGPT accounts are LoginRow,
 *  with `loginActions` the presses the page offers and — where the pool's people are read — what THIS
 *  reader may do to each account (migration 0371: the person who signed it in signs it in again, and with
 *  the pool's admins takes it out), and whose account each row is. */
export function PoolMembers({
  pool,
  refusals,
  onRemove,
  keyActions,
  loginActions,
}: {
  pool: ProviderPool;
  refusals: PoolRefusals;
  onRemove?: (member: PoolMember) => void;
  keyActions?: KeyActions;
  loginActions?: LoginActions;
}) {
  const { t, segments } = useLocale();
  const [only] = pool.members;
  const { shared } = pool;
  const team = useTeam();
  const login = isLoginPool(pool);
  const tagged = !!shared && ownsPool(shared) && hasPeople(shared);
  // Whose account a row is and what this reader may do to it: the pool's people carry both (their `you`
  // row is the reader). Without them — an own pool whose access is not read yet — the page's own presses
  // stand as they did.
  const actionsFor = (account: CodexLogin): LoginActions =>
    shared
      ? {
          ...loginActions,
          canSignInAgain: (row) => canSignInAgain(shared, row),
          canSignOut: (row) => canSignOutAccount(shared, row),
        }
      : (loginActions ?? {});
  const contributorOf = (account: CodexLogin) => {
    const person = shared?.people.find((row) => row.userId === account.userId);
    return person ? { name: person.name, you: person.you } : undefined;
  };
  return (
    <>
      {/* Every door that takes a provider refuses a pool with nothing in it (the server's
          `unavailable`), so this says that rather than where such a session would run. */}
      {pool.members.length === 0 &&
        (login ? (
          <div className="pool-note">
            {shared?.team
              ? `Nothing in it yet. No session can start on this pool until somebody in ${team?.name ?? 'the team'} adds an API key or signs in with ChatGPT.`
              : !shared || canAddAccount(shared) ? t('settings.poolNoAccountYetYou') : t('settings.poolNoAccountYetOwner')}
          </div>
        ) : (
          <div className="pool-note">
            {shared ? t('settings.poolNoKeysYet') : t('settings.poolNoAccountsYet')}
          </div>
        ))}
      {/* Not of one the pool no longer admits: on its own that account still runs, and in the pool
          it can't. Nor of a ChatGPT account, which is the one a pool of one's own is for. */}
      {pool.members.length === 1 && !shared && !login && !memberRefusal(only, refusals) && (
        <div className="pool-note">
          {renderSegments(segments('settings.poolOneAccountNote', { label: only.label }), { 0: (text) => <b>{text}</b> })}
        </div>
      )}
      {pool.members.map((member) =>
        shared && member.key ? (
          <KeyRow key={member.id} pool={shared} member={member} actions={keyActions ?? {}} tagged={tagged} />
        ) : member.login ? (
          <LoginRow
            key={member.id}
            pool={pool}
            member={member}
            actions={actionsFor(member.login)}
            tagged={tagged}
            contributor={contributorOf(member.login)}
          />
        ) : (
          <MemberRow
            key={member.id}
            pool={pool}
            member={member}
            refusal={memberRefusal(member, refusals)}
            onRemove={onRemove && (() => onRemove(member))}
          />
        ),
      )}
    </>
  );
}

function PoolCard({
  pool,
  refusals,
  collapsed,
  onToggle,
  keyActions,
  loginActions,
}: {
  pool: ProviderPool;
  refusals: PoolRefusals;
  collapsed: boolean;
  onToggle: () => void;
  keyActions?: KeyActions;
  loginActions?: LoginActions;
}) {
  const { t } = useLocale();
  // Folded cards have no member rows to refresh the catalogue when a pause ends.
  usePauseClock(pool.members.flatMap((member) => accountIsPaused(member.pausedUntil) ? [member.pausedUntil!] : []).sort()[0]);
  const { shared } = pool;
  const member = readByMember(pool);
  const people = !!shared && (hasPeople(shared) || !!shared.team);
  return (
    <div className={`re-card pool-card${collapsed ? ' collapsed' : ''}`} data-pool={pool.id}>
      {/* As a runner card's head: a press anywhere on it — the space after the name, the gauge —
          is the toggle's (foldFromAnywhere), and Manage → stays its own. */}
      <div className="re-head" onClick={foldFromAnywhere(onToggle)}>
        <button className="re-toggle" type="button" aria-expanded={!collapsed} onClick={onToggle}>
          <span className={`re-chev pool-chev${collapsed ? '' : ' open'}`} aria-hidden="true">
            <RightOutlined />
          </span>
          <PoolEngineMark pool={pool} />
          <span className="re-runner">{pool.label}</span>
          {people && <span className="re-chip pool-shared-chip">{t('settings.poolChipShared')}</span>}
          {/* A Codex pool its owner keeps to themselves says so, with how many of its accounts are left to
              run on; shared, it wears SHARED and its people instead. Somebody they added reads whose it
              is and what they can run on there — the pool's ChatGPT accounts and its keys alike. */}
          {member ? (
            <span className="re-summary">
              {t('settings.poolWhose', { owner: poolOwner(shared!)?.name ?? '' })} · {pool.members.length} {memberNoun(pool, pool.members.length, t)}
            </span>
          ) : poolRunsCodex(pool) && !people ? (
            <span className="re-summary">{t('settings.poolJustMe')} · {availabilityOf(pool, refusals, t)}</span>
          ) : (
            <Availability pool={pool} refusals={refusals} />
          )}
        </button>
        <span className="re-head-sp" />
        {people && !member && <PeopleStack pool={shared!} />}
        {/* Open, a pool of one account that can run has that account's row right under the head saying
            the same, so the head leaves its name and bar out; folded, the head is all there is to read,
            and why nothing can run, or when it frees up, is the head's to say. */}
        {!member && (collapsed || pool.members.length !== 1 || poolHeadline(pool, t).kind !== 'next') && <PoolGauge pool={pool} />}
        <Link className="re-manage" to={`/settings/providers/pools/${encodeId(pool.id)}`} aria-label={t('settings.poolManageLabel', { label: pool.label })}>
          <span className="pool-wide">{t('settings.poolManage')} </span>→
        </Link>
      </div>
      {!collapsed && (
        <PoolMembers pool={pool} refusals={refusals} keyActions={keyActions} loginActions={loginActions} />
      )}
    </div>
  );
}

/**
 * Infrastructure's last section: the user's account pools — several Claude subscriptions
 * under one name, each session starting on the one whose quota resets soonest, or a Codex pool of their own
 * that runs on their ChatGPT account — and the shared pools they are in, several people's OpenAI keys
 * under one name (sharedPoolAsProviderPool). Below the machines' engines (one machine's login) and the
 * API keys (what an account pool is made of), whose verdicts say which accounts a pool would no
 * longer admit (`refusals`, poolRefusals). Another pool is made from the page's Add, as a machine and a
 * key are (NewPoolModal); a key OpenAI refused is replaced from its card, and an account OpenAI signed
 * out is signed in again from it — each taken out on the pool's own page.
 */
export function AccountPools({
  pools,
  refusals,
  action,
}: {
  pools: ProviderPool[];
  refusals: PoolRefusals;
  /** On the heading's right: Settings' pools page puts New pool there. */
  action?: ReactNode;
}) {
  const { t } = useLocale();
  const isMobile = useIsMobile();
  const [replacing, setReplacing] = useState<{ pool: SharedPool; key: SharedPoolKey } | null>(null);
  /** The dialog for one of these pools: adding an account, or putting back one OpenAI signed out. */
  const [signingIn, setSigningIn] = useState<{ pool: ProviderPool; login: CodexLogin | null } | null>(null);
  const [fold, setFold] = useState<Record<string, boolean>>(readFold);
  const toggle = (id: string, open: boolean) =>
    setFold((prev) => {
      const next = { ...prev, [id]: !open };
      try {
        localStorage.setItem(FOLD_KEY, JSON.stringify(next));
      } catch {
        // Private mode / full quota: the fold still works, it just won't outlive the page.
      }
      return next;
    });

  return (
    <div className="re-sec pool-sec">
      <div className="re-sec-head">
        <h3>{t('settings.providersAccountPools')}</h3>
        <span className="re-sec-sub">
          {t('settings.providersAccountPoolsDetail')}
        </span>
        {action && <span className="pool-sec-action">{action}</span>}
      </div>
      {pools.map((pool) => {
        const open = fold[pool.id] ?? !isMobile;
        const { shared } = pool;
        return (
          <PoolCard
            key={pool.id}
            pool={pool}
            refusals={refusals}
            collapsed={!open}
            onToggle={() => toggle(pool.id, open)}
            keyActions={shared && { onReplace: (key) => setReplacing({ pool: shared, key }) }}
            loginActions={{ onSignIn: (login) => setSigningIn({ pool, login }) }}
          />
        );
      })}
      {replacing && (
        <ReplaceKeyModal pool={replacing.pool} poolKey={replacing.key} onClose={() => setReplacing(null)} />
      )}
      {signingIn && (
        <CodexSignInModal pool={signingIn.pool} login={signingIn.login} onClose={() => setSigningIn(null)} />
      )}
    </div>
  );
}

/** What a row of the account picker says about joining: the server's admission verdict, or why the
 *  question doesn't arise. */
function admissionOf(row: ProviderRow, inPool: boolean, t: Translator['t']): { ok: boolean; why: string } {
  if (inPool) return { ok: false, why: t('settings.poolAlreadyInPool') };
  if (row.poolRefusal === null) return { ok: true, why: t('settings.poolAdmissionClaudeSub') };
  return { ok: false, why: row.poolRefusal?.message ?? t('settings.poolAdmissionUnknown') };
}

/**
 * Pick the accounts for a new pool, or one more for an existing one. Every key the user has is
 * listed with the server's verdict on it, and one that could never be chosen from a pool — a
 * metered API key, an endpoint other than api.anthropic.com — is disabled with the reason on its
 * row. Letting it in would not fail: it would sit in the pool, never picked, with nothing to say why.
 */
export function PoolAccountsModal({
  rows,
  pool,
  onClose,
}: {
  rows: ProviderRow[];
  /** The pool to add to; absent to create one. */
  pool?: ProviderPool;
  onClose: () => void;
}) {
  const { t } = useLocale();
  const message = useToast();
  const qc = useQueryClient();
  const listed = accountPicks(rows, t, pool);
  const [label, setLabel] = useState(() => t('settings.poolDefaultClaudeName'));
  // A new pool starts with every account that can join; adding to one starts from none.
  const [picked, setPicked] = useState<string[]>(() =>
    pool ? [] : listed.filter((entry) => entry.ok).map((entry) => entry.row.id),
  );

  const save = useMutation({
    mutationFn: async () => {
      if (!pool) {
        await api('/providers/pools', { method: 'POST', body: { label: label.trim(), providerIds: picked } });
        return;
      }
      for (const providerId of picked) {
        await api(`/providers/pools/${encodeId(pool.id)}/members`, { method: 'POST', body: { providerId } });
      }
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['providers'] });
      message.success(pool ? t('settings.poolAddedTo', { label: pool.label }) : t('settings.poolCreated'));
      onClose();
    },
    onError: (e: Error) => {
      // A partial add still changed the pool.
      void qc.invalidateQueries({ queryKey: ['providers'] });
      message.error(pool ? t('settings.poolAddAccountFailed') : t('settings.poolCreateFailed'), e.message);
    },
  });

  return (
    <Dialog
      open
      className="pool-dialog"
      title={pool ? t('settings.poolAddAccountToTitle', { label: pool.label }) : t('settings.poolCreateTitle')}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button
            variant="primary"
            disabled={picked.length === 0 || (!pool && !label.trim())}
            loading={save.isPending}
            onClick={() => save.mutate()}
          >
            {pool ? t('settings.providersAdd') : t('settings.poolCreateButton')}
          </Button>
        </>
      }
    >
      {!pool && (
        <label className="pool-name">
          <span>{t('settings.name')}</span>
          <Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} />
        </label>
      )}
      <AccountPickList listed={listed} picked={picked} onPick={setPicked} />
    </Dialog>
  );
}

/** Every key the user has, as a row of the account picker, with the server's verdict on it — joinable
 *  first, then the refusals the picker exists to explain, then what `pool` holds already. */
function accountPicks(rows: ProviderRow[], t: Translator['t'], pool?: ProviderPool) {
  // Both lists carry public ids, but compared canonically: a pool member is a key row by identity.
  const members = new Set(pool?.members.map((member) => routeId(member.id)) ?? []);
  const rank = (entry: { ok: boolean; member: boolean }) => (entry.ok ? 0 : entry.member ? 2 : 1);
  return rows
    .map((row) => {
      const member = members.has(routeId(row.id));
      return { row, member, ...admissionOf(row, member, t) };
    })
    .sort((a, b) => rank(a) - rank(b));
}

function AccountPickList({
  listed,
  picked,
  onPick,
}: {
  listed: ReturnType<typeof accountPicks>;
  picked: string[];
  onPick: (update: (prev: string[]) => string[]) => void;
}) {
  return (
    <div className="pool-pick-list">
      {listed.map(({ row, member, ok, why }) => (
        <label key={row.id} className={`pool-pick${ok ? '' : ' off'}`} data-provider={row.id}>
          <Checkbox
            checked={member || picked.includes(row.id)}
            disabled={!ok}
            onCheckedChange={(checked) =>
              onPick((prev) => (checked ? [...prev, row.id] : prev.filter((id) => id !== row.id)))
            }
          />
          <ProviderTile slug={row.presetSlug ?? row.slug} label={row.label} size={24} />
          <span className="pool-pick-text">
            <span className="pool-pick-name">{row.label}</span>
            <span className={`pool-pick-why${ok || member ? '' : ' refused'}`}>{why}</span>
          </span>
        </label>
      ))}
    </div>
  );
}

/**
 * "New pool": the engine it runs, its name, and who can use it. A Codex pool for "Just me" runs on the
 * user's own ChatGPT account: it is theirs alone, and its accounts go in from "Add account" on its page,
 * whose dialog opens the moment the pool exists (migration 0323). Shared, a Codex pool holds OpenAI
 * API keys that each person pastes on its page once it exists: whoever makes it adds people by the email
 * of their Orbit account, and says whether they may put keys of their own in. A Claude pool is the
 * user's own Claude subscriptions, picked here the way "Create a pool" picks them.
 */
export function NewPoolModal({ rows, onClose }: { rows: ProviderRow[]; onClose: () => void }) {
  const { t } = useLocale();
  const message = useToast();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const team = useTeam();
  const [engine, setEngine] = useState<'claude' | 'codex'>('codex');
  // A team's pool is its members', all of them: there is nobody to choose.
  const [chosen, setWho] = useState<'me' | 'people'>('me');
  const who = team ? 'team' : chosen;
  // Untouched, the name follows the engine and who it is for.
  const [label, setLabel] = useState<string | null>(null);
  const name = label ?? (engine === 'claude' ? t('settings.poolDefaultClaudeName') : who === 'me' ? t('settings.poolDefaultCodexMeName') : t('settings.poolDefaultCodexSharedName'));
  const [emails, setEmails] = useState<string[]>([]);
  // An address typed but not yet turned into a tag still counts.
  const [typing, setTyping] = useState('');
  const [canAdd, setCanAdd] = useState(true);
  const listed = accountPicks(rows, t);
  const [picked, setPicked] = useState<string[]>(() =>
    listed.filter((entry) => entry.ok).map((entry) => entry.row.id),
  );

  const create = useMutation({
    mutationFn: async (): Promise<{ id?: string; missed: string[]; signIn?: boolean }> => {
      if (engine === 'claude') {
        await api('/providers/pools', { method: 'POST', body: { label: name.trim(), providerIds: picked } });
        return { missed: [] };
      }
      if (who === 'me') {
        // Its one account goes in by signing in, on the page it opens to.
        const pool = await api<ProviderPool>('/providers/pools', {
          method: 'POST',
          body: { label: name.trim(), engine: 'codex' },
        });
        return { id: pool.id, missed: [], signIn: true };
      }
      const pool = await api<SharedPool>(SHARED_POOLS_BASE, { method: 'POST', body: { label: name.trim() } });
      const at = `${SHARED_POOLS_BASE}/${encodeId(pool.id)}`;
      const missed: string[] = [];
      if (who === 'people') {
        const people = [...new Set([...emails, typing].map((email) => email.trim()).filter(Boolean))];
        for (const email of people) {
          // One unknown address doesn't undo the pool or the rest: it is named once they are in.
          await api(`${at}/people`, { method: 'POST', body: { email } }).catch((e: Error) =>
            missed.push(`${email} (${e.message})`),
          );
        }
        if (!canAdd) await api(at, { method: 'PATCH', body: { membersCanAdd: false } });
      }
      return { id: pool.id, missed };
    },
    onSuccess: ({ id, missed, signIn }) => {
      void qc.invalidateQueries({ queryKey: ['providers'] });
      if (missed.length) message.warning(t('settings.poolCreatedMissed', { missed: missed.join(', ') }));
      else message.success(t('settings.poolCreated'));
      onClose();
      // Where its first key goes in — or where its account is signed in, straight away.
      if (id) navigate(`/settings/providers/pools/${encodeId(id)}`, signIn ? { state: { signIn: true } } : undefined);
    },
    onError: (e: Error) => {
      void qc.invalidateQueries({ queryKey: ['providers'] });
      message.error(t('settings.poolCreateFailed'), e.message);
    },
  });

  return (
    <Dialog
      open
      width={520}
      className="pool-dialog"
      title={t('settings.poolNewTitle')}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button
            variant="primary"
            disabled={!name.trim() || (engine === 'claude' && picked.length === 0)}
            loading={create.isPending}
            onClick={() => create.mutate()}
          >
            {t('settings.poolCreateButton')}
          </Button>
        </>
      }
    >
      <div className="np-field">
        <span className="np-field-l">{t('settings.poolEngineLabel')}</span>
        <Segmented<'claude' | 'codex'>
          className="np-engine"
          aria-label={t('settings.poolEngineLabel')}
          value={engine}
          onValueChange={setEngine}
          options={[
            {
              value: 'claude',
              label: (
                <>
                  <ProviderTile slug="anthropic" label="Claude" size={16} /> Claude
                </>
              ),
            },
            {
              value: 'codex',
              label: (
                <>
                  <ProviderTile slug="openai" label="Codex" size={16} /> Codex
                </>
              ),
            },
          ]}
        />
        <div className="np-field-h">
          {team
            ? 'A Codex pool runs on the ChatGPT accounts and OpenAI API keys its members add. A Claude pool is made of the team’s Anthropic API keys.'
            : t('settings.poolEngineHint')}
        </div>
      </div>
      <label className="np-field">
        <span className="np-field-l">{t('settings.name')}</span>
        <Input value={name} onChange={(e) => setLabel(e.target.value)} maxLength={60} />
      </label>
      {engine === 'codex' && team ? (
        <div className="np-field">
          <span className="np-field-l">{t('settings.poolWhoCanUseIt')}</span>
          <div className="np-field-h">Everyone in {team.name}. Each member can add an API key or a ChatGPT account of their own once the pool exists.</div>
        </div>
      ) : engine === 'codex' ? (
        <div className="np-field">
          <span className="np-field-l">{t('settings.poolWhoCanUseIt')}</span>
          <RadioGroup<'me' | 'people'> name="new-pool-who" aria-label={t('settings.poolWhoCanUseIt')} value={chosen} onValueChange={setWho}>
            <Radio value="me">{t('settings.poolJustMe')}</Radio>
            <Radio value="people">{t('settings.poolMeAndPeople')}</Radio>
          </RadioGroup>
          {who === 'me' && (
            <div className="np-field-h">
              {t('settings.poolJustMeHint')}
            </div>
          )}
          {who === 'people' && (
            <>
              <MultiSelect
                mode="tags"
                className="np-people"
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
                placeholder={t('settings.poolEmailsPlaceholder')}
                aria-label={t('settings.poolPeopleToAddAria')}
              />
              <div className="np-field-h">
                {t('settings.poolSharedNewHint')}
              </div>
              <Checkbox checked={canAdd} onCheckedChange={setCanAdd} className="np-can-add">
                {t('settings.poolCanAddOwnKeysShort')}
              </Checkbox>
            </>
          )}
        </div>
      ) : (
        <div className="np-field">
          <span className="np-field-l">{t('settings.poolAccountsHeader')}</span>
          <AccountPickList listed={listed} picked={picked} onPick={setPicked} />
        </div>
      )}
    </Dialog>
  );
}

/** At the top of the keys list, while there is something to pool and no pool yet. */
export function PoolHint({ rows, eligible }: { rows: ProviderRow[]; eligible: number }) {
  const { t, segments } = useLocale();
  const [open, setOpen] = useState(false);
  return (
    <div className="pool-hint">
      <span>
        {renderSegments(segments('settings.poolHintEligible', { count: String(eligible) }), { 0: (text) => <b>{text}</b> })}
      </span>
      <Button size="small" variant="primary" onClick={() => setOpen(true)}>
        {t('settings.poolCreateAPool')}
      </Button>
      {open && <PoolAccountsModal rows={rows} onClose={() => setOpen(false)} />}
    </div>
  );
}
