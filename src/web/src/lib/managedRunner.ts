// The signed-in owner's managed runner, as the web reads it (docs/managed-runner-design.md, "Server
// and three client interfaces"). The capability comes first: a server from before the feature, the
// switch off, or a contract this client does not know all leave every page exactly as it was —
// no status read, no managed UI. What is shown is @orbit/shared's `managedRunnerDisplay`, the same
// reading OrbitKit mirrors, so Web, macOS and iOS say the same thing about the same state.

import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef } from 'react';
import {
  MANAGED_RUNNER_STATUS_POLL_SECONDS,
  firstSessionProvider,
  managedRunnerDisplay,
  managedRunnerRow,
  managedRunnersOffered,
  type ManagedRunnerDisplay,
  type ManagedRunnerRow,
  type ManagedRunnerStatus,
  type ServerCapabilities,
} from '@orbit/shared';
import { api, ApiError } from '../api';
import { routeId } from './idCodec';
import { machineName } from './machineSetup';
import { runnersQuery } from './queries';
import { isMyMachine, type WhoseMachine } from './teamMachines';
import { useToast } from './toast';
import { compatibleUuid } from './uuid';
import { useLocale } from './locale';
import { t as englishT, type createTranslator } from '@orbit/shared';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/** `GET /auth/capabilities`. A server that predates it answers 404: that is no capability, not an error. */
export const serverCapabilitiesQuery = () =>
  queryOptions({
    queryKey: ['auth', 'capabilities'],
    queryFn: async (): Promise<Partial<ServerCapabilities> | null> => {
      try {
        return await api<Partial<ServerCapabilities>>('/auth/capabilities');
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    },
    // The switch changes only when the server restarts.
    staleTime: 5 * 60_000,
    retry: 1,
  });

/**
 * Where first-run setup sends the account it just created. The registration guide, as always —
 * unless the server offers managed runners, in which case bootstrap has started one for it and the
 * default landing opens its setup card. A capability that cannot be read is no capability.
 */
export async function firstRunLanding(): Promise<string> {
  try {
    return managedRunnersOffered(await api('/auth/capabilities')) ? '/' : '/runners/register';
  } catch {
    return '/runners/register';
  }
}

/** `GET /managed-runner`: the owner's mapping as stored and derived. Reading it allocates nothing. */
export const managedRunnerStatusQuery = () =>
  queryOptions({
    queryKey: ['managed-runner'],
    queryFn: () => api<ManagedRunnerStatus>('/managed-runner'),
    retry: 1,
  });

export const managedRunnerPath = (sharedRunnerId?: string) =>
  sharedRunnerId ? `/runners/${sharedRunnerId}/managed` : '/managed-runner';

export const teamManagedRunnerQuery = (runnerId?: string) =>
  queryOptions({
    queryKey: ['managed-runner', 'shared', runnerId] as const,
    queryFn: () => api<ManagedRunnerStatus>(managedRunnerPath(runnerId)),
    enabled: !!runnerId,
    refetchInterval: (query) =>
      (managedRunnerDisplay(query.state.data)?.moving
        ? MANAGED_RUNNER_STATUS_POLL_SECONDS.moving
        : MANAGED_RUNNER_STATUS_POLL_SECONDS.settled) * 1000,
  });

export function useTeamManagedRunner(runnerId?: string): ManagedRunner | null {
  const { t } = useLocale();
  const { data: status } = useQuery(teamManagedRunnerQuery(runnerId));
  const display = managedRunnerDisplay(status, t);
  return status && display ? { status, display: { ...display, signIn: false, ensure: false } } : null;
}

export interface ManagedRunner {
  status: ManagedRunnerStatus;
  display: ManagedRunnerDisplay;
}

/**
 * The managed runner to show, or null for no managed UI. Read again every few seconds while the
 * state moves by itself and every half minute otherwise, while something on screen shows it.
 * `settled` is whether the answer is in: the capability read has finished, whatever it said, and
 * when it offers managed runners the status read has too. A failed read settles as no managed UI,
 * never as a wait. `ask` false reads nothing at all.
 */
export function useManagedRunner(ask = true): { managed: ManagedRunner | null; settled: boolean } {
  const { t } = useLocale();
  const capabilities = useQuery({ ...serverCapabilitiesQuery(), enabled: ask });
  const offered = ask && managedRunnersOffered(capabilities.data);
  const status = useQuery({
    ...managedRunnerStatusQuery(),
    enabled: offered,
    refetchInterval: (query) =>
      (managedRunnerDisplay(query.state.data, t)?.moving
        ? MANAGED_RUNNER_STATUS_POLL_SECONDS.moving
        : MANAGED_RUNNER_STATUS_POLL_SECONDS.settled) * 1000,
  });
  const display = offered ? managedRunnerDisplay(status.data, t) : null;
  return {
    managed: display && status.data ? { status: status.data, display } : null,
    settled: capabilities.isFetched && (!offered || status.isFetched),
  };
}

/**
 * The account's managed runner's id, as a page that shows a machine has already read it: the runner list's
 * row that says `managed`, else the managed status's runnerId (a server that predates the row's flag).
 * In a team it is the one assigned to the reader. Reads nothing itself, so any place that names a machine can ask.
 */
export function useManagedRunnerId(): string | null {
  const { t } = useLocale();
  const { data } = useQuery({ ...managedRunnerStatusQuery(), enabled: false });
  const { data: runners } = useQuery({ ...runnersQuery(), enabled: false });
  const flagged = (runners as Array<{ id?: string; managed?: boolean } & WhoseMachine> | undefined)?.find((runner) => runner.managed === true && isMyMachine(runner))?.id;
  return flagged ?? (managedRunnerDisplay(data, t) ? (data?.runnerId ?? null) : null);
}

/**
 * A list of machines with Orbit Cloud (the account's managed runner) first and the rest in their own
 * order, as every machine list draws them (docs/mocks/orbit-cloud-pinned). The list as given without one.
 */
export function managedFirst<T extends { id: string }>(runners: T[], managedId: string | null): T[] {
  if (!managedId) return runners;
  const at = runners.findIndex((runner) => routeId(runner.id) === routeId(managedId));
  if (at <= 0) return runners;
  return [runners[at], ...runners.slice(0, at), ...runners.slice(at + 1)];
}

/** machineName with the account's managed runner said as Orbit Cloud. */
export function useMachineName(): (runner: { id?: string; name?: string; displayName?: string | null; managed?: boolean }) => string {
  const { t } = useLocale();
  const managedId = useManagedRunnerId();
  return useCallback((runner) => machineName(runner, managedId, t), [managedId, t]);
}

/**
 * How a place that shows a runner by its heartbeat shows the account's managed runner instead
 * (docs/managed-runner-existing-account-entry-design.md, D4): the shared short label and tone, Asleep
 * rather than Offline. Null for any other runner, and for every runner with the feature off.
 */
export function managedRowOf(managed: ManagedRunner | null, runnerId: string | null | undefined, t: TranslateFn = englishT): ManagedRunnerRow | null {
  const id = managed?.status.runnerId;
  if (!id || !runnerId || routeId(id) !== routeId(runnerId)) return null;
  return managedRunnerRow(id, managed.status, t);
}

/** Refresh workspace defaults when the managed runner names a different first-session provider.
 * The server seeds any workspace on that runner that has no interactive history yet. */
export function useFollowFirstSessionProvider(managed: ManagedRunner | null): void {
  const qc = useQueryClient();
  const startsOn = managed ? firstSessionProvider(managed.status) : undefined;
  const seen = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (startsOn === undefined) return;
    if (seen.current !== undefined && seen.current !== startsOn) {
      void qc.invalidateQueries({ queryKey: ['workspaces'] });
    }
    seen.current = startsOn;
  }, [startsOn, qc]);
}

/**
 * A managed runner asleep (or going to sleep) while it waits for a login can only be signed in once it
 * is up again, so the page that signs it in wakes it when it is opened: one wake per page, its answer
 * written into the status read. Nothing for any other state, and nothing when the server offers no wake
 * (or is handed null, as a page that learns a model is already connected passes). The wake's own state
 * comes back so the page can be honest: `asked` once the auto-wake has fired, `pending` while it is in
 * flight, `refused` when the server would not take it, and `retry` for the button the page then offers.
 */
export function useWakeForSignIn(managed: ManagedRunner | null): {
  asked: boolean;
  pending: boolean;
  refused: boolean;
  retry: () => void;
} {
  const qc = useQueryClient();
  const asked = useRef(false);
  const status = managed?.status;
  const wanted = !!status && !!managed?.display.signIn && status.actions.canWake && status.desiredState === 'SLEEPING';
  const wake = useMutation({
    mutationFn: () =>
      api<ManagedRunnerStatus>('/managed-runner/wake', { method: 'POST', body: { idempotencyKey: compatibleUuid() } }),
    onSuccess: (next) => qc.setQueryData(managedRunnerStatusQuery().queryKey, next),
    onSettled: () => void qc.invalidateQueries({ queryKey: managedRunnerStatusQuery().queryKey }),
  });
  const { mutate } = wake;
  useEffect(() => {
    if (!wanted || asked.current) return;
    asked.current = true;
    mutate();
  }, [wanted, mutate]);
  return { asked: asked.current, pending: wake.isPending, refused: wake.isError, retry: () => wake.mutate() };
}

/**
 * Retry and Set up. Each press is one idempotency key; the answer (202 with the status) replaces the
 * status read, and a refusal — a revision another client moved, an account the server does not give
 * one to — is said with the server's own sentence and the status read again.
 */
export function useManagedRunnerActions(sharedRunnerId?: string) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const toast = useToast();
  const ownKey = managedRunnerStatusQuery().queryKey;
  const statusKey = sharedRunnerId ? teamManagedRunnerQuery(sharedRunnerId).queryKey : ownKey;
  const answered = (status: ManagedRunnerStatus) => {
    qc.setQueryData(statusKey, status);
  };
  const refused = (headline: string) => (error: Error) => {
    toast.error(headline, error.message);
    void qc.invalidateQueries({ queryKey: statusKey });
  };
  const retry = useMutation({
    mutationFn: (status: ManagedRunnerStatus) =>
      api<ManagedRunnerStatus>(`${managedRunnerPath(sharedRunnerId)}/retry`, {
        method: 'POST',
        body: { idempotencyKey: compatibleUuid(), revision: status.revision },
      }),
    onSuccess: answered,
    onError: refused(t('sessions.consoleManagedRetryFailed')),
  });
  const ensure = useMutation({
    mutationFn: () =>
      api<ManagedRunnerStatus>('/managed-runner/ensure', {
        method: 'POST',
        body: { idempotencyKey: compatibleUuid() },
      }),
    onSuccess: (status) => {
      qc.setQueryData(ownKey, status);
      void qc.invalidateQueries({ queryKey: ['resolve-machine'] });
      void qc.invalidateQueries({ queryKey: ['drive', 'chats'] });
      // The new mapping brings its runner into the machine list.
      void qc.invalidateQueries({ queryKey: ['runners'] });
    },
    onError: refused(t('sessions.consoleManagedSetUpFailed')),
  });
  return { retry, ensure };
}
