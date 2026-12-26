import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  CheckOutlined,
  FolderAddOutlined,
  FolderOutlined,
  InboxOutlined,
  LeftOutlined,
  RightOutlined,
} from '@ant-design/icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { managedRowOf, useManagedRunner } from '../lib/managedRunner';
import { ENGINE_CLI_NAMES, isEngine, type SessionMoveFolder, type SessionMoveTarget, type SessionMoveTargets } from '@orbit/shared';
import {
  createSessionFolder,
  getSessionMoveTargets,
  moveSession,
  type SessionFolder,
} from '../api';
import {
  moveCopy,
  folderNameDraft,
  folderNameFailure,
  foldersByName,
  moveConfirmParagraphs,
  moveConfirmTitle,
  moveFailureText,
  moveTargetFolders,
  moveTargetFooter,
  moveTargetRows,
  movedToFolderToast,
  movedToWorkspaceToast,
} from '../lib/sessionFolders';
import { useLocale } from '../lib/locale';
import { ENGINE_PRESET } from '../lib/sessionProviderChoices';
import { useToast } from '../lib/toast';
import { useRefreshSessionLists } from '../lib/useControlPlane';
import { fileInListings } from '../lib/sessionListingData';
import { ProviderTile } from './ProviderGallery';
import { useConfirm } from './ui/ConfirmDialog';
import { Dialog } from './ui/Dialog';
import { Spinner } from './ui/Spinner';

/** The session the dialog moves, as the list or the open conversation has it. */
export interface MoveDialogSession {
  id: string;
  title?: string | null;
  folderId?: string | null;
  projectId?: string;
}

/**
 * Filing a session in a folder of its own workspace, or in none — Move…'s first group, and the
 * same request and toast when a row is dragged onto a folder (`lib/sessionDrag`). The row moves at
 * once: the folder is written into every loaded list before the request goes, and written back if
 * the server refuses. Either way the lists are read again afterwards. True once the server has it.
 */
export function useSessionFolderFiling() {
  const { t } = useLocale();
  const message = useToast();
  const qc = useQueryClient();
  const refreshSessionLists = useRefreshSessionLists();
  const refreshAfterSessionMove = (session: MoveDialogSession): void => {
    refreshSessionLists();
    if (session.projectId) void qc.invalidateQueries({ queryKey: ['project-sessions', session.projectId] });
    void qc.invalidateQueries({ queryKey: ['session-counts'] });
    void qc.invalidateQueries({ queryKey: ['session', session.id], exact: true });
    void qc.invalidateQueries({ queryKey: ['session-folders'] });
  };
  const fileInFolder = async (
    session: MoveDialogSession,
    folder: { id: string; name: string } | null,
    origin: { name: string } | null,
    /** Several filed at once (rows picked and dragged together): the caller says it once for them all. */
    quiet = false,
  ): Promise<boolean> => {
    const destination = folder?.id ?? null;
    const previous = qc.getQueriesData<any[]>({ queryKey: ['sessions'] });
    qc.setQueriesData<any[]>({ queryKey: ['sessions'] }, (old) =>
      Array.isArray(old) ? old.map((s) => (s.id === session.id ? { ...s, folderId: destination } : s)) : old,
    );
    // A list read a page at a time: the entry leaves the pages it is no longer filed in, and the folder rows'
    // counts follow it (lib/sessionListingData).
    fileInListings(qc, { id: session.id, from: session.folderId ?? null, to: destination });
    try {
      await moveSession(session.id, { folderId: destination });
      if (!quiet) message.success(movedToFolderToast(folder, origin, t));
      return true;
    } catch (error) {
      previous.forEach(([key, value]) => qc.setQueryData(key, value));
      message.error(t('sessions.folderMoveFailed'), moveFailureText(error, t));
      return false;
    } finally {
      refreshAfterSessionMove(session);
    }
  };
  // Moving to another workspace, into one of its folders or none: the request, then the lists read
  // again, and a toast either way. True once the server has it.
  const sendToWorkspace = async (
    session: MoveDialogSession,
    target: { workspaceId: string; name: string },
    folder: { id: string } | null,
  ): Promise<boolean> => {
    const failure = await moveSession(session.id, { folderId: folder?.id ?? null, workspaceId: target.workspaceId }).then(
      () => null,
      (error) => moveFailureText(error, t),
    );
    refreshAfterSessionMove(session);
    void qc.invalidateQueries({ queryKey: ['workspaces'] });
    if (failure) {
      message.error(t('sessions.folderMoveFailed'), failure);
      return false;
    }
    message.success(movedToWorkspaceToast(target.name, t));
    return true;
  };
  return { fileInFolder, refreshAfterSessionMove, sendToWorkspace };
}

/**
 * A session dropped on another workspace's sidebar row: Move… → Another Workspace with that
 * workspace picked. The server's `move-targets` answer says whether it can go there (a refusal is
 * its reason, as a toast); otherwise the dialog's own confirmation, then the move into No Folder
 * there. Returns the function and the confirmation to render.
 */
export function useSessionWorkspaceDrop() {
  const { t } = useLocale();
  const message = useToast();
  const qc = useQueryClient();
  const [confirm, confirmation] = useConfirm();
  const { sendToWorkspace } = useSessionFolderFiling();
  const dropOnWorkspace = async (
    session: MoveDialogSession,
    workspace: { id: string; name: string },
    fromWorkspace: string,
  ): Promise<void> => {
    let answer: SessionMoveTargets;
    try {
      answer = await qc.fetchQuery({
        queryKey: moveTargetsKey(session.id),
        queryFn: () => getSessionMoveTargets(session.id),
        staleTime: 0,
      });
    } catch (error) {
      message.error(t('sessions.folderMoveFailed'), moveFailureText(error, t));
      return;
    }
    // Read defensively: an older server answers the route with something that isn't this shape.
    if (!answer || !Array.isArray(answer.targets)) return;
    const target = answer.targets.find((each) => each.workspaceId === workspace.id);
    const refusal = answer.reason ?? target?.reason ?? (target ? null : t('sessions.folderCannotMoveTo', { workspace: workspace.name }));
    if (refusal || !target) {
      message.error(t('sessions.folderMoveFailed'), refusal ?? undefined);
      return;
    }
    void confirm({
      title: moveConfirmTitle(target, answer, t),
      description: (
        <div className="move-confirm-body">
          {moveConfirmParagraphs(answer, target, fromWorkspace, t).map((p) => (
            <p key={p}>{p}</p>
          ))}
        </div>
      ),
      confirmText: t('sessions.folderMove'),
      cancelText: t('common.cancel'),
      onConfirm: () => {
        void sendToWorkspace(session, target, null);
      },
    });
  };
  return [dropOnWorkspace, confirmation] as const;
}

/** What a workspace's next session would start on, as its row names it: an engine's own sign-in by
 *  the engine's CLI (ENGINE_CLI_NAMES), anything else by the slug the answer carries. */
const providerName = (slug: string): string => (isEngine(slug) ? ENGINE_CLI_NAMES[slug] : slug);

/** The key the dialog reads its other workspaces under. Under the session's own key, so a
 *  reconnect's refetch of every open session reaches it too. */
export const moveTargetsKey = (sessionId: string) => ['session', sessionId, 'move-targets'] as const;

/**
 * Move (docs/session-folders-move-design.md §4, §5): file a session in one of its workspace's
 * folders, or move it to another workspace and one of that workspace's folders. The same panel the
 * iOS list opens: the first group files immediately and closes; the second opens a workspace's step,
 * whose folder pick asks for confirmation before the move. Whether
 * a session can move, and where to, is the server's answer (`move-targets`), shown as it is.
 */
export function SessionMoveModal({
  open,
  session,
  workspace,
  folders,
  onClose,
}: {
  open: boolean;
  session: MoveDialogSession | null;
  /** The workspace the session is in now. */
  workspace: { id: string; name: string } | null;
  /** That workspace's folders, in any order. */
  folders: SessionFolder[];
  onClose: () => void;
}) {
  // The confirmation stacks on this dialog (its holder renders inside it), as the replaced modal's did on top.
  const [confirm, confirmation] = useConfirm();
  // The account's managed runner is named by its shared state (Asleep, Waking up…), never Offline.
  const { managed } = useManagedRunner(open);
  const { t } = useLocale();
  const copy = moveCopy(t);
  const message = useToast();
  const qc = useQueryClient();
  const { fileInFolder, refreshAfterSessionMove, sendToWorkspace } = useSessionFolderFiling();
  // The workspace step on screen; null for the first one.
  const [step, setStep] = useState<SessionMoveTarget | null>(null);
  // Folders made from a workspace step, until the server's answer lists them.
  const [made, setMade] = useState<SessionMoveFolder[]>([]);
  // New Folder…'s inline name field, on whichever step is showing.
  const [naming, setNaming] = useState<{ draft: string; error: string | null; saving: boolean } | null>(null);
  // A move under way: filing in a folder, or moving to another workspace. Everything waits for it.
  const [phase, setPhase] = useState<'moving' | 'filing' | null>(null);
  const sessionId = session?.id ?? '';
  const targetsQ = useQuery({
    queryKey: moveTargetsKey(sessionId),
    meta: { entities: ['project', 'session'] },
    queryFn: () => getSessionMoveTargets(sessionId),
    enabled: open && !!session,
    staleTime: 0,
  });

  useEffect(() => {
    if (open) return;
    setStep(null);
    setMade([]);
    setNaming(null);
    setPhase(null);
  }, [open]);

  // Read defensively: an older server answers the route with something that isn't this shape.
  const answer = targetsQ.data && Array.isArray(targetsQ.data.targets) ? targetsQ.data : undefined;
  // The project this session coordinates, when it is one: it moves with the session.
  const coordinates = answer?.coordinates ?? null;

  if (!session || !workspace) return null;

  const busy = phase !== null;
  const byName = foldersByName(folders);
  // A session whose folder isn't among the workspace's (deleted since the row was read) is in no
  // folder, which is where the list shows it.
  const currentFolderId = byName.some((f) => f.id === session.folderId) ? (session.folderId ?? null) : null;
  const counts = new Map((answer?.folders ?? []).map((f) => [f.id, f.sessionCount] as const));

  const refreshAfterMove = (): void => refreshAfterSessionMove(session);

  // First group: file the session in a folder of its own workspace, or in none. Immediate, like
  // the iOS panel — the row moves at once and the dialog closes with a toast saying where to.
  const fileIn = async (folder: { id: string; name: string } | null): Promise<void> => {
    const destination = folder?.id ?? null;
    if (destination === currentFolderId) {
      onClose();
      return;
    }
    const origin = byName.find((f) => f.id === currentFolderId) ?? null;
    setPhase('filing');
    const filed = await fileInFolder(session, folder, origin);
    setPhase(null);
    if (filed) onClose();
  };

  // A workspace step's folder pick: confirm, then move. An idle session is let go of by the server first, which
  // waits for it (SessionsService.releaseForMove): one request, and nothing about it for the person to see.
  const runMove = async (target: SessionMoveTarget, folder: { id: string } | null): Promise<void> => {
    setPhase('moving');
    const moved = await sendToWorkspace(session, target, folder);
    setPhase(null);
    if (!moved) {
      void targetsQ.refetch();
      return;
    }
    onClose();
  };

  const confirmMove = (target: SessionMoveTarget, folder: { id: string } | null, current: SessionMoveTargets): void => {
    void confirm({
      title: moveConfirmTitle(target, current, t),
      description: (
        <div className="move-confirm-body">
          {moveConfirmParagraphs(current, target, workspace.name, t).map((p) => (
            <p key={p}>{p}</p>
          ))}
        </div>
      ),
      confirmText: t('sessions.folderMove'),
      cancelText: t('common.cancel'),
      // Closes at once: the move's progress and outcome are this dialog's to show, not the question's.
      onConfirm: () => {
        void runMove(target, folder);
      },
    });
  };

  // New Folder…: on the first step it is made in this workspace and the session goes into it; on a
  // workspace step it is made there and the move into it is confirmed.
  const createFolder = async (): Promise<void> => {
    if (!naming || naming.saving) return;
    const name = folderNameDraft(naming.draft);
    if (!name) return;
    const where = step ? { id: step.workspaceId, name: step.name } : workspace;
    setNaming({ ...naming, saving: true, error: null });
    let folder: SessionFolder;
    try {
      folder = await createSessionFolder({ workspaceId: where.id, name });
    } catch (error) {
      setNaming({ draft: naming.draft, saving: false, error: folderNameFailure(error, name, where.name, 'created', t) });
      return;
    }
    qc.setQueryData<SessionFolder[]>(['session-folders'], (old) => (old ? [...old, folder] : old));
    void qc.invalidateQueries({ queryKey: ['session-folders'] });
    setNaming(null);
    if (step) {
      setMade((m) => [...m, { id: folder.id, name: folder.name, sessionCount: 0 }]);
      if (answer) confirmMove(step, folder, answer);
    } else {
      void fileIn(folder);
    }
  };

  const nameField = naming && (
    <>
      <div className="move-dialog-option editing">
        <span className="move-dialog-icon folder">
          <FolderAddOutlined />
        </span>
        <input
          className={`folder-name-input${naming.error ? ' error' : ''}`}
          autoFocus
          maxLength={60}
          placeholder={t('sessions.folderNamePlaceholder')}
          aria-label={t('sessions.folderNewFolderName')}
          value={naming.draft}
          readOnly={naming.saving}
          onChange={(e) => setNaming({ ...naming, draft: e.target.value, error: null })}
          onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void createFolder();
            } else if (e.key === 'Escape') {
              // Cancels the name, not the dialog.
              e.stopPropagation();
              setNaming(null);
            }
          }}
        />
      </div>
      {naming.error && <div className="move-dialog-error">{naming.error}</div>}
    </>
  );
  const newFolderOption = !naming && (
    <MoveOption
      className="new"
      icon={<FolderAddOutlined />}
      label={copy.newFolder}
      disabled={busy}
      onClick={() => setNaming({ draft: '', error: null, saving: false })}
    />
  );

  const firstStep = (
    <>
      <div className="move-dialog-group">{copy.folderGroup(workspace.name)}</div>
      <div className="move-dialog-list">
        <MoveOption
          icon={<InboxOutlined />}
          label={copy.noFolder}
          checked={currentFolderId === null}
          disabled={busy}
          onClick={() => void fileIn(null)}
        />
        {byName.map((f) => (
          <MoveOption
            key={f.id}
            folder
            icon={<FolderOutlined />}
            label={f.name}
            count={counts.get(f.id)}
            checked={f.id === currentFolderId}
            disabled={busy}
            onClick={() => void fileIn(f)}
          />
        ))}
        {nameField}
        {newFolderOption}
      </div>
      {targetsQ.isPending ? (
        <>
          <div className="move-dialog-group">{copy.anotherWorkspaceGroup}</div>
          <div className="move-dialog-note">{copy.loadingWorkspaces}</div>
        </>
      ) : targetsQ.isError ? (
        <>
          <div className="move-dialog-group">{copy.anotherWorkspaceGroup}</div>
          <div className="move-dialog-note">
            {t('sessions.folderOtherWorkspacesFailed', { reason: (targetsQ.error as Error).message })}
          </div>
        </>
      ) : answer && answer.targets.length > 0 ? (
        <>
          <div className="move-dialog-group">{copy.anotherWorkspaceGroup}</div>
          <div className="move-dialog-list">
            {moveTargetRows(answer, providerName).map((row) => (
              <button
                key={row.target.workspaceId}
                type="button"
                className={`move-dialog-option target${row.enabled ? '' : ' off'}`}
                disabled={!row.enabled || busy}
                onClick={() => {
                  setNaming(null);
                  setMade([]);
                  setStep(row.target);
                }}
              >
                <span className="move-dialog-tile">
                  <ProviderTile
                    slug={ENGINE_PRESET[row.target.provider] ?? row.target.provider}
                    label={providerName(row.target.provider)}
                    size={22}
                  />
                </span>
                <span className="move-dialog-name">
                  {row.target.name}
                  <small>{row.detail}</small>
                </span>
                {row.enabled && (() => {
                  const managedRow = managedRowOf(managed, row.target.runnerId, t);
                  if (managedRow) {
                    return managedRow.kind === 'available' ? null : (
                      <span className="move-dialog-pill" data-managed-kind={managedRow.kind}>{managedRow.label}</span>
                    );
                  }
                  return row.target.runnerOnline ? null : <span className="move-dialog-pill">{copy.runnerOffline}</span>;
                })()}
                {row.enabled && <RightOutlined className="move-dialog-chev" />}
              </button>
            ))}
          </div>
          {answer.reason ? (
            <div className="move-dialog-note">{answer.reason}</div>
          ) : coordinates ? (
            <div className="move-dialog-note">{copy.coordinatorMoves}</div>
          ) : null}
        </>
      ) : null}
    </>
  );

  const targetStep = step && (
    <>
      <div className="move-dialog-group">{copy.folderGroup(step.name)}</div>
      <div className="move-dialog-list">
        <MoveOption
          icon={<InboxOutlined />}
          label={copy.noFolder}
          disabled={busy || !answer}
          onClick={() => answer && confirmMove(step, null, answer)}
        />
        {moveTargetFolders(step, made).map((f) => (
          <MoveOption
            key={f.id}
            folder
            icon={<FolderOutlined />}
            label={f.name}
            count={f.sessionCount}
            disabled={busy || !answer}
            onClick={() => answer && confirmMove(step, f, answer)}
          />
        ))}
        {nameField}
        {newFolderOption}
      </div>
      <p className="move-dialog-foot">{moveTargetFooter(step, t)}</p>
    </>
  );

  return (
    <Dialog
      open={open}
      onClose={onClose}
      // While a move runs nothing closes the panel, and its close button is not drawn.
      busy={busy}
      closable={!busy}
      width={460}
      className="move-dialog"
      title={
        step ? (
          <span className="move-dialog-title">
            <button
              type="button"
              className="move-dialog-back"
              aria-label={t('common.back')}
              disabled={busy}
              onClick={() => {
                setNaming(null);
                setStep(null);
              }}
            >
              <LeftOutlined />
            </button>
            {step.name}
          </span>
        ) : (
          copy.title
        )
      }
    >
      <div className="move-dialog-sub">
        {session.title || t('sessions.listUntitled')}
        {coordinates ? ` · ${copy.coordinatorOf(coordinates.title)}` : null}
      </div>
      {step ? targetStep : firstStep}
      {phase && phase !== 'filing' && (
        <div className="move-dialog-progress" role="status">
          <Spinner size="small" aria-hidden />
          {copy.moving}
        </div>
      )}
      {confirmation}
    </Dialog>
  );
}

function MoveOption({
  icon,
  label,
  count,
  checked = false,
  folder = false,
  className = '',
  disabled,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  count?: number;
  checked?: boolean;
  folder?: boolean;
  className?: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`move-dialog-option ${className}`}
      aria-pressed={checked}
      disabled={disabled}
      onClick={onClick}
    >
      <span className={`move-dialog-icon${folder ? ' folder' : ''}`}>{icon}</span>
      <span className="move-dialog-name">{label}</span>
      {count !== undefined && <span className="move-dialog-count">{count}</span>}
      {checked && <CheckOutlined className="move-dialog-check" />}
    </button>
  );
}
