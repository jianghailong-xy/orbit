import { useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { PauseCircleOutlined, PlayCircleOutlined } from '@ant-design/icons';
import { api } from '../api';
import {
  PAUSE_MAX_MINUTES, PAUSE_PRESETS, accountIsPaused, pauseMinutesUntil, pauseRemaining, pauseReset, pauseResumeTime, usePauseClock,
  type PauseReset,
} from '../lib/accountPause';
import type { PlanUsageDisplayRow } from '../lib/planUsage';
import { formatResetTime } from '../lib/providerPools';
import { runAtIso, runAtLocalValue } from '../lib/taskSchedule';
import { useToast } from '../lib/toast';
import { Badge, type BadgeProps } from './ui/Badge';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';
import { Input } from './ui/Input';
import { Radio, RadioGroup } from './ui/Radio';
import { Tooltip } from './ui/Tooltip';

// A status colour as the status helpers name it (lib/providerPools memberStatus, RunnerEngines), as a
// badge tone: the preset colours draw as themselves, `processing` in the primary colour.
const TONES: Record<string, BadgeProps['tone']> = {
  green: 'green', orange: 'orange', red: 'red', gold: 'gold', blue: 'blue', processing: 'info', default: 'default',
};
export const statusTone = (color: string): BadgeProps['tone'] => TONES[color] ?? 'default';

export function AccountPauseStatus({ until, now, status, detail, className = '', dot = false }: {
  until?: string | null;
  className?: string;
  detail?: string;
  now: number;
  status: { label: string; color: string };
  /** A coloured dot before plain words instead of a filled badge: where the row's buttons sit beside it
   *  and a badge would read as one more of them (an account pool's rows, settings-buttons board 02). */
  dot?: boolean;
}) {
  const paused = accountIsPaused(until, now);
  const extra = detail ?? (status.label === 'Available' ? null : status.label);
  const tone = statusTone(paused ? 'orange' : status.color);
  const label = paused ? `Paused until ${pauseResumeTime(until!, now)}` : status.label;
  return (
    <div className={`re-status ${className}`.trim()}>
      {dot ? (
        <Tooltip content={label} truncatedOnly>
          <span className={`account-status-dot account-status-dot-${tone}`}>
            {label}
          </span>
        </Tooltip>
      ) : (
        <Tooltip content={label} truncatedOnly>
          <Badge tone={tone}>
            {label}
          </Badge>
        </Tooltip>
      )}
      {paused && <div className="account-pause-remaining">{pauseRemaining(until!, now)}{extra && ` · ${extra}`}</div>}
    </div>
  );
}

export interface AccountPauseControls {
  paused: boolean;
  pending: boolean;
  choose: () => void;
  resume: () => void;
}

/** A moment as a datetime-local field holds it, to the minute. */
const localMinute = (at: number): string => runAtLocalValue(new Date(Math.floor(at / 60_000) * 60_000).toISOString());

/** The same timed pause for a runner's account and a member of an account pool. */
export function AccountPauseActions({ name, until, endpoint, windows = [], shared = false, pool = false, children }: {
  name: string;
  until?: string | null;
  endpoint: string;
  /** The account's quota windows, whose reset a pause can wait for. */
  windows?: PlanUsageDisplayRow[];
  shared?: boolean;
  pool?: boolean;
  children?: (controls: AccountPauseControls) => ReactNode;
}) {
  const now = usePauseClock(until);
  const paused = accountIsPaused(until, now);
  const [open, setOpen] = useState(false);
  const [startedAt, setStartedAt] = useState(Date.now);
  const [duration, setDuration] = useState<number | 'reset' | 'custom'>(8 * 60);
  // When the quota resets, as the dialog opened: a reading that lands meanwhile moves no choice.
  const [reset, setReset] = useState<PauseReset | null>(null);
  const [custom, setCustom] = useState('');
  const qc = useQueryClient();
  const message = useToast();
  const minutesAt = (at: number): number | null =>
    duration === 'reset' ? reset && pauseMinutesUntil(reset.at, at)
      : duration === 'custom' ? pauseMinutesUntil(Date.parse(runAtIso(custom) ?? ''), at)
        : duration;
  const minutes = minutesAt(startedAt);
  useEffect(() => {
    if (!open) return;
    const timer = setInterval(() => setStartedAt(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [open]);
  const pause = useMutation({
    mutationFn: (durationMinutes: number | null) => api(endpoint, { method: 'POST', body: { durationMinutes } }),
    onSuccess: (_, durationMinutes) => {
      setOpen(false);
      void qc.invalidateQueries({ queryKey: [pool ? 'providers' : 'runners'] });
      message.success(durationMinutes === null ? `${name} resumed` : `${name} paused`);
    },
    onError: (error: Error) => { message.error("Couldn't update the account pause", error.message); },
  });
  const choose = () => {
    const at = Date.now();
    const next = pauseReset(windows, at);
    setStartedAt(at);
    setReset(next);
    setDuration(next ? 'reset' : 8 * 60);
    setCustom(localMinute(at + 24 * 60 * 60_000));
    setOpen(true);
  };
  const submit = () => {
    // Read again at the press: a reset or a chosen time is a moment, not a length.
    const chosen = minutesAt(Date.now());
    if (chosen === null) setStartedAt(Date.now());
    else pause.mutate(chosen);
  };
  const resume = () => pause.mutate(null);
  return (
    <>
      {children ? children({ paused, pending: pause.isPending, choose, resume }) : <span className="account-pause-actions">
        {paused ? (
          <>
            <Button size="small" icon={<PlayCircleOutlined />} loading={pause.isPending} onClick={resume}>Resume Now</Button>
            <Button size="small" variant="text" onClick={choose} disabled={pause.isPending}>Change Duration</Button>
          </>
        ) : (
          <Button size="small" icon={<PauseCircleOutlined />} onClick={choose}>Pause…</Button>
        )}
      </span>}
      {open && (
        <Dialog open width={460} className="account-pause-dialog" title={paused ? 'Change pause duration' : 'Pause account'} onClose={() => !pause.isPending && setOpen(false)}
          footer={<><Button disabled={pause.isPending} onClick={() => setOpen(false)}>Cancel</Button><Button variant="primary" disabled={minutes === null} loading={pause.isPending} onClick={submit}>{paused ? 'Update Pause' : 'Pause Account'}</Button></>}>
          <div className="account-pause-name">{name}</div>
          <p className="account-pause-copy">The current turn finishes normally. {pool ? 'Future turns skip this account and use the other available accounts.' : 'Future turns skip this account. Sessions set to this account wait until it resumes, or you choose another account.'}</p>
          {shared && <div className="account-pause-scope">This pauses the account for everyone in this pool.</div>}
          <RadioGroup<number | 'reset' | 'custom'> className="account-pause-durations" aria-label="Pause for" value={duration} onValueChange={setDuration}>
            {reset && <Radio value="reset">Until quota resets<span className="account-pause-reset">{reset.label} · {formatResetTime(new Date(reset.at).toISOString(), startedAt)}</span></Radio>}
            {PAUSE_PRESETS.map((preset) => <Radio key={preset.minutes} value={preset.minutes}>{preset.label}</Radio>)}
            <Radio value="custom">Custom</Radio>
          </RadioGroup>
          {duration === 'custom' && <label className="account-pause-custom">Resume at<Input type="datetime-local" value={custom} min={localMinute(startedAt)} max={localMinute(startedAt + PAUSE_MAX_MINUTES * 60_000)} invalid={minutes === null} onChange={(event) => setCustom(event.target.value)} /></label>}
          <div className="account-pause-preview">{minutes !== null ? <>Automatically resumes at <b>{formatResetTime(new Date(startedAt + minutes * 60_000).toISOString(), startedAt)}</b>.</> : 'Choose a time within the next 7 days.'}</div>
        </Dialog>
      )}
    </>
  );
}
