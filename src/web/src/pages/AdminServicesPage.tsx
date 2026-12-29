import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import type { ServiceAdminChange, ServiceAdminSettings } from '@orbit/shared';
import { allowAdminServiceRoute, api, listAdminServiceRoutes, revokeAdminServiceRoute } from '../api';
import { SettingsCard, SettingsHeader, SettingsRow, SettingsSection } from '../components/settings';
import { Button } from '../components/ui/Button';
import { NumberInput } from '../components/ui/NumberInput';
import { Spinner } from '../components/ui/Spinner';
import { formatPublicUntil } from '../lib/sandboxRows';
import { useToast } from '../lib/toast';

export const serviceAdminQuery = () =>
  queryOptions({
    queryKey: ['admin', 'services'] as const,
    queryFn: () => api<ServiceAdminSettings>('/admin/services'),
  });

export const adminServiceRoutesQuery = () =>
  queryOptions({
    queryKey: ['admin', 'services', 'routes'] as const,
    queryFn: () => listAdminServiceRoutes(),
  });

export const LARGEST_SERVICE_CPU_LABEL = 'Largest app CPU';
export const LARGEST_SERVICE_DISK_LABEL = 'Largest app disk (GiB)';
export const MAX_SERVICES_PER_ACCOUNT_LABEL = 'Max apps per account';

const cores = (cpu: number): string => (cpu === 1 ? '1 core' : `${cpu} cores`);

export function largestServiceText(largestCpu: number | null, memoryGiBPerCore: number, diskGiBPerCore: number): string {
  const ratio = `Memory follows CPU at ${memoryGiBPerCore} GiB per core, and disk at ${diskGiBPerCore} GiB per core unless the app asks for another size`;
  if (largestCpu === null) {
    return `No limit: a hosted app may ask for as much CPU as the cluster's quota has room for. ${ratio}.`;
  }
  return (
    `The most CPU one hosted app may ask for, in steps of 0.25. ${ratio}, so an app of ${cores(largestCpu)} has `
    + `${largestCpu * memoryGiBPerCore} GiB of memory and a ${Math.ceil(largestCpu * diskGiBPerCore)} GiB disk. Leave empty for no limit.`
  );
}

/**
 * Admin → Apps (docs/cloud-services-design.md §6):
 * - Largest app CPU
 * - Largest app disk
 * - Max apps per account
 * - Public apps, and those revoked, with visitors' abuse reports: Revoke, and Allow again
 */
export function AdminServicesPage() {
  const message = useToast();
  const qc = useQueryClient();
  const settings = useQuery(serviceAdminQuery());
  const routesQ = useQuery({ ...adminServiceRoutesQuery(), enabled: settings.isSuccess });
  const cpuFieldId = useId();
  const diskFieldId = useId();
  const capFieldId = useId();
  const [cpuDraft, setCpuDraft] = useState<number | null | undefined>(undefined);
  const [diskDraft, setDiskDraft] = useState<number | null | undefined>(undefined);
  const [capDraft, setCapDraft] = useState<number | null | undefined>(undefined);

  const save = useMutation({
    mutationFn: (change: ServiceAdminChange) =>
      api<ServiceAdminSettings>('/admin/services', { method: 'PUT', body: change }),
    onSuccess: (saved) => {
      qc.setQueryData(serviceAdminQuery().queryKey, saved);
      setCpuDraft(undefined);
      setDiskDraft(undefined);
      setCapDraft(undefined);
      message.success('App settings saved');
    },
    onError: (e: Error) => message.error("Couldn't change the setting", e.message),
  });

  const revoke = useMutation({
    mutationFn: (id: string) => revokeAdminServiceRoute(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: adminServiceRoutesQuery().queryKey });
      message.success('Public app route revoked');
    },
    onError: (e: Error) => message.error("Couldn't revoke the route", e.message),
  });

  const allow = useMutation({
    mutationFn: (id: string) => allowAdminServiceRoute(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: adminServiceRoutesQuery().queryKey });
      message.success('The owner can make the app public again');
    },
    onError: (e: Error) => message.error("Couldn't allow public access", e.message),
  });

  if (settings.isPending || settings.isError) {
    return (
      <div className="settings-page">
        <SettingsHeader title="Apps" description="Limits and active public routes for Orbit Cloud hosted apps." />
        {settings.isPending ? (
          <Spinner />
        ) : (
          <p className="admin-signin-error" role="alert">
            Couldn’t load the app settings: {settings.error.message}
          </p>
        )}
      </div>
    );
  }

  const largestCpu = cpuDraft === undefined ? settings.data.largestCpu : cpuDraft;
  const largestDiskGiB = diskDraft === undefined ? settings.data.largestDiskGiB : diskDraft;
  const maxServicesPerAccount = capDraft === undefined ? settings.data.maxServicesPerAccount : capDraft;
  const cpuChanged = largestCpu !== settings.data.largestCpu;
  const diskChanged = largestDiskGiB !== settings.data.largestDiskGiB;
  const capChanged = maxServicesPerAccount !== settings.data.maxServicesPerAccount;
  const changed = cpuChanged || diskChanged || capChanged;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!changed) return;
    const body: ServiceAdminChange = {};
    if (cpuChanged) body.largestCpu = largestCpu;
    if (diskChanged) body.largestDiskGiB = largestDiskGiB;
    if (capChanged) body.maxServicesPerAccount = maxServicesPerAccount;
    save.mutate(body);
  };

  const routes = routesQ.data?.routes ?? [];

  return (
    <div className="settings-page settings-page--wide">
      <form className="admin-form" onSubmit={submit}>
        <SettingsHeader title="Apps" description="Limits and active public routes for Orbit Cloud hosted apps." />
        <SettingsCard>
          <SettingsRow
            title={<label htmlFor={cpuFieldId}>{LARGEST_SERVICE_CPU_LABEL}</label>}
            description={largestServiceText(largestCpu, settings.data.memoryGiBPerCore, settings.data.diskGiBPerCore)}
            control={
              <NumberInput
                id={cpuFieldId}
                value={largestCpu}
                min={0.25}
                step={0.25}
                placeholder="No limit"
                style={{ width: 120 }}
                onValueChange={setCpuDraft}
              />
            }
          />
          <SettingsRow
            title={<label htmlFor={diskFieldId}>{LARGEST_SERVICE_DISK_LABEL}</label>}
            description="The largest disk one hosted app may ask for or grow to, from 4 GiB. Each deploy and backup makes a copy of it, so an app needs twice its disk in the cluster's quota. Leave empty for no limit."
            control={
              <NumberInput
                id={diskFieldId}
                value={largestDiskGiB}
                min={4}
                step={1}
                placeholder="No limit"
                style={{ width: 120 }}
                onValueChange={setDiskDraft}
              />
            }
          />
          <SettingsRow
            title={<label htmlFor={capFieldId}>{MAX_SERVICES_PER_ACCOUNT_LABEL}</label>}
            description="Maximum number of active hosted apps one account may keep at once. Leave empty for no limit."
            control={
              <NumberInput
                id={capFieldId}
                value={maxServicesPerAccount}
                min={1}
                step={1}
                placeholder="No limit"
                style={{ width: 120 }}
                onValueChange={setCapDraft}
              />
            }
          />
        </SettingsCard>
        <div className="admin-form-actions">
          <Button variant="primary" type="submit" disabled={!changed} loading={save.isPending}>
            Save
          </Button>
        </div>
      </form>

      <SettingsSection title="Active public routes">
        <SettingsCard>
          {routesQ.isPending ? (
            <div className="settings-row settings-empty">
              <Spinner />
            </div>
          ) : routesQ.isError ? (
            <div className="settings-row settings-empty">
              Couldn’t load active public routes: {routesQ.error.message}
            </div>
          ) : routes.length === 0 ? (
            <div className="settings-row settings-empty">No active public routes.</div>
          ) : (
            <div className="admin-previews-scroll" role="region" aria-label="Active public routes" tabIndex={0}>
              <table className="admin-previews-table">
                <thead>
                  <tr>
                    <th>Host</th>
                    <th>App</th>
                    <th>Port</th>
                    <th>Owner</th>
                    <th>Public until</th>
                    <th>Abuse reports</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {routes.map((route) => (
                    <tr key={route.id} data-service-route-id={route.id}>
                      <td>{route.host}</td>
                      <td>{route.serviceName}</td>
                      <td>{route.port}</td>
                      <td>{route.ownerEmail}</td>
                      <td>
                        {route.blockedAt
                          ? `Revoked ${formatPublicUntil(route.blockedAt)}`
                          : route.publicUntil ? formatPublicUntil(route.publicUntil) : 'Its owner turns it off'}
                      </td>
                      <td>
                        {route.reportCount === 0 ? 'None' : (
                          <details>
                            <summary>{route.reportCount}</summary>
                            {route.latestReports.map((report) => (
                              <p key={report.at + report.reason}>
                                {formatPublicUntil(report.at)}: {report.reason}
                                {report.details && ` (${report.details})`}
                              </p>
                            ))}
                          </details>
                        )}
                      </td>
                      <td>
                        {route.blockedAt ? (
                          <Button
                            size="small"
                            loading={allow.isPending && allow.variables === route.id}
                            onClick={() => allow.mutate(route.id)}
                          >
                            Allow again
                          </Button>
                        ) : (
                          <Button
                            size="small"
                            danger
                            loading={revoke.isPending && revoke.variables === route.id}
                            onClick={() => revoke.mutate(route.id)}
                          >
                            Revoke
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}
