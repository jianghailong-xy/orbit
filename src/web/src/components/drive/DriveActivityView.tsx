import type { ReactNode } from 'react';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { formatUiNumber, type DriveChatChangeGroup } from '@orbit/shared';
import { encodeId } from '../../lib/idCodec';
import { formatSize, formatWhen, restoreDriveGroup } from '../../lib/drive';
import { driveChangesPending, driveGroupLines, undoDriveChatGroup } from '../../lib/driveChanges';
import {
  driveActivityDays,
  driveActivityLineText,
  driveActivityQuery,
  driveActivityUndoLabel,
  driveSyncFixLabel,
  driveSyncHandedOff,
  fixDriveSync,
  markDriveSyncHandled,
  syncAgentWorking,
  syncNeedsYou,
} from '../../lib/driveActivity';
import { useLocale, type Translator } from '../../lib/locale';
import { refreshDriveSyncs, replaceDriveSync, syncRunning, type DriveSync } from '../../lib/driveSyncs';
import type { DriveUpload } from '../../lib/driveUploads';
import { useToast } from '../../lib/toast';
import { DrivePendingActions, pendingStatus } from './DrivePendingActions';

/** Failed files a row lists before "N more". */
const FAILED_SHOWN = 2;

const messageOf = (error: unknown, t: Translator['t']): string =>
  error instanceof Error ? error.message : t('drive.somethingWentWrong');

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="drive-act-section" aria-label={title}>
      <h3 className="drive-act-h">{title}</h3>
      {children}
    </section>
  );
}

function Bar({ fraction, label }: { fraction: number | null; label: string }) {
  const percent = fraction === null ? 0 : Math.round(Math.min(1, Math.max(0, fraction)) * 100);
  return (
    <div
      className={`drive-xfer-bar${fraction === null ? ' is-indeterminate' : ''}`}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={fraction === null ? undefined : percent}
    >
      <span style={fraction === null ? undefined : { width: `${percent}%` }} />
    </div>
  );
}

const syncFraction = (sync: DriveSync): number | null =>
  sync.filesTotal ? sync.filesDone / sync.filesTotal : sync.bytesTotal ? sync.bytesSent / sync.bytesTotal : null;

function HeldRow({ group, chatTitle, onOpenChat }: { group: DriveChatChangeGroup; chatTitle: string; onOpenChat: (sessionId: string) => void }) {
  const { t, resolved } = useLocale();
  const client = useQueryClient();
  const toast = useToast();
  const undo = useMutation({
    mutationFn: () => undoDriveChatGroup(group.sessionId, group.id),
    onSuccess: () => client.invalidateQueries({ queryKey: ['drive'] }),
    onError: (e) => toast.warning(t('drive.failedUndo'), messageOf(e, t)),
  });
  const lines = driveGroupLines(group, t);
  return (
    <div className="drive-act-row is-amber" data-group={group.id}>
      <div className="drive-act-title">{driveChangesPending(group.heldItems.length, t)}</div>
      <div className="drive-act-meta">
        {formatWhen(group.createdAt, new Date(), t, resolved)}{lines[0] ? ` · ${lines[0].kind} ${lines[0].detail}` : ''} · {chatTitle}
      </div>
      <div className="drive-act-actions">
        <button type="button" className="drive-act-btn is-primary" onClick={() => onOpenChat(group.sessionId)}>{t('drive.activityReviewInChat')}</button>
        <button type="button" className="drive-act-btn" disabled={undo.isPending} onClick={() => undo.mutate()}>{t('drive.changesUndo')}</button>
      </div>
    </div>
  );
}

/** Hands a sync's failures to an agent: `fix` asks it to find out why, `retry` only to sync them again. */
type HandOff = (sync: DriveSync, mode: 'fix' | 'retry') => void;

function SyncFailures({ sync }: { sync: DriveSync }) {
  const { t, resolved } = useLocale();
  return (
    <>
      <div className="drive-act-title">
        {sync.sourceName} → {sync.destPath}
        {sync.failedCount > 0 && <b className="drive-act-bad"> {t('drive.syncFailedCount', { count: String(sync.failedCount) })}</b>}
      </div>
      <div className="drive-act-meta">
        {formatWhen(sync.endedAt ?? sync.startedAt, new Date(), t, resolved)}
        {sync.filesTotal !== null ? ` · ${t('drive.fileCount', { count: sync.filesTotal, formatted: formatUiNumber(sync.filesTotal, resolved) })}` : ''}
        {sync.session ? ` · ${sync.session.title}` : ''}
        {sync.session && !sync.session.open ? t('drive.activitySessionEnded') : ''}
      </div>
      {sync.failed.length > 0 && (
        <ul className="drive-act-failed">
          {sync.failed.slice(0, FAILED_SHOWN).map((f) => (
            <li key={f.path}>
              <code>{f.path}</code> · {f.error}
            </li>
          ))}
          {sync.failedCount > FAILED_SHOWN && <li>{t('drive.activityMoreFailed', { count: String(sync.failedCount - FAILED_SHOWN) })}</li>}
        </ul>
      )}
      {sync.failed.length === 0 && sync.error && <div className="drive-act-meta">{sync.error}</div>}
    </>
  );
}

/**
 * A failed sync under Needs you: never handed off, or handed back — the agent asks something (Answer in session) or
 * stopped without a clean sync (it can be handed off again).
 */
function SyncRow({ sync, handOff, handingOff, onOpenSession }: { sync: DriveSync; handOff: HandOff; handingOff: boolean; onOpenSession: (id: string) => void }) {
  const { t } = useLocale();
  const client = useQueryClient();
  const toast = useToast();
  const clear = useMutation({
    mutationFn: () => markDriveSyncHandled(sync.id),
    onSuccess: async () => {
      await refreshDriveSyncs();
      await client.invalidateQueries({ queryKey: ['drive', 'activity'] });
    },
    onError: (e) => toast.warning(t('drive.failedClear'), messageOf(e, t)),
  });
  const question = sync.fix?.question ?? null;
  const fixSession = sync.fixSessionId;
  return (
    <div className="drive-act-row is-amber" data-sync={sync.id}>
      <SyncFailures sync={sync} />
      {question !== null && (
        <div className="drive-act-ask">
          {t('drive.activityAgentNeedsYou')} <span>{question}</span>
        </div>
      )}
      {question === null && sync.fix && <div className="drive-act-meta">{t('drive.activityAgentStopped')}</div>}
      <div className="drive-act-actions">
        {question !== null && fixSession ? (
          <button type="button" className="drive-act-btn is-primary" onClick={() => onOpenSession(fixSession)}>{t('drive.activityAnswerInSession')}</button>
        ) : (
          <>
            <button type="button" className="drive-act-btn is-primary" disabled={handingOff} onClick={() => handOff(sync, 'fix')}>
              {driveSyncFixLabel(sync, t)}
            </button>
            <button type="button" className="drive-act-btn" disabled={handingOff} onClick={() => handOff(sync, 'retry')}>{t('drive.activityRetryFailed')}</button>
          </>
        )}
        <button type="button" className="drive-act-btn" disabled={clear.isPending} onClick={() => clear.mutate()}>{t('drive.activityClear')}</button>
        {question === null && sync.fix && fixSession && (
          <button type="button" className="drive-act-link" onClick={() => onOpenSession(fixSession)}>{t('drive.activityOpenSession')}</button>
        )}
      </div>
    </div>
  );
}

/** A failed sync an agent is working on (board frame 6 ③), with a link to watch its session. */
function WorkingRow({ sync, onOpenSession }: { sync: DriveSync; onOpenSession: (id: string) => void }) {
  const { t, resolved } = useLocale();
  const fixSession = sync.fixSessionId;
  return (
    <div className="drive-act-row" data-sync={sync.id}>
      <div className="drive-act-title">{sync.sourceName} → {sync.destPath}</div>
      <div className="drive-act-meta">
        {sync.failedCount > 0
          ? t('drive.activityFixingFiles', { count: sync.failedCount, formatted: formatUiNumber(sync.failedCount, resolved) })
          : t('drive.activityFixingSync')}
      </div>
      <div className="drive-act-actions">
        {sync.fix?.title && <span className="drive-act-meta">{sync.fix.title}</span>}
        {fixSession && (
          <button type="button" className="drive-act-link" onClick={() => onOpenSession(fixSession)}>{t('drive.activityOpenSession')}</button>
        )}
      </div>
    </div>
  );
}

function UploadRow({ upload }: { upload: DriveUpload }) {
  const { t } = useLocale();
  const fraction = upload.size ? upload.sentBytes / upload.size : 0;
  const name = upload.relativePath ?? upload.name;
  return (
    <div className="drive-act-row" data-upload={upload.key}>
      <div className="drive-act-title">
        {name} <span className="drive-act-dest">→ {upload.parentName}</span>
      </div>
      <Bar fraction={fraction} label={t('drive.activityUploadingLabel', { name })} />
      <div className="drive-act-meta">
        {pendingStatus(upload, t)} · {t('drive.bytesOf', { sent: formatSize(upload.sentBytes), total: formatSize(upload.size) })} <DrivePendingActions upload={upload} />
      </div>
    </div>
  );
}

/**
 * The activity log in the Drive chat panel (board drive-web 01 ⑤): Needs you, Agents working on it, Running, then each
 * day's work by session. No chat box here; the icon in the panel's corner goes back to the chat.
 */
export function DriveActivityView({
  held,
  syncs,
  uploads,
  onOpenChat,
}: {
  held: { group: DriveChatChangeGroup; chatTitle: string }[];
  syncs: DriveSync[];
  uploads: DriveUpload[];
  onOpenChat: (sessionId: string) => void;
}) {
  const { t, resolved } = useLocale();
  const navigate = useNavigate();
  const client = useQueryClient();
  const toast = useToast();
  const log = useInfiniteQuery(driveActivityQuery());
  const days = driveActivityDays(log.data?.pages.flatMap((page) => page.groups) ?? [], new Date(), t, resolved);

  const undoLine = useMutation({
    mutationFn: async (target: { kind: 'CHANGE_GROUP' | 'TRASH_GROUP'; id: string; sessionId: string | null }) => {
      if (target.kind === 'TRASH_GROUP') await restoreDriveGroup(target.id);
      else await undoDriveChatGroup(target.sessionId!, target.id);
    },
    onSuccess: () => client.invalidateQueries({ queryKey: ['drive'] }),
    onError: (e) => toast.warning(t('drive.failedUndo'), messageOf(e, t)),
  });

  // The row moves under Agents working on it the moment it is pressed, and back if the server refuses.
  const handOff = useMutation({
    mutationFn: ({ sync, mode }: { sync: DriveSync; mode: 'fix' | 'retry' }) => fixDriveSync(sync.id, mode),
    onMutate: ({ sync }) => {
      replaceDriveSync(driveSyncHandedOff(sync));
      return { before: sync };
    },
    onSuccess: async (answer) => {
      replaceDriveSync(answer.sync);
      await refreshDriveSyncs();
    },
    onError: (e, _vars, context) => {
      if (context) replaceDriveSync(context.before);
      void refreshDriveSyncs();
      toast.warning(t('drive.failedHandOffAgent'), messageOf(e, t));
    },
  });
  const openSession = (id: string) => navigate(`/sessions/${encodeId(id)}`);

  const needsYou = syncs.filter(syncNeedsYou);
  const working = syncs.filter(syncAgentWorking);
  const running = syncs.filter(syncRunning);
  const live = uploads.filter((u) => u.status !== 'done');
  const quiet = !held.length && !needsYou.length && !working.length && !running.length && !live.length && !days.length;

  return (
    <div className="drive-act" data-testid="drive-activity">
      {(held.length > 0 || needsYou.length > 0) && (
        <Section title={t('drive.activityNeedsYou')}>
          {held.map((h) => <HeldRow key={h.group.id} group={h.group} chatTitle={h.chatTitle} onOpenChat={onOpenChat} />)}
          {needsYou.map((sync) => (
            <SyncRow
              key={sync.id}
              sync={sync}
              handOff={(target, mode) => handOff.mutate({ sync: target, mode })}
              handingOff={handOff.isPending && handOff.variables?.sync.id === sync.id}
              onOpenSession={openSession}
            />
          ))}
        </Section>
      )}
      {working.length > 0 && (
        <Section title={t('drive.activityAgentsWorking')}>
          {working.map((sync) => <WorkingRow key={sync.id} sync={sync} onOpenSession={openSession} />)}
        </Section>
      )}
      {(running.length > 0 || live.length > 0) && (
        <Section title={t('drive.activityRunning')}>
          {running.map((sync) => (
            <div className="drive-act-row" key={sync.id} data-sync={sync.id}>
              <div className="drive-act-title">{sync.sourceName} → {sync.destPath}</div>
              <Bar fraction={syncFraction(sync)} label={t('drive.activitySyncingLabel', { name: sync.sourceName })} />
              <div className="drive-act-meta">
                {sync.filesTotal !== null
                  ? t('drive.syncFilesOf', {
                      done: formatUiNumber(sync.filesDone, resolved),
                      total: formatUiNumber(sync.filesTotal, resolved),
                    })
                  : t('drive.fileCount', {
                      count: sync.filesDone,
                      formatted: formatUiNumber(sync.filesDone, resolved),
                    })}
              </div>
            </div>
          ))}
          {live.map((u) => <UploadRow key={u.key} upload={u} />)}
        </Section>
      )}
      {days.map((day) => (
        <section className="drive-act-section" key={day.key} aria-label={day.label}>
          <h3 className="drive-act-h">{day.label}</h3>
          {day.groups.map((group) => (
            <div className="drive-act-group" key={`${group.sessionId ?? 'you'}-${group.at}`}>
              <div className="drive-act-ghead">
                <b>{group.sessionTitle ?? (group.sessionId ? t('drive.activitySessionFallback') : t('drive.you'))}</b>
                <span className="drive-act-meta">{formatWhen(group.at, new Date(), t, resolved)}</span>
                {group.sessionId && (
                  <button
                    type="button"
                    className="drive-act-link"
                    onClick={() => (group.isDriveChat ? onOpenChat(group.sessionId!) : navigate(`/sessions/${encodeId(group.sessionId!)}`))}
                  >
                    {group.isDriveChat ? t('drive.activityOpenChat') : t('drive.activityOpenSession')}
                  </button>
                )}
              </div>
              {group.lines.map((line) => {
                const label = driveActivityUndoLabel(line, t);
                return (
                  <div className="drive-act-line" key={`${line.op}-${line.folderPath}-${line.at}-${line.undo?.id ?? ''}`}>
                    <span>{driveActivityLineText(line, t, resolved)}</span>
                    {label && line.undo && (
                      <button
                        type="button"
                        className="drive-act-btn"
                        disabled={undoLine.isPending}
                        onClick={() => undoLine.mutate({ ...line.undo!, sessionId: group.sessionId })}
                      >
                        {label}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </section>
      ))}
      {log.hasNextPage && (
        <button type="button" className="drive-act-btn" disabled={log.isFetchingNextPage} onClick={() => log.fetchNextPage()}>{t('drive.activityShowOlder')}</button>
      )}
      {quiet && !log.isPending && <div className="drive-act-empty">{t('drive.activityEmpty')}</div>}
    </div>
  );
}
