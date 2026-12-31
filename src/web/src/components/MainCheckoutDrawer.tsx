import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  MAIN_CHECKOUT_ACTION_TIMEOUT_SECONDS,
  mainCheckoutCopy,
  mainCheckoutChooseFiles,
  mainCheckoutCommitButton,
  mainCheckoutDefaultCommitMessage,
  mainCheckoutDiscardBody,
  mainCheckoutDiscardButton,
  mainCheckoutDiscardTitle,
  mainCheckoutManagedBranchWarning,
  mainCheckoutMoveFiles,
  mainCheckoutResultLine,
  mainCheckoutSaveAllAndClean,
  mainCheckoutUncommitted,
  shortSha,
  t as englishT,
  type MainCheckoutActionKind,
  type MainCheckoutActionPost,
  type MainCheckoutActionRequest,
  type MainCheckoutActionResult,
  type MainCheckoutRepoHealth,
  type MainCheckoutView,
  type createTranslator,
} from '@orbit/shared';
import { cancelMainCheckoutAction, getMainCheckout, postMainCheckoutAction } from '../api';
import type { SessionChangedFile, SessionFilePatch } from '../api';
import type { BranchCommit } from '@orbit/shared';
import { commitChangedFiles } from './SessionCommits';
import { type MainCheckoutAsk, type MainCheckoutHost, type MainCheckoutTarget } from '../lib/mainCheckout';
import { useManagesAccount } from '../lib/accounts';
import { useLocale } from '../lib/locale';
import { dateLocales } from '../lib/timeWords';
import { useToast } from '../lib/toast';
import { MainCheckoutResultRow, mainCheckoutPushCost } from './MainCheckout';
import { WorktreeDiffDrawer } from './SessionOutputs';
import { Menu, type MenuItem } from './ui/Menu';
import { useConfirm } from './ui/ConfirmDialog';
import { Tooltip } from './ui/Tooltip';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

const POLL_MS = 2000;

export const mainCheckoutQueryKey = (workspaceId: string) => ['main-checkout', workspaceId] as const;

function newRequestId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c?.randomUUID) return c.randomUUID();
  return `mck-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const COULDNT = {
  move: 'projects.checkoutCouldntMove',
  commit: 'projects.checkoutCouldntCommit',
  push: 'projects.checkoutCouldntPush',
  rescue: 'projects.checkoutCouldntSave',
  discard: 'projects.checkoutCouldntDiscard',
  set_identity: 'projects.checkoutCouldntSet',
} as const satisfies Record<MainCheckoutActionKind, string>;

export function checkedAgo(iso: string | undefined, now = Date.now(), t: TranslateFn = englishT, locales: string[] = []): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(at)) return '';
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return t('projects.checkoutCheckedSeconds', { count: String(s) });
  const m = Math.round(s / 60);
  if (m < 60) return t('projects.checkoutCheckedMinutes', { count: String(m) });
  return t('projects.checkoutCheckedAt', { time: new Date(at).toLocaleTimeString(locales, { hour: '2-digit', minute: '2-digit' }) });
}

export interface MainCheckoutControllerOptions {
  workspaceId?: string | null;
  sessionId?: string;
  sessionTitle?: string;
  /** The session's worktree branch; absent for a Shared session. */
  sessionBranch?: string;
  actionsSupported: boolean;
  health: MainCheckoutRepoHealth | null;
  /** Worktree sessions of this workspace a Move can target (the console's own first). */
  targets: MainCheckoutTarget[];
  askAgent?: (ask: MainCheckoutAsk) => void;
  openNewSession?: (text: string) => void;
  cleanUp?: () => void;
  viewChanges?: () => void;
}

/**
 * The main checkout's actions for one console: what the card, bar and result lines call, plus the review drawer
 * (board 02) to render once beside them. Each action is posted with a fresh requestId and re-posted under the same id
 * until its answer is final (a repeat answers with the first request's state, contract §10.4).
 */
export function useMainCheckoutController(o: MainCheckoutControllerOptions): {
  host: MainCheckoutHost | null;
  drawer: ReactNode;
} {
  const qc = useQueryClient();
  const message = useToast();
  const { t } = useLocale();
  const [confirm, confirmHolder] = useConfirm();
  // Whose word lets a push go to a branch a landing holds; the server checks again.
  const mayOverrideHold = useManagesAccount();
  const ws = o.workspaceId ?? null;
  const [open, setOpen] = useState(false);
  const [path, setPath] = useState<string | null>(null);
  const [unchecked, setUnchecked] = useState<ReadonlySet<string>>(new Set());
  const [inFlight, setInFlight] = useState<{ requestId: string; kind: MainCheckoutActionKind } | null>(null);
  const [lastResult, setLastResult] = useState<MainCheckoutActionResult | null>(null);
  // The action behind lastResult, as asked: what a GIT_IDENTITY_MISSING line in the drawer sends again.
  const [lastRequest, setLastRequest] = useState<Omit<MainCheckoutActionRequest, 'requestId'> | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // Another workspace is another checkout: nothing chosen or written for this one carries over.
  useEffect(() => {
    setOpen(false);
    setPath(null);
    setUnchecked(new Set());
    setLastResult(null);
    setLastRequest(null);
  }, [ws]);

  const viewQ = useQuery({
    queryKey: mainCheckoutQueryKey(ws ?? ''),
    meta: { entities: ['checkout'] },
    queryFn: ({ signal }) => getMainCheckout(ws!, [], signal),
    enabled: open && !!ws,
    staleTime: 0,
    retry: false,
  });
  const view = viewQ.data;
  const snapshot = view?.snapshot;
  const files: SessionChangedFile[] = useMemo(
    () =>
      (snapshot?.files ?? []).map((f) => ({
        path: f.path,
        status: f.status,
        // The drawer's convention for "no line counts": a binary file.
        additions: f.binary ? -1 : (f.additions ?? 0),
        deletions: f.binary ? -1 : (f.deletions ?? 0),
      })),
    [snapshot],
  );
  // Open on the file asked for, else the first; a refreshed snapshot without it falls back to the first.
  useEffect(() => {
    if (!open || !snapshot) return;
    if (!path || !snapshot.files.some((f) => f.path === path)) setPath(snapshot.files[0]?.path ?? null);
  }, [open, snapshot, path]);
  const diffQ = useQuery({
    queryKey: [...mainCheckoutQueryKey(ws ?? ''), 'diff', path, snapshot?.fingerprint],
    meta: { entities: ['checkout'] },
    queryFn: ({ signal }) => getMainCheckout(ws!, [path!], signal),
    enabled: open && !!ws && !!path && !!snapshot,
    staleTime: Infinity,
    retry: false,
  });
  const patches = useMemo(() => {
    const m = new Map<string, SessionFilePatch>();
    for (const d of diffQ.data?.diffs ?? []) m.set(d.path, { path: d.path, patch: d.patch, truncated: d.patchTruncated });
    return m;
  }, [diffQ.data]);

  const settle = useCallback(
    (result: MainCheckoutActionResult) => {
      if (!ws) return;
      // set_identity answers the identity form, which says its own outcome; the line it answers stays until the retry's.
      if (result.kind === 'set_identity') return;
      setLastResult(result);
      void qc.invalidateQueries({ queryKey: ['workspaces'] });
      // A stale refusal is answered by reading the checkout again: the open drawer redraws what is there now.
      void qc.invalidateQueries({ queryKey: mainCheckoutQueryKey(ws) });
      if ((result.status === 'done' || result.status === 'partial') && result.kind !== 'push') {
        setOpen(false);
        setUnchecked(new Set());
      }
      // Without a conversation to write the line into, say it here. Whoever may push anyway is asked instead (push).
      if (!o.sessionId && !(result.code === 'BRANCH_HELD' && mayOverrideHold)) {
        const line = mainCheckoutResultLine(result, { isolated: false, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }, t);
        if (line.tone === 'ok') message.success(line.text);
        else if (line.tone === 'waiting') message.info(line.text);
        else message.error(line.lead.replace(/[:\uff1a]$/, ''), line.text.slice(line.lead.length).trim());
      }
    },
    [ws, qc, message, o.sessionId, mayOverrideHold, t],
  );

  const run = useCallback(
    async (req: Omit<MainCheckoutActionPost, 'requestId'>): Promise<MainCheckoutActionResult | null> => {
      if (!ws) return null;
      const requestId = newRequestId();
      const post: MainCheckoutActionPost = {
        ...req,
        requestId,
        ...(o.sessionId ? { initiatedFromSessionId: o.sessionId } : {}),
      };
      setInFlight({ requestId, kind: req.kind });
      if (req.kind !== 'set_identity') {
        // A push sent again over a hold keeps the line it answers: refused as busy, it can be sent once more.
        if (!req.overrideHold) setLastResult(null);
        setLastRequest(req);
      }
      try {
        let answer = await postMainCheckoutAction(ws, post);
        const deadline = Date.now() + (MAIN_CHECKOUT_ACTION_TIMEOUT_SECONDS + 30) * 1000;
        while (answer.status === 'pending' && answer.result?.status !== 'waiting' && Date.now() < deadline) {
          await sleep(POLL_MS);
          if (!mounted.current) return null;
          answer = await postMainCheckoutAction(ws, post);
        }
        if (answer.result && mounted.current) settle(answer.result);
        return answer.result ?? null;
      } catch (e) {
        if (mounted.current) message.error(t(COULDNT[req.kind]), (e as Error).message);
        return null;
      } finally {
        if (mounted.current) setInFlight((cur) => (cur?.requestId === requestId ? null : cur));
      }
    },
    [ws, o.sessionId, settle, message, t],
  );

  const push = useCallback(async (overrideHold = false) => {
    if (!ws) return;
    let fresh: MainCheckoutView;
    try {
      fresh = await qc.fetchQuery({
        queryKey: mainCheckoutQueryKey(ws),
        queryFn: () => getMainCheckout(ws),
        staleTime: 0,
      });
    } catch (e) {
      message.error(t('projects.checkoutCouldntRead'), (e as Error).message);
      return;
    }
    const s = fresh.snapshot;
    const same = { kind: 'push' as const, root: s.root, fingerprint: s.fingerprint };
    const result = await run({ ...same, ...(overrideHold ? { overrideHold } : {}) });
    if (result?.code !== 'BRANCH_HELD' || o.sessionId || !mayOverrideHold || !mounted.current) return;
    void confirm({
      title: mainCheckoutResultLine(result, { isolated: false, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }, t).text,
      description: mainCheckoutPushCost(result, t),
      confirmText: t('projects.holdPushAnyway'),
      onConfirm: () => void run({ ...same, overrideHold: true }),
    });
  }, [ws, qc, run, message, o.sessionId, mayOverrideHold, confirm, t]);

  // set_identity first; only once it is done is the refused action sent again, through its usual fingerprint check.
  const setIdentity = useCallback(
    async (i: { name: string; email: string; retry: Omit<MainCheckoutActionRequest, 'requestId'> }) => {
      const result = await run({ kind: 'set_identity', root: i.retry.root, fingerprint: i.retry.fingerprint, name: i.name, email: i.email });
      if (result?.status === 'done') void run(i.retry);
      return result;
    },
    [run],
  );

  const cancel = useCallback(
    (requestId: string) => {
      if (!ws) return;
      cancelMainCheckoutAction(ws, requestId)
        .then((answer) => {
          if (answer.result) settle(answer.result);
        })
        .catch((e: Error) => message.error(t('projects.checkoutCouldntCancel'), e.message));
    },
    [ws, settle, message, t],
  );

  const host = useMemo<MainCheckoutHost | null>(
    () =>
      ws
        ? {
            workspaceId: ws,
            sessionId: o.sessionId,
            sessionTitle: o.sessionTitle,
            sessionBranch: o.sessionBranch,
            actionsSupported: o.actionsSupported,
            health: o.health,
            targets: o.targets,
            inFlight,
            openReview: (p) => {
              setPath(p ?? null);
              setUnchecked(new Set());
              setOpen(true);
            },
            move: (i) => void run({ kind: 'move', ...i }),
            rescue: (i) => void run({ kind: 'rescue', ...i }),
            push: () => void push(),
            ...(mayOverrideHold ? { pushAnyway: () => void push(true) } : {}),
            cancel,
            setIdentity,
            askAgent: o.askAgent,
            openNewSession: o.openNewSession,
            cleanUp: o.cleanUp,
            viewChanges: o.viewChanges,
          }
        : null,
    [ws, o.sessionId, o.sessionTitle, o.sessionBranch, o.actionsSupported, o.health, o.targets, inFlight, run, push, mayOverrideHold, cancel, setIdentity,
      o.askAgent, o.openNewSession, o.cleanUp, o.viewChanges],
  );

  const drawer =
    host && open ? (
      <MainCheckoutDrawer
        host={host}
        view={view}
        loading={viewQ.isLoading}
        error={viewQ.error as Error | null}
        files={files}
        patches={patches}
        diffLoading={diffQ.isLoading}
        path={path}
        onSelect={setPath}
        onClose={() => setOpen(false)}
        unchecked={unchecked}
        setUnchecked={setUnchecked}
        lastResult={lastResult}
        lastRequest={lastRequest}
        onCommit={(chosen) =>
          snapshot &&
          void run({
            kind: 'commit',
            root: snapshot.root,
            fingerprint: snapshot.fingerprint,
            files: chosen,
            message: defaultCommitMessage(snapshot.files, chosen),
          })
        }
        onDiscard={(chosen) =>
          snapshot &&
          void confirm({
            title: mainCheckoutDiscardTitle(chosen.length, t),
            description: mainCheckoutDiscardBody(chosen.length, snapshot.branch ?? 'HEAD', t),
            confirmText: t('projects.checkoutDiscard'),
            danger: true,
            onConfirm: () => void run({ kind: 'discard', root: snapshot.root, fingerprint: snapshot.fingerprint, files: chosen }),
          })
        }
        onMove={(chosen, targetSessionId) =>
          snapshot &&
          void run({ kind: 'move', root: snapshot.root, fingerprint: snapshot.fingerprint, files: chosen, targetSessionId })
        }
        onRescue={() => snapshot && void run({ kind: 'rescue', root: snapshot.root, fingerprint: snapshot.fingerprint })}
      />
    ) : null;
  return {
    host,
    drawer: (
      <>
        {drawer}
        {confirmHolder}
      </>
    ),
  };
}

/** A commit's message: there is no box to type one in, so it is named after the chosen files. */
function defaultCommitMessage(files: MainCheckoutView['snapshot']['files'], chosen: readonly string[]): string {
  const set = new Set(chosen);
  return mainCheckoutDefaultCommitMessage(files.filter((f) => set.has(f.path)));
}

/** Board 02: the session diff drawer, showing the main checkout. Files are chosen on the left (all by default); Commit,
 *  Discard, Move and Save sit under the file list. */
export function MainCheckoutDrawer({
  host,
  view,
  loading,
  error,
  files,
  patches,
  diffLoading,
  path,
  onSelect,
  onClose,
  unchecked,
  setUnchecked,
  lastResult,
  lastRequest,
  onCommit,
  onMove,
  onRescue,
  onDiscard,
}: {
  host: MainCheckoutHost;
  view?: MainCheckoutView;
  loading: boolean;
  error: Error | null;
  files: SessionChangedFile[];
  patches: ReadonlyMap<string, SessionFilePatch>;
  diffLoading: boolean;
  path: string | null;
  onSelect: (path: string) => void;
  onClose: () => void;
  unchecked: ReadonlySet<string>;
  setUnchecked: (next: ReadonlySet<string>) => void;
  lastResult: MainCheckoutActionResult | null;
  lastRequest?: Omit<MainCheckoutActionRequest, 'requestId'> | null;
  onCommit: (files: string[]) => void;
  onMove: (files: string[], targetSessionId: string) => void;
  onRescue: () => void;
  onDiscard: (files: string[]) => void;
}) {
  const { t, resolved } = useLocale();
  const copy = mainCheckoutCopy(t);
  const snapshot = view?.snapshot;
  const branch = snapshot?.branch ?? 'HEAD';
  const chosen = files.filter((f) => !unchecked.has(f.path)).map((f) => f.path);
  const busy = !!host.inFlight || !!view?.inFlight;
  const actions = host.actionsSupported && (view?.actionsSupported ?? true);
  const canCommit = actions && !busy && chosen.length > 0 && !!snapshot?.branch;
  const canDiscard = !!view?.discardSupported && actions && !busy && chosen.length > 0 && !!snapshot?.head;
  const total = snapshot?.fileCount ?? files.length;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const iv = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(iv);
  }, []);

  const title = (
    <span className="mck-drawer-head">
      <span className="mck-drawer-title">{copy.label}</span>
      {snapshot && (
        <>
          <span className="mck-chip">{snapshot.root}</span>
          <span className="mck-chip">
            {branch}
            {snapshot.head ? ` · ${shortSha(snapshot.head)}` : ''}
          </span>
          {total > 0 && <span className="mck-chip mck-chip-warn">{mainCheckoutUncommitted(total, t)}</span>}
          <span className="mck-drawer-checked">{checkedAgo(snapshot.checkedAt, now, t, dateLocales(resolved))}</span>
        </>
      )}
    </span>
  );

  // Board 02②: the session it was opened from first, busy ones visible but not choosable.
  const targets = [...host.targets].sort((a, b) => Number(b.id === host.sessionId) - Number(a.id === host.sessionId));
  const moveItems: MenuItem[] = targets.map((target) => ({
    key: target.id,
    disabled: target.busy,
    textValue: target.title,
    label: (
      <span className="mck-menu-row">
        <span className="mck-menu-label">
          {target.title} <code className="mck-menu-branch">{target.branch}</code>
        </span>
        {target.busy ? (
          <span className="mck-menu-hint">{copy.targetBusy}</span>
        ) : target.id === host.sessionId ? (
          <span className="mck-menu-hint">{copy.targetOpenedFrom}</span>
        ) : null}
      </span>
    ),
    onSelect: () => onMove(chosen, target.id),
  }));

  const commitButton = (
    <button type="button" className="mck-btn mck-btn-primary" disabled={!canCommit} onClick={() => onCommit(chosen)}>
      {host.inFlight?.kind === 'commit' ? t('sessions.consoleCommitting') : mainCheckoutCommitButton(chosen.length, branch, t)}
    </button>
  );
  // Board main-checkout-more-menu ②: what acts on the chosen files first, then what acts on the whole checkout. Move is
  // left out when there is no other session to move to.
  const moreItems: MenuItem[] = [];
  if (moveItems.length > 0) {
    const moveLabel = mainCheckoutMoveFiles(chosen.length, t);
    moreItems.push(
      chosen.length > 0
        ? { key: 'move', textValue: moveLabel, label: moveLabel, children: moveItems }
        : {
            key: 'move',
            disabled: true,
            textValue: moveLabel,
            label: (
              <span className="mck-menu-row">
                <span className="mck-menu-label">{moveLabel}</span>
                <span className="mck-menu-hint">{copy.chooseFilesFirst}</span>
              </span>
            ),
          },
      { type: 'separator', key: 'whole-checkout' },
    );
  }
  const saveLabel = mainCheckoutSaveAllAndClean(total, !!snapshot?.truncated, t);
  moreItems.push({
    key: 'rescue',
    textValue: saveLabel,
    label: (
      <span className="mck-menu-row">
        <span className="mck-menu-label">{saveLabel}</span>
        <span className="mck-menu-hint">{copy.saveAndCleanHint}</span>
      </span>
    ),
    onSelect: onRescue,
  });
  const moreMenu = (
    <Menu
      side="top"
      align="end"
      popupClassName="mck-menu"
      items={moreItems}
      disabled={busy}
      tooltip={copy.moreActions}
      trigger={
        <button type="button" className="mck-btn mck-btn-more" disabled={busy} aria-label={copy.moreActions}>
          ⋯
        </button>
      }
    />
  );

  // Under the file list, in the left column: what is chosen there is what these act on.
  const actionPanel = actions ? (
    <div className="mck-drawer-foot">
      {lastResult && lastResult.status !== 'done' && (
        <MainCheckoutResultRow
          notice={{
            noticeKind: 'main-checkout-action-result',
            notice: mainCheckoutResultLine(lastResult, { sessionId: host.sessionId, isolated: !!host.sessionBranch }, t).text,
            result: lastResult,
            ...(lastResult.code === 'GIT_IDENTITY_MISSING' && lastRequest ? { retry: lastRequest } : {}),
          }}
          isolated={!!host.sessionBranch}
          identityHost={host}
        />
      )}
      {view?.managedBranch && (
        <div className="mck-managed">{mainCheckoutManagedBranchWarning(view.managedBranch.projectTitle, t)}</div>
      )}
      <div className="mck-drawer-actions">
        {view?.discardSupported ? (
          <>
            {commitButton}
            <div className="mck-drawer-actions-row">
              <button type="button" className="mck-btn mck-btn-danger" disabled={!canDiscard} onClick={() => onDiscard(chosen)}>
                {host.inFlight?.kind === 'discard' ? t('projects.checkoutDiscarding') : mainCheckoutDiscardButton(chosen.length, t)}
              </button>
              {moreMenu}
            </div>
          </>
        ) : (
          // Board main-checkout-more-menu ③3: with no Discard, ⋯ sits beside Commit rather than alone on a row.
          <div className="mck-drawer-actions-row">
            {commitButton}
            {moreMenu}
          </div>
        )}
      </div>
    </div>
  ) : undefined;

  const allOn = chosen.length === files.length;
  const listHead = (
    <div className="mck-drawer-choose">
      {error ? (
        <span className="mck-drawer-error">{t('projects.checkoutCouldntReadWhy', { message: error.message })}</span>
      ) : loading ? (
        t('projects.checkoutReading')
      ) : (
        <Tooltip content={t(allOn ? 'projects.checkoutChooseNone' : 'projects.checkoutChooseAll')}>
        <button
          type="button"
          className="mck-choose-toggle"
          onClick={() => setUnchecked(allOn ? new Set(files.map((f) => f.path)) : new Set())}
        >
          {mainCheckoutChooseFiles(chosen.length, files.length, t)}
        </button>
        </Tooltip>
      )}
    </div>
  );

  return (
    <WorktreeDiffDrawer
      sessionId=""
      files={files}
      branch={branch}
      openPath={path ?? ''}
      onSelect={onSelect}
      onClose={onClose}
      source={{
        patches,
        loading: diffLoading,
        title,
        listHead,
        listFoot: (
          <div className="mck-drawer-side-foot">
            <div className="mck-drawer-note">{copy.notShown}</div>
            {actionPanel}
          </div>
        ),
        checked: (p) => !unchecked.has(p),
        onCheck: (p, on) => {
          const next = new Set(unchecked);
          if (on) next.delete(p);
          else next.add(p);
          setUnchecked(next);
        },
      }}
    />
  );
}

/** Board 01 C: one commit not pushed in the session's right-side drawer. The rail lists only those commits, and each
 *  file's patch is read from the runner for that commit alone (`commit` read, contract §10.4). */
export function MainCheckoutCommitDrawer({
  workspaceId,
  commits,
  openSha,
  onSelectCommit,
  onClose,
}: {
  workspaceId: string;
  commits: BranchCommit[];
  openSha: string;
  onSelectCommit: (sha: string) => void;
  onClose: () => void;
}) {
  const { t } = useLocale();
  const commit = commits.find((c) => c.sha === openSha) ?? commits[0];
  const files = useMemo(() => commitChangedFiles(commit), [commit]);
  const [path, setPath] = useState<string | null>(files[0]?.path ?? null);
  // A commit has its own files: the first one opens with it.
  useEffect(() => {
    setPath((cur) => (cur && files.some((f) => f.path === cur) ? cur : (files[0]?.path ?? null)));
  }, [files]);
  const diffQ = useQuery({
    queryKey: [...mainCheckoutQueryKey(workspaceId), 'commit', commit.sha, path],
    meta: { entities: ['checkout'] },
    queryFn: ({ signal }) => getMainCheckout(workspaceId, [path!], signal, commit.sha),
    enabled: !!path,
    staleTime: Infinity,
    retry: false,
  });
  const patches = useMemo(() => {
    const m = new Map<string, SessionFilePatch>();
    for (const d of diffQ.data?.diffs ?? []) m.set(d.path, { path: d.path, patch: d.patch, truncated: d.patchTruncated });
    return m;
  }, [diffQ.data]);
  return (
    <WorktreeDiffDrawer
      sessionId=""
      files={files}
      branch=""
      openPath={path ?? ''}
      onSelect={setPath}
      onClose={onClose}
      commits={commits}
      openCommit={commit.sha}
      onSelectCommit={(sha) => sha && onSelectCommit(sha)}
      source={{
        patches,
        loading: diffQ.isLoading,
        title: <span className="mck-drawer-head"><span className="mck-drawer-title">{t('projects.checkoutLabel')}</span></span>,
        commitsTitle: t('projects.checkoutNotPushedTitle', { count: String(commits.length) }),
      }}
    />
  );
}
