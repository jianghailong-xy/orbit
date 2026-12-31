import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CheckOutlined, ExclamationOutlined } from '@ant-design/icons';
import {
  MAIN_CHECKOUT_CARD_VISIBLE_FILES,
  MAIN_CHECKOUT_FILE_LIMIT,
  MAIN_CHECKOUT_REFUSAL_CODES,
  mainCheckoutBarStatus,
  mainCheckoutCardHandled,
  mainCheckoutCardHandledCopy,
  mainCheckoutCardTitle,
  mainCheckoutCopy,
  mainCheckoutIdentityAnswered,
  mainCheckoutIdentityCopy,
  mainCheckoutIdentityFieldError,
  mainCheckoutIdentityNote,
  mainCheckoutMoreFiles,
  mainCheckoutPushLabel,
  mainCheckoutResultLine,
  mainCheckoutReviewAndCommit,
  mainCheckoutTruncatedNote,
  shortSha,
  type MainCheckoutActionRequest,
  type MainCheckoutActionResult,
  type MainCheckoutChangedNotice,
  type MainCheckoutLinkAction,
  type MainCheckoutRepoHealth,
  type MainCheckoutResultNotice,
} from '@orbit/shared';
import { heldWork } from '../lib/landingHold';
import {
  askAboutChanges,
  askCombine,
  rescueSessionPrompt,
  askRebasePush,
  useMainCheckoutHost,
  useMainCheckoutResults,
  type MainCheckoutHost,
} from '../lib/mainCheckout';
import { renderSegments, useLocale } from '../lib/locale';
import { dateLocales } from '../lib/timeWords';
import { getMainCheckout } from '../api';
import { checkedAgo, MainCheckoutCommitDrawer, mainCheckoutQueryKey } from './MainCheckoutDrawer';
import { CommitList } from './SessionCommits';
import { Input } from './ui/Input';
import { Menu } from './ui/Menu';
import { Tooltip } from './ui/Tooltip';

const LEFT_KEY = 'mck-card-left:';

/** Board 01 B: the end of a worktree turn found new or changed files in the main checkout. The person decides whose
 *  they are — this session's (Move), main's (Review and commit), or nobody's yet (⋯). Once a later result line took
 *  them, or the checkout no longer holds them, the card stays as history with one muted line and no actions. */
export function MainCheckoutCard({ notice, seq }: { notice: MainCheckoutChangedNotice; seq?: number }) {
  const { t, segments } = useLocale();
  const copy = mainCheckoutCopy(t);
  const host = useMainCheckoutHost();
  const transcript = useMainCheckoutResults();
  const writtenAt = seq === undefined ? undefined : transcript.writtenAt.get(seq);
  const handled = mainCheckoutCardHandled(
    notice,
    transcript.results.filter((r) => seq === undefined || r.seq > seq).map((r) => r.result),
    host?.health,
    writtenAt ? (Date.now() - Date.parse(writtenAt)) / 1000 : null,
  );
  const leftKey = `${LEFT_KEY}${host?.sessionId ?? ''}:${notice.fingerprint}`;
  const [left, setLeft] = useState(() => {
    try {
      return localStorage.getItem(leftKey) === '1';
    } catch {
      return false;
    }
  });
  const leave = () => {
    setLeft(true);
    try {
      localStorage.setItem(leftKey, '1');
    } catch {
      // the card only stays folded for this view
    }
  };
  const shown = notice.files.slice(0, MAIN_CHECKOUT_CARD_VISIBLE_FILES);
  const hidden = notice.fileCount - shown.length;
  const branch = notice.branch ?? 'HEAD';
  const actions = !!host?.actionsSupported;
  // A handled card keeps its buttons where they were, unpressable.
  const busy = !!host?.inFlight || !!handled;
  const canMove = actions && !!host?.sessionId && !!host?.sessionBranch;
  return (
    <div className="mck-card" data-seq={seq}>
      <div className="mck-card-head">
        <span className="mck-card-icon" aria-hidden="true">
          !
        </span>
        <div className="mck-card-heading">
          <div className="mck-card-title">{mainCheckoutCardTitle(notice.fileCount, notice.truncated, t)}</div>
          <div className="mck-card-sub">
            {/* mainCheckoutCardSubtitle, its path and branch read as code, as on the board. */}
            {renderSegments(
              notice.branch
                ? segments('projects.checkoutCardWhere', { root: notice.root, branch: notice.branch })
                : segments('projects.checkoutCardWhereNoBranch', { root: notice.root }),
              { 0: asCode, 1: asCode },
            )}
          </div>
        </div>
      </div>
      <div className="mck-card-files">
        {shown.map((f) => (
          // The span takes the pointer while the row is disabled, so its path still shows whole.
          <Tooltip key={f.path} content={actions && !handled ? t('projects.checkoutReviewFile', { path: f.path }) : f.path} mono align="start">
            <span style={{ display: 'block' }}>
              <button
                type="button"
                className="mck-file"
                disabled={!actions || !!handled}
                onClick={() => host?.openReview(f.path)}
              >
                <span className={`mck-file-st st-${f.status.toLowerCase()}`}>{f.status}</span>
                <span className="mck-file-path">{f.path}</span>
                <FileStat file={f} />
              </button>
            </span>
          </Tooltip>
        ))}
        {hidden > 0 && <div className="mck-card-more">{mainCheckoutMoreFiles(hidden, t)}</div>}
        {notice.truncated && <div className="mck-card-more">{mainCheckoutTruncatedNote(MAIN_CHECKOUT_FILE_LIMIT, t)}</div>}
      </div>
      {actions && !left && (
        <div className="mck-card-actions">
          <div className="mck-card-buttons">
            {canMove && (
              <button
                type="button"
                className="mck-btn mck-btn-primary"
                disabled={busy}
                onClick={() =>
                  host!.move({
                    root: notice.root,
                    fingerprint: notice.fingerprint,
                    files: notice.files.map((f) => f.path),
                    targetSessionId: host!.sessionId!,
                  })
                }
              >
                {copy.moveToThisWorktree}
              </button>
            )}
            <button type="button" className="mck-btn" disabled={busy} onClick={() => host!.openReview()}>
              {mainCheckoutReviewAndCommit(branch, t)}
            </button>
            <Menu
              side="bottom"
              align="end"
              disabled={!!handled}
              popupClassName="mck-menu"
              items={[
                {
                  key: 'rescue',
                  disabled: busy,
                  textValue: copy.saveAndClean,
                  label: <MenuRow label={copy.saveAndClean} hint={copy.saveAndCleanHint} />,
                  onSelect: () => host!.rescue({ root: notice.root, fingerprint: notice.fingerprint }),
                },
                ...(host!.askAgent
                  ? [
                      {
                        key: 'ask',
                        textValue: copy.askAgent,
                        label: <MenuRow label={copy.askAgent} hint={copy.askAgentHint} />,
                        onSelect: () => host!.askAgent!(askAboutChanges(notice, t)),
                      },
                    ]
                  : []),
                { key: 'leave', label: copy.leaveAsIs, onSelect: leave },
              ]}
              trigger={
                <button type="button" className="mck-btn mck-btn-more" aria-label={copy.moreActions}>
                  ⋯
                </button>
              }
            />
          </div>
          {canMove && !handled && <div className="mck-card-hint">{renderSegments(
              segments('projects.checkoutMoveHint', { branch: host!.sessionBranch! }),
              { 0: asCode },
            )}</div>}
          {handled && <div className="mck-card-hint mck-card-handled">{mainCheckoutCardHandledCopy(t)[handled]}</div>}
        </div>
      )}
      {handled && (!actions || left) && (
        <div className="mck-card-actions mck-card-handled">{mainCheckoutCardHandledCopy(t)[handled]}</div>
      )}
    </div>
  );
}

const asCode = (children: ReactNode): ReactNode => <code>{children}</code>;

function MenuRow({ label, hint }: { label: string; hint: string }) {
  return (
    <span className="mck-menu-row">
      <span className="mck-menu-label">{label}</span>
      <span className="mck-menu-hint">{hint}</span>
    </span>
  );
}

function FileStat({ file }: { file: { binary?: boolean; additions?: number; deletions?: number } }) {
  const { t } = useLocale();
  if (file.binary) return <span className="mck-file-stat session-file-bin">{t('projects.checkoutBinary')}</span>;
  return (
    <span className="mck-file-stat">
      {!!file.additions && <span className="add">+{file.additions}</span>}
      {!!file.deletions && <span className="del">−{file.deletions}</span>}
    </span>
  );
}

/** Board 03: one action's outcome, as a line of the conversation it was pressed in. */
export function MainCheckoutResultRow({
  notice,
  seq,
  isolated = true,
  identityHost,
}: {
  notice: MainCheckoutResultNotice;
  seq?: number;
  isolated?: boolean;
  /** What answers a GIT_IDENTITY_MISSING line where no MainCheckoutCtx is provided (the review drawer). */
  identityHost?: MainCheckoutHost;
}) {
  const { t, resolved } = useLocale();
  const host = useMainCheckoutHost();
  const answerer = host ?? identityHost ?? null;
  const transcript = useMainCheckoutResults();
  const r = notice.result;
  // The target session's title is only in the server's words: `into the worktree of “…”`.
  const targetTitle = /into the worktree of “([\s\S]*?)”\. /.exec(notice.notice)?.[1];
  const line = mainCheckoutResultLine(r, {
    sessionId: host?.sessionId, targetTitle, isolated, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  }, t);
  // A missing git identity is asked for under its line, until a set_identity written after it saved one.
  const asksIdentity =
    r.code === 'GIT_IDENTITY_MISSING' &&
    !!notice.retry &&
    !!answerer?.setIdentity &&
    answerer.actionsSupported &&
    !mainCheckoutIdentityAnswered(
      r,
      transcript.results.filter((x) => seq === undefined || x.seq > seq).map((x) => x.result),
    );
  // In English the server's own words win, the lead and link are the same. Another language writes the line again from
  // the result, unless it is an outcome this client does not know.
  const known = r.status === 'done' || (!!r.code && MAIN_CHECKOUT_REFUSAL_CODES.includes(r.code));
  const text = resolved === 'en' || !known ? notice.notice || line.text : line.text;
  const lead = text.startsWith(line.lead) ? line.lead : '';
  const link = line.link ? linkHandler(line.link.action, r, host, t) : null;
  // A link the sentence already says (MOVE_CONFLICT's "ask the agent to combine them") is drawn in place; any other
  // follows the sentence.
  const rest = text.slice(lead.length);
  const inline = link && line.link ? rest.lastIndexOf(line.link.label) : -1;
  const linkButton = link && line.link && (
    <button type="button" className="mck-link" onClick={link}>
      {line.link.label}
    </button>
  );
  const row = (
    <div className={`mck-result mck-result-${line.tone}`} data-seq={seq}>
      <span className="mck-result-icon" aria-hidden="true">
        {line.tone === 'ok' ? <CheckOutlined /> : <ExclamationOutlined />}
      </span>
      <span className="mck-result-text">
        {lead && <strong>{lead}</strong>}
        {inline >= 0 ? (
          <>
            {withCode(rest.slice(0, inline), r)}
            {linkButton}
            {withCode(rest.slice(inline + line.link!.label.length), r)}
          </>
        ) : (
          <>
            {withCode(rest, r)}
            {linkButton && <> {linkButton}</>}
          </>
        )}
      </span>
    </div>
  );
  const later = transcript.results.some((x) => seq !== undefined && x.seq > seq && x.result.kind === 'push' && x.result.root === r.root);
  if (r.code === 'BRANCH_HELD' && answerer?.pushAnyway && answerer.actionsSupported && !later) {
    return (
      <>
        {row}
        <div className="mck-push-anyway">
          <span>{mainCheckoutPushCost(r, t)}</span>
          <button type="button" className="mck-btn" disabled={!!answerer.inFlight} onClick={answerer.pushAnyway}>
            {t('projects.holdPushAnyway')}
          </button>
        </div>
      </>
    );
  }
  if (!asksIdentity) return row;
  return (
    <>
      {row}
      <MainCheckoutIdentityForm result={r} retry={notice.retry!} host={answerer!} />
    </>
  );
}

/** What pushing to a held branch costs the landing that holds it. */
export function mainCheckoutPushCost(r: MainCheckoutActionResult, t: ReturnType<typeof useLocale>['t']): string {
  const upstream = r.upstream ?? '';
  return t('projects.holdPushCost', {
    branch: upstream.slice(upstream.indexOf('/') + 1), work: heldWork(r.heldFor ?? { title: null, private: false }, t),
  });
}

/** Under a GIT_IDENTITY_MISSING line: git's name and email for that repository, empty unless git already has one of them
 *  (never guessed from the Orbit account). Saving sends set_identity, then the refused action again. */
export function MainCheckoutIdentityForm({
  result,
  retry,
  host,
}: {
  result: MainCheckoutActionResult;
  retry: Omit<MainCheckoutActionRequest, 'requestId'>;
  host: MainCheckoutHost;
}) {
  const { t } = useLocale();
  const copy = mainCheckoutIdentityCopy(t);
  const [name, setName] = useState(result.identityName ?? '');
  const [email, setEmail] = useState(result.identityEmail ?? '');
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const nameError = tried ? mainCheckoutIdentityFieldError('name', name, t) : null;
  const emailError = tried ? mainCheckoutIdentityFieldError('email', email, t) : null;
  if (saved) return null;
  const busy = saving || !!host.inFlight;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (mainCheckoutIdentityFieldError('name', name) || mainCheckoutIdentityFieldError('email', email)) return;
    setSaving(true);
    setRefusal(null);
    try {
      const answer = await host.setIdentity!({ name: name.trim(), email: email.trim(), retry });
      if (!mounted.current) return;
      if (answer?.status === 'done') setSaved(true);
      else if (answer) setRefusal(mainCheckoutResultLine(answer, {}, t).text);
    } finally {
      if (mounted.current) setSaving(false);
    }
  };

  return (
    <form className="mck-identity" onSubmit={(e) => void submit(e)} noValidate>
      <div className="mck-identity-fields">
        <label className="mck-identity-field">
          <span className="mck-identity-label">{copy.name}</span>
          <Input
            size="small"
            value={name}
            onChange={(e) => setName(e.target.value)}
            invalid={!!nameError}
            disabled={saving}
            autoComplete="name"
            aria-describedby={nameError ? 'mck-identity-name-error' : undefined}
          />
          {nameError && (
            <span className="mck-identity-error" id="mck-identity-name-error" role="alert">
              {nameError}
            </span>
          )}
        </label>
        <label className="mck-identity-field">
          <span className="mck-identity-label">{copy.email}</span>
          <Input
            size="small"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            invalid={!!emailError}
            disabled={saving}
            autoComplete="email"
            aria-describedby={emailError ? 'mck-identity-email-error' : undefined}
          />
          {emailError && (
            <span className="mck-identity-error" id="mck-identity-email-error" role="alert">
              {emailError}
            </span>
          )}
        </label>
      </div>
      <div className="mck-identity-note">{mainCheckoutIdentityNote(result.root, t)}</div>
      {refusal && (
        <div className="mck-identity-error" role="alert">
          {refusal}
        </div>
      )}
      <div className="mck-identity-actions">
        <button type="submit" className="mck-btn mck-btn-primary" disabled={busy}>
          {saving ? copy.saving : copy.submit}
        </button>
      </div>
    </form>
  );
}

function linkHandler(
  action: MainCheckoutLinkAction,
  r: MainCheckoutActionResult,
  host: MainCheckoutHost | null,
  t: ReturnType<typeof useLocale>['t'],
): (() => void) | null {
  if (!host) return null;
  switch (action) {
    case 'view-changes':
      return host.viewChanges ?? null;
    case 'review-again':
      return host.actionsSupported ? () => host.openReview() : null;
    case 'push':
      return host.actionsSupported ? host.push : null;
    case 'clean-up-checkout':
      return host.cleanUp ?? null;
    case 'cancel':
      return () => host.cancel(r.requestId);
    case 'ask-agent-combine':
      return host.askAgent ? () => host.askAgent!(askCombine(r, t)) : null;
    case 'ask-agent-rebase-push':
      return host.askAgent ? () => host.askAgent!(askRebasePush(r, t)) : null;
    case 'open-in-new-session':
      return host.openNewSession && r.rescueBranch ? () => host.openNewSession!(rescueSessionPrompt(r)) : null;
    default:
      return null;
  }
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Branches, commits and paths in a result line read as code (board 03). */
function withCode(text: string, r: MainCheckoutActionResult): ReactNode {
  const tokens = [
    r.rescueBranch,
    r.remoteBefore && r.remoteAfter ? `${shortSha(r.remoteBefore)}..${shortSha(r.remoteAfter)}` : undefined,
    r.remoteAfter ? shortSha(r.remoteAfter) : undefined,
    r.head ? shortSha(r.head) : undefined,
    ...(r.paths ?? []),
  ].filter((token): token is string => !!token);
  if (tokens.length === 0) return text;
  const unique = [...new Set(tokens)].sort((a, b) => b.length - a.length);
  const re = new RegExp(`(${unique.map(escapeRe).join('|')})`, 'g');
  return text.split(re).map((part, i) => (i % 2 === 1 ? <code key={i}>{part}</code> : part));
}

/** How many changed files the heartbeat says the checkout holds; an older runner reports only the path list. */
export function mainCheckoutFileCount(health: MainCheckoutRepoHealth | null | undefined): number {
  if (!health) return 0;
  if (typeof health.fileCount === 'number') return health.fileCount;
  return health.state === 'dirty' ? (health.paths?.length ?? 0) : 0;
}

/** Board 01⑤ / 02④: the main checkout's standing state, above the worktree bar (and the only Git bar of a Shared
 *  session). Drawn while it has uncommitted files or commits its upstream doesn't. */
export function MainCheckoutBar({ shared }: { shared?: boolean }) {
  const { t, resolved } = useLocale();
  const copy = mainCheckoutCopy(t);
  const host = useMainCheckoutHost();
  const health = host?.health;
  const files = health ? mainCheckoutFileCount(health) : 0;
  const ahead = health?.ahead ?? 0;
  const [open, setOpen] = useState(false);
  const [openSha, setOpenSha] = useState<string | null>(null);
  // The heartbeat has only counts: the commits come from the snapshot, read while there is something not pushed.
  const ws = host?.workspaceId ?? '';
  const snapshotQ = useQuery({
    queryKey: mainCheckoutQueryKey(ws),
    meta: { entities: ['checkout'] },
    queryFn: ({ signal }) => getMainCheckout(ws, [], signal),
    enabled: !!ws && ahead > 0,
    staleTime: 0,
    retry: false,
  });
  const refetch = snapshotQ.refetch;
  const seen = useRef(`${ahead}:${health?.head ?? ''}`);
  const now = `${ahead}:${health?.head ?? ''}`;
  useEffect(() => {
    if (seen.current === now) return;
    seen.current = now;
    if (ahead > 0) void refetch();
  }, [now, ahead, refetch]);
  if (!host || !health) return null;
  if (files === 0 && ahead === 0) return null;
  const snapshot = ahead > 0 ? snapshotQ.data?.snapshot : undefined;
  // A runner that does not list them (no `commits`) keeps today's bar: no caret, no toggle.
  const commits = snapshot?.commits;
  const upstream = health.upstream ?? (health.branch ? `origin/${health.branch}` : 'origin');
  const busy = !!host.inFlight;
  const toggle = ahead > 0 && !!commits;
  const expanded = toggle && open;
  const pendingFiles = snapshot?.files ?? [];
  const pendingAdd = pendingFiles.reduce((n, f) => n + (f.additions ?? 0), 0);
  const pendingDel = pendingFiles.reduce((n, f) => n + (f.deletions ?? 0), 0);
  const branch = snapshot?.branch ?? health.branch;
  const range = `${snapshot?.upstream ?? upstream}..${branch ?? 'HEAD'}`;
  const more = (snapshot?.commitsTruncated ? ahead - (commits?.length ?? 0) : 0);
  return (
    <div className="wt-bar mck-bar">
      <div
        className={toggle ? 'wt-row wt-row-toggle' : 'wt-row'}
        onClick={
          toggle
            ? () => {
                setOpen(!open);
                if (!open) void refetch();
              }
            : undefined
        }
        aria-expanded={toggle ? open : undefined}
      >
        {files > 0 && <span className="mck-bar-dot" aria-hidden="true" />}
        <span className="mck-bar-label">{copy.label}</span>
        {health.branch && <code className="mck-bar-branch">{health.branch}</code>}
        <span className="mck-bar-status">{mainCheckoutBarStatus(files, ahead, t)}</span>
        <span className="wt-spacer" />
        {host.actionsSupported && files > 0 && (
          <button
            type="button"
            className="wt-merge-btn mck-bar-btn"
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation();
              host.openReview();
            }}
          >
            {shared ? copy.reviewAndCommitShort : copy.review}
          </button>
        )}
        {host.actionsSupported && ahead > 0 && (
          <button
            type="button"
            className="wt-merge-btn mck-bar-btn"
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation();
              host.push();
            }}
          >
            {mainCheckoutPushLabel(upstream, t)}
          </button>
        )}
        {toggle && (
          <span className="wt-commits-caret" aria-hidden="true">
            {open ? '▾' : '▸'}
          </span>
        )}
      </div>
      {expanded && commits && (
        <CommitList
          commits={commits}
          dirty={files > 0}
          fileCount={files}
          onOpenCommit={setOpenSha}
          onOpenAll={() => host.openReview()}
          pending={{
            meta: t('projects.checkoutPendingMeta', { count: files }),
            add: pendingAdd,
            del: pendingDel,
          }}
          foot={
            <div className="mck-commits-foot">
              {more > 0 && (
                <div className="wt-commits-foot">
                  <span className="wt-dim">{t('projects.checkoutMoreNotListed', { count: String(more) })}</span>
                  <span className="wt-dim">·</span>
                  <code>git log {range}</code>
                </div>
              )}
              <div className="wt-commits-foot">
                <span className="wt-dim">
                  {t('projects.checkoutOnNotOn', { branch: branch ?? 'HEAD', upstream: snapshot?.upstream ?? upstream })}
                </span>
                <span className="wt-spacer" />
                <span className="wt-dim">{checkedAgo(snapshot?.checkedAt, Date.now(), t, dateLocales(resolved))}</span>
              </div>
            </div>
          }
        />
      )}
      {expanded && commits && openSha && (
        <MainCheckoutCommitDrawer
          workspaceId={host.workspaceId}
          commits={commits}
          openSha={openSha}
          onSelectCommit={setOpenSha}
          onClose={() => setOpenSha(null)}
        />
      )}
    </div>
  );
}
