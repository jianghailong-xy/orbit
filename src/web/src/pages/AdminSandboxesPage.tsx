import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import type { SandboxAdminChange, SandboxAdminSettings } from '@orbit/shared';
import { api } from '../api';
import { SettingsCard, SettingsHeader, SettingsRow } from '../components/settings';
import { Button } from '../components/ui/Button';
import { NumberInput } from '../components/ui/NumberInput';
import { Spinner } from '../components/ui/Spinner';
import { useToast } from '../lib/toast';

/** `GET` and `PUT /admin/sandboxes` (docs/sandbox-design.md §5). */
export const sandboxAdminQuery = () =>
  queryOptions({
    queryKey: ['admin', 'sandboxes'] as const,
    queryFn: () => api<SandboxAdminSettings>('/admin/sandboxes'),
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
  const fieldId = useId();
  // undefined: untouched, the field shows what is saved.
  const [draft, setDraft] = useState<number | null | undefined>(undefined);
  const save = useMutation({
    mutationFn: (largestCpu: number | null) =>
      api<SandboxAdminSettings>('/admin/sandboxes', { method: 'PUT', body: { largestCpu } satisfies SandboxAdminChange }),
    onSuccess: (saved) => {
      qc.setQueryData(sandboxAdminQuery().queryKey, saved);
      setDraft(undefined);
      message.success(saved.largestCpu === null ? 'No limit on a sandbox’s size' : `Largest sandbox set to ${cores(saved.largestCpu)}`);
    },
    onError: (e: Error) => message.error("Couldn't change the setting", e.message),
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
  const changed = largestCpu !== settings.data.largestCpu;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (changed) save.mutate(largestCpu);
  };

  return (
    <form className="settings-page admin-form" onSubmit={submit}>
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
      </SettingsCard>
      <div className="admin-form-actions">
        <Button variant="primary" type="submit" disabled={!changed} loading={save.isPending}>
          Save
        </Button>
      </div>
    </form>
  );
}
