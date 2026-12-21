import { useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { PauseCircleOutlined, PlayCircleOutlined } from '@ant-design/icons';
import { api } from '../api';
import { accountIsPaused, pauseRemaining, pauseResumeTime, usePauseClock } from '../lib/accountPause';
import { renderSegments, useLocale } from '../lib/locale';
import { useToast } from '../lib/toast';
import { Badge, type BadgeProps } from './ui/Badge';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';
import { NumberInput } from './ui/NumberInput';
import { Radio, RadioGroup } from './ui/Radio';
import { Tooltip } from './ui/Tooltip';

// A status colour as the status helpers name it (lib/providerPools memberStatus, RunnerEngines), as a
// badge tone: the preset colours draw as themselves, `processing` in the primary colour.
const TONES: Record<string, BadgeProps['tone']> = {
  green: 'green', orange: 'orange', red: 'red', gold: 'gold', blue: 'blue', processing: 'info', default: 'default',
};
export const statusTone = (color: string): BadgeProps['tone'] => TONES[color] ?? 'default';

const DURATIONS = [1, 2, 4, 8] as const;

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
  const { t, resolved } = useLocale();
  const paused = accountIsPaused(until, now);
  const extra = detail ?? (status.label === t('settings.poolStatusAvailable') ? null : status.label);
  const tone = statusTone(paused ? 'orange' : status.color);
  const label = paused ? t('settings.poolStatusPausedUntil', { when: pauseResumeTime(until!, now, resolved) }) : status.label;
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
      {paused && <div className="account-pause-remaining">{pauseRemaining(until!, now, t)}{extra && ` · ${extra}`}</div>}
    </div>
  );
}

export interface AccountPauseControls {
  paused: boolean;
  pending: boolean;
  choose: () => void;
  resume: () => void;
}

/** The same timed pause for a runner's account and a member of an account pool. */
export function AccountPauseActions({ name, until, endpoint, shared = false, pool = false, children }: {
  name: string;
  until?: string | null;
  endpoint: string;
  shared?: boolean;
  pool?: boolean;
  children?: (controls: AccountPauseControls) => ReactNode;
}) {
  const { t, segments, resolved } = useLocale();
  const now = usePauseClock(until);
  const paused = accountIsPaused(until, now);
  const [open, setOpen] = useState(false);
  const [startedAt, setStartedAt] = useState(Date.now);
  const [duration, setDuration] = useState<number | 'custom'>(2);
  const [custom, setCustom] = useState<number | null>(3);
  const qc = useQueryClient();
  const message = useToast();
  const hours = duration === 'custom' ? custom : duration;
  const minutes = hours === null ? null : Math.round(hours * 60);
  const valid = hours !== null && Number.isFinite(hours) && minutes !== null &&
    Math.abs(hours * 60 - minutes) < 0.00001 && minutes >= 1 && minutes <= 10_080;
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
      message.success(durationMinutes === null ? t('projects.runnerPauseResumed', { name }) : t('projects.runnerPausePaused', { name }));
    },
    onError: (error: Error) => { message.error(t('projects.runnerPauseFailed'), error.message); },
  });
  const choose = () => { setStartedAt(Date.now()); setDuration(2); setCustom(3); setOpen(true); };
  const resume = () => pause.mutate(null);
  return (
    <>
      {children ? children({ paused, pending: pause.isPending, choose, resume }) : <span className="account-pause-actions">
        {paused ? (
          <>
            <Button size="small" icon={<PlayCircleOutlined />} loading={pause.isPending} onClick={resume}>{t('settings.poolResumeNow')}</Button>
            <Button size="small" variant="text" onClick={choose} disabled={pause.isPending}>{t('settings.poolChangeDuration')}</Button>
          </>
        ) : (
          <Button size="small" icon={<PauseCircleOutlined />} onClick={choose}>{t('settings.poolPauseEllipsis')}</Button>
        )}
      </span>}
      {open && (
        <Dialog open width={460} className="account-pause-dialog" title={paused ? t('projects.runnerPauseChangeTitle') : t('projects.runnerPauseTitle')} onClose={() => !pause.isPending && setOpen(false)}
          footer={<><Button disabled={pause.isPending} onClick={() => setOpen(false)}>{t('common.cancel')}</Button><Button variant="primary" disabled={!valid} loading={pause.isPending} onClick={() => valid && pause.mutate(minutes!)}>{paused ? t('projects.runnerPauseUpdate') : t('projects.runnerPauseConfirm')}</Button></>}>
          <div className="account-pause-name">{name}</div>
          <p className="account-pause-copy">{t(pool ? 'projects.runnerPausePoolNote' : 'projects.runnerPauseNote')}</p>
          {shared && <div className="account-pause-scope">{t('projects.runnerPauseShared')}</div>}
          <RadioGroup<number | 'custom'> className="account-pause-durations" aria-label={t('projects.runnerPauseFor')} variant="button" buttonStyle="solid" value={duration} onValueChange={setDuration}>
            {DURATIONS.map((value) => <Radio key={value} value={value}>{t('projects.runnerPauseHoursShort', { hours: String(value) })}</Radio>)}
            <Radio value="custom">{t('settings.accessTokensPresetCustom')}</Radio>
          </RadioGroup>
          {duration === 'custom' && <label className="account-pause-custom">{t('projects.runnerPauseHours')}<NumberInput aria-label={t('projects.runnerPauseHoursLabel')} min={1 / 60} max={168} step={0.5} value={custom} onValueChange={setCustom} /><span>{t('projects.runnerPauseMax')}</span></label>}
          <div className="account-pause-preview">{valid ? renderSegments(segments('projects.runnerPauseResumesAt', { time: pauseResumeTime(new Date(startedAt + minutes! * 60_000).toISOString(), startedAt, resolved) }), { 0: (time) => <b>{time}</b> }) : t('projects.runnerPauseInvalid')}</div>
        </Dialog>
      )}
    </>
  );
}
