import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import type { SandboxAdminChange, SandboxAdminSettings } from '@orbit/shared';
import { api, listAdminPublicPreviews, revokeAdminPreview } from '../api';
import { SettingsCard, SettingsHeader, SettingsRow, SettingsSection } from '../components/settings';
import { Button } from '../components/ui/Button';
import { NumberInput } from '../components/ui/NumberInput';
import { Spinner } from '../components/ui/Spinner';
import { Switch } from '../components/ui/Switch';
import { formatPublicUntil } from '../lib/sandboxRows';
import { useToast } from '../lib/toast';

/** `GET` and `PUT /admin/sandboxes` (docs/sandbox-design.md §5). */
export const sandboxAdminQuery = () =>
  queryOptions({
    queryKey: ['admin', 'sandboxes'] as const,
    queryFn: () => api<SandboxAdminSettings>('/admin/sandboxes'),
  });

export const adminPublicPreviewsQuery = () =>
  queryOptions({
    queryKey: ['admin', 'sandboxes', 'previews'] as const,
    queryFn: () => listAdminPublicPreviews(),
  });

export const LARGEST_SANDBOX_LABEL = 'Largest sandbox (CPU cores)';

/** "16 cores", "1 core", "0.5 cores". */
const cores = (cpu: number): string => (cpu === 1 ? '1 core' : `${cpu} cores`);

/** What the limit in the field means: the memory and disk that come with it, or that nothing but the cluster bounds a sandbox. */
export function largestSandboxText(largestCpu: number | null, memoryGiBPerCore: number, diskGiBPerCore: number): string {
  const ratio = `Memory follows CPU at ${memoryGiBPerCore} GiB per core, and disk at ${diskGiBPerCore} GiB per core`;
  if (largestCpu === null) {
    return `No limit: a sandbox may ask for as much CPU as the cluster's quota has room for. ${ratio}.`;
  }
  return `The most CPU one sandbox may ask for, in steps of 0.5. ${ratio}, so a sandbox of ${cores(largestCpu)} has `
    + `${largestCpu * memoryGiBPerCore} GiB of memory and a ${Math.ceil(largestCpu * diskGiBPerCore)} GiB disk. Leave it empty for no limit.`;
}

/**
 * Admin → Sandboxes (docs/sandbox-design.md §5): the largest sandbox an account may create or wake, in CPU cores.
 * 16 until an administrator changes it; an empty field is no limit. It holds from the next create and the next wake.
 */
export function AdminSandboxesPage() {
  const message = useToast();
  const qc = useQueryClient();
  const settings = useQuery(sandboxAdminQuery());
  const previews = useQuery({ ...adminPublicPreviewsQuery(), enabled: settings.isSuccess });
  const fieldId = useId();
  // undefined: untouched, the field shows what is saved.
  const [draft, setDraft] = useState<number | null | undefined>(undefined);
  const [publicDraft, setPublicDraft] = useState<boolean | undefined>(undefined);
  const save = useMutation({
    mutationFn: (change: SandboxAdminChange) =>
      api<SandboxAdminSettings>('/admin/sandboxes', { method: 'PUT', body: change }),
    onSuccess: (saved, sent) => {
      qc.setQueryData(sandboxAdminQuery().queryKey, saved);
      setDraft(undefined);
      setPublicDraft(undefined);
      if (sent.largestCpu !== undefined && sent.publicPreviews === undefined) {
        message.success(saved.largestCpu === null ? 'No limit on a sandbox’s size' : `Largest sandbox set to ${cores(saved.largestCpu)}`);
      } else if (sent.publicPreviews !== undefined && sent.largestCpu === undefined) {
        message.success(saved.publicPreviews ? 'Public previews turned on' : 'Public previews turned off');
      } else {
        message.success('Sandbox settings saved');
      }
    },
    onError: (e: Error) => message.error("Couldn't change the setting", e.message),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => revokeAdminPreview(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: adminPublicPreviewsQuery().queryKey });
      message.success('Public preview revoked');
    },
    onError: (e: Error) => message.error("Couldn't revoke the preview", e.message),
  });

  if (settings.isPending || settings.isError) {
    return (
      <div className="settings-page">
        <SettingsHeader title="Sandboxes" description="How large an Orbit Cloud sandbox may be on this server." />
        {settings.isPending ? (
          <Spinner />
        ) : (
          <p className="admin-signin-error" role="alert">
            Couldn’t load the sandbox settings: {settings.error.message}
          </p>
        )}
      </div>
    );
  }

  const largestCpu = draft === undefined ? settings.data.largestCpu : draft;
  const publicPreviews = publicDraft === undefined ? settings.data.publicPreviews : publicDraft;
  const largestChanged = largestCpu !== settings.data.largestCpu;
  const publicChanged = publicPreviews !== settings.data.publicPreviews;
  const changed = largestChanged || publicChanged;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!changed) return;
    const body: SandboxAdminChange = {};
    if (largestChanged) body.largestCpu = largestCpu;
    if (publicChanged) body.publicPreviews = publicPreviews;
    save.mutate(body);
  };
  const routes = previews.data?.previews ?? [];

  return (
    <div className="settings-page settings-page--wide">
      <form className="admin-form" onSubmit={submit}>
        <SettingsHeader title="Sandboxes" description="How large an Orbit Cloud sandbox may be on this server." />
        <SettingsCard>
          <SettingsRow
            title={<label htmlFor={fieldId}>{LARGEST_SANDBOX_LABEL}</label>}
            description={largestSandboxText(largestCpu, settings.data.memoryGiBPerCore, settings.data.diskGiBPerCore)}
            control={
              <NumberInput
                id={fieldId}
                value={largestCpu}
                min={0.5}
                placeholder="No limit"
                style={{ width: 120 }}
                onValueChange={setDraft}
              />
            }
          />
          <SettingsRow
            title="Public previews"
            description="Allow account owners to approve public preview URLs for their sandboxes. Off by default; turning it off disables public access immediately."
            control={
              <Switch
                aria-label="Public previews"
                checked={publicPreviews}
                onCheckedChange={setPublicDraft}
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
          {previews.isPending ? (
            <div className="settings-row settings-empty">
              <Spinner />
            </div>
          ) : previews.isError ? (
            <div className="settings-row settings-empty">
              Couldn’t load active public routes: {previews.error.message}
            </div>
          ) : routes.length === 0 ? (
            <div className="settings-row settings-empty">No active public routes.</div>
          ) : (
            <table className="admin-previews-table">
              <thead>
                <tr>
                  <th>Host</th>
                  <th>Port</th>
                  <th>Owner</th>
                  <th>Public until</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {routes.map((route) => (
                  <tr key={route.id} data-preview-route-id={route.id}>
                    <td>{route.host}</td>
                    <td>{route.port}</td>
                    <td>{route.ownerEmail}</td>
                    <td>{formatPublicUntil(route.publicUntil)}</td>
                    <td>
                      <Button
                        size="small"
                        danger
                        loading={revoke.isPending && revoke.variables === route.id}
                        onClick={() => revoke.mutate(route.id)}
                      >
                        Revoke
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}
