import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CloseCircleFilled,
  CloudServerOutlined,
  LoadingOutlined,
  MinusCircleOutlined,
  StopOutlined,
} from '@ant-design/icons';
import { backgroundRow, type BackgroundRowInput, type SandboxView } from '@orbit/shared';
import { ApiError, deleteSandbox, listSandboxes, stopSandbox } from '../api';
import {
  deleteQuestion,
  accountDiskLine,
  historyTime,
  imageLine,
  orderSandboxes,
  purposeLine,
  stateLine,
  timeLine,
} from '../lib/sandboxRows';
import { useToast } from '../lib/toast';
import { ago } from '../lib/watches';
import { FoldedName, useRotation } from './BackgroundShellsTray';
import { Popconfirm } from './ui/Popconfirm';
import { useNow } from './WatchParts';

const QUERY_KEY = 'sandboxes';
const SETTLED = new Set(['STOPPED', 'FAILED', 'PURGED']);

/**
 * The Sandboxes row of the session panel (docs/sandbox-design.md §9, S11): one row per sandbox that runs for the
 * open session, running first, then stopped, then deleted. Each is headed by its purpose, with its image's short name and digest,
 * its disk used of its size and the time left or the purge date under it, and its state beside it; one made before
 * create asked for a purpose is headed by its image. Stop is on a running one and Delete on kept sandboxes, which asks first and
 * names what is deleted. Drawn in the Background processes tray's shell (`.bg-tray`) and rows (`.bg-shell`), and folded
 * by the Background row's shared rule (docs/mocks/background-processes-row v2): one running sandbox is named; several
 * running take turns, newest first; with none running, the one that stopped last is named. Its mark sits at the right
 * edge, after "N running" when more than one is listed and any runs. Unlike that row, a settled sandbox stays after the
 * person's next message: the panel keeps every sandbox of the session, deleted ones too. Hidden while the session has
 * none and while the server has sandboxes off (the route is a 404).
 */
export function SessionSandboxesStrip({ sessionId }: { sessionId: string }) {
  const [open, setOpen] = useState(false);
  const toast = useToast();
  const client = useQueryClient();
  const now = useNow(30_000);
  const query = useQuery({
    queryKey: [QUERY_KEY, sessionId],
    queryFn: () => listSandboxes(sessionId),
    retry: (count, error) => !(error instanceof ApiError && error.status === 404) && count < 2,
    // A stop or a wake takes seconds: read again soon while any sandbox is between states.
    refetchInterval: (q) => (q.state.data?.some((row) => row.state !== 'RUNNING' && !SETTLED.has(row.state)) ? 3_000 : 30_000),
  });
  const refresh = () => client.invalidateQueries({ queryKey: [QUERY_KEY] });
  const stop = useMutation({
    mutationFn: (id: string) => stopSandbox(id),
    onSuccess: refresh,
    onError: (error: Error) => toast.error(error.message),
  });
  const remove = useMutation({
    mutationFn: (id: string) => deleteSandbox(id),
    onSuccess: refresh,
    onError: (error: Error) => toast.error(error.message),
  });
  // The server narrows the list to this session; an apiserver from before that parameter answers the whole account's.
  const rows = orderSandboxes((query.data ?? []).filter((row) => row.runsForSessionId === sessionId));
  // No cut-off: a settled sandbox stays named until it leaves the list.
  const folded = backgroundRow(rows.map(asBackgroundItem), null, true);
  const rotation = useRotation(folded.hidden ? null : folded.name, open);
  if (folded.hidden) return null;
  const { name, countLine: count } = folded;
  const markState =
    name.mode === 'rotate' ? 'RUNNING' : (rows.find((row) => row.id === name.item.id)?.state ?? 'RUNNING');
  const spoken = count ?? (name.mode === 'rotate' ? name.items[0].name : name.item.name);
  return (
    <div className={`bg-tray sandbox-strip${open ? ' bg-open' : ''}`}>
      <div className="bg-tray-row" onClick={() => setOpen((o) => !o)}>
        <CloudServerOutlined className="bg-tray-ico" />
        {open ? (
          <>
            <span className="bg-tray-title">Sandboxes</span>
            {count && <span className="bg-tray-count">{count}</span>}
          </>
        ) : (
          <>
            <span className="bg-tray-title bg-tray-label">Sandboxes</span>
            <FoldedName name={name} rotation={rotation} />
          </>
        )}
        <span className="wt-spacer" />
        {!open && count && <span className="bg-tray-count">{count}</span>}
        {!open && <SandboxMark state={markState} />}
        <button
          type="button"
          className="wt-expand"
          onClick={(event) => {
            event.stopPropagation();
            setOpen((o) => !o);
          }}
          aria-expanded={open}
          aria-label={open ? 'Hide sandboxes' : `Sandboxes, ${spoken}`}
        >
          {open ? '▾' : '▸'}
        </button>
      </div>
      {open && (
        <div className="bg-tray-list">
          {rows.map((row) => (
            <SandboxRow
              key={row.id}
              row={row}
              now={now}
              onStop={() => stop.mutateAsync(row.id)}
              onDelete={() => remove.mutateAsync(row.id)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * A sandbox as an item of the Background row's rule: named by its purpose, else its image; running until it settles.
 * No stop time is kept, so a stopped one ends at its purge date (always 30 days after its last stop), a deleted one when
 * it was deleted, and a failed one, which has neither, when it was created.
 */
function asBackgroundItem(row: SandboxView): BackgroundRowInput {
  return {
    shellId: row.id,
    command: imageLine(row).image,
    description: purposeLine(row) ?? undefined,
    startedSeq: Date.parse(row.createdAt),
    status: !SETTLED.has(row.state) ? 'running' : row.state === 'FAILED' ? 'failed' : 'killed',
    endedAt: row.purgedAt ?? row.purgeAt ?? row.createdAt,
  };
}

/** The folded row's mark, in the Background row's icons: a spinner until it settles, then stopped, failed or deleted. */
function SandboxMark({ state }: { state: SandboxView['state'] }) {
  if (state === 'FAILED') return <CloseCircleFilled className="chat-tool-status err" />;
  if (state === 'STOPPED') return <StopOutlined className="chat-tool-status pending" />;
  if (state === 'PURGED') return <MinusCircleOutlined className="chat-tool-status pending" />;
  return <LoadingOutlined spin className="chat-tool-status running" />;
}

function SandboxRow({
  row,
  now,
  onStop,
  onDelete,
}: {
  row: SandboxView;
  now: number;
  onStop: () => Promise<unknown>;
  onDelete: () => Promise<unknown>;
}) {
  const { image, digest } = imageLine(row);
  const purpose = purposeLine(row);
  const imageText = (
    <>
      {image}
      {digest && <span className="bg-shell-id sandbox-digest"> @{digest}</span>}
    </>
  );
  const time = timeLine(row, now);
  const question = row.state === 'PURGED' ? null : deleteQuestion(row);
  const purgedAt = row.state === 'PURGED' ? row.purgedAt : null;
  return (
    <div className={`bg-shell sandbox-row sandbox-${row.state.toLowerCase()}`} data-sandbox-state={row.state}>
      <div className="bg-shell-head">
        {purpose ? (
          <span className="bg-shell-cmd sandbox-purpose" title={purpose}>
            {purpose}
          </span>
        ) : (
          <span className="bg-shell-cmd sandbox-image">{imageText}</span>
        )}
        <span className="sandbox-state" title={purgedAt ? historyTime(purgedAt) : undefined}>
          {stateLine(row)}{purgedAt && ` ${ago(purgedAt, now)}`}
        </span>
        {row.state === 'RUNNING' && (
          <Popconfirm
            title="Stop this sandbox?"
            description="Its processes end. Its disk is kept for 30 days, and it can be woken with everything as it was."
            confirmText="Stop"
            danger
            onConfirm={onStop}
            trigger={
              <button type="button" className="chat-subagent-link chat-job-stop-btn">
                Stop
              </button>
            }
          />
        )}
        {question && (
          <Popconfirm
            title={question.title}
            description={question.description}
            confirmText="Delete"
            danger
            onConfirm={onDelete}
            trigger={
              <button type="button" className="chat-subagent-link chat-job-stop-btn">
                Delete
              </button>
            }
          />
        )}
      </div>
      <div className="bg-shell-sub sandbox-facts">
        {purpose && (
          <>
            <span className="sandbox-image">{imageText}</span>
            {' · '}
          </>
        )}
        {[accountDiskLine(row), time].filter(Boolean).join(' · ')}
      </div>
    </div>
  );
}
