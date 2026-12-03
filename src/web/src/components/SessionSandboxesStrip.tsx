import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CloudServerOutlined } from '@ant-design/icons';
import type { SandboxView } from '@orbit/shared';
import { ApiError, deleteSandbox, listSandboxes, stopSandbox } from '../api';
import {
  deleteQuestion,
  diskLine,
  imageLine,
  orderSandboxes,
  runsForLine,
  stateLine,
  timeLine,
} from '../lib/sandboxRows';
import { useToast } from '../lib/toast';
import { Popconfirm } from './ui/Popconfirm';
import { useNow } from './WatchParts';

const QUERY_KEY = ['sandboxes'] as const;
const SETTLED = new Set(['STOPPED', 'FAILED', 'PURGED']);

/**
 * The Sandboxes row of the session panel (docs/sandbox-design.md §9, S11): one row per sandbox of the account,
 * running first, then stopped. Each says its image and digest, its disk used of its size, its state, the session
 * it runs for (or "you") and the time left or the purge date, with Stop on a running one and Delete on any, which
 * asks first and names what is deleted. Drawn in the Background processes tray's shell (`.bg-tray`) and rows
 * (`.bg-shell`). Hidden while the account has none and while the server has sandboxes off (the route is a 404).
 */
export function SessionSandboxesStrip({
  sessionId,
  sessionTitleOf,
}: {
  /** The open session, so a sandbox running for it reads "this session". */
  sessionId: string | null;
  sessionTitleOf: (sessionId: string) => string | null;
}) {
  const [open, setOpen] = useState(false);
  const toast = useToast();
  const client = useQueryClient();
  const now = useNow(30_000);
  const query = useQuery({
    queryKey: QUERY_KEY,
    queryFn: listSandboxes,
    retry: (count, error) => !(error instanceof ApiError && error.status === 404) && count < 2,
    // A stop or a wake takes seconds: read again soon while any sandbox is between states.
    refetchInterval: (q) => (q.state.data?.some((row) => row.state !== 'RUNNING' && !SETTLED.has(row.state)) ? 3_000 : 30_000),
  });
  const refresh = () => client.invalidateQueries({ queryKey: QUERY_KEY });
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
  const rows = orderSandboxes((query.data ?? []).filter((row) => row.state !== 'PURGED'));
  if (rows.length === 0) return null;
  const running = rows.filter((row) => row.state === 'RUNNING').length;
  const summary = running > 0 ? `${running} running` : 'none running';
  return (
    <div className={`bg-tray sandbox-strip${open ? ' bg-open' : ''}`}>
      <div className="bg-tray-row" onClick={() => setOpen((o) => !o)}>
        <CloudServerOutlined className="bg-tray-ico" />
        <span className="bg-tray-title bg-tray-label">Sandboxes</span>
        <span className="wt-spacer" />
        <span className="bg-tray-count">
          {rows.length} · {summary}
        </span>
        <button
          type="button"
          className="wt-expand"
          onClick={(event) => {
            event.stopPropagation();
            setOpen((o) => !o);
          }}
          aria-expanded={open}
          aria-label={open ? 'Hide sandboxes' : `Show ${rows.length} sandboxes`}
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
              runsFor={runsForLine(row, sessionTitleOf, sessionId)}
              onStop={() => stop.mutateAsync(row.id)}
              onDelete={() => remove.mutateAsync(row.id)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function SandboxRow({
  row,
  now,
  runsFor,
  onStop,
  onDelete,
}: {
  row: SandboxView;
  now: number;
  runsFor: string;
  onStop: () => Promise<unknown>;
  onDelete: () => Promise<unknown>;
}) {
  const { image, digest } = imageLine(row);
  const time = timeLine(row, now);
  const question = deleteQuestion(row);
  return (
    <div className={`bg-shell sandbox-row sandbox-${row.state.toLowerCase()}`} data-sandbox-state={row.state}>
      <div className="bg-shell-head">
        <span className="bg-shell-cmd sandbox-image">
          {image}
          {digest && <span className="bg-shell-id sandbox-digest"> @{digest}</span>}
        </span>
        <span className="sandbox-state">{stateLine(row)}</span>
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
      </div>
      <div className="bg-shell-sub sandbox-facts">
        {[diskLine(row), `runs for ${runsFor}`, time].filter(Boolean).join(' · ')}
      </div>
    </div>
  );
}
