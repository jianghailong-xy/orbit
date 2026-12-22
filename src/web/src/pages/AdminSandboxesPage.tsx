import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import type { SandboxAdminChange, SandboxAdminSettings } from '@orbit/shared';
import { api } from '../api';
import { SettingsCard, SettingsHeader, SettingsRow } from '../components/settings';
import { Button } from '../components/ui/Button';
import { NumberInput } from '../components/ui/NumberInput';
import { Spinner } from '../components/ui/Spinner';
import { englishTranslator, useLocale, type Translator } from '../lib/locale';
import { useToast } from '../lib/toast';

/** `GET` and `PUT /admin/sandboxes` (docs/sandbox-design.md §5). */
export const sandboxAdminQuery = () =>
  queryOptions({
    queryKey: ['admin', 'sandboxes'] as const,
    queryFn: () => api<SandboxAdminSettings>('/admin/sandboxes'),
  });

export const LARGEST_SANDBOX_LABEL = englishTranslator.t('admin.sandboxesLargestLabel');

/** "16 cores", "1 core", "0.5 cores". */
const cores = (cpu: number, t: Translator['t'] = englishTranslator.t): string =>
  Number.isInteger(cpu) ? t('admin.sandboxesCoresCount', { count: cpu }) : t('admin.sandboxesCoresDecimal', { cores: String(cpu) });

/** What the limit in the field means: the memory and disk that come with it, or that nothing but the cluster bounds a sandbox. */
export function largestSandboxText(
  largestCpu: number | null,
  memoryGiBPerCore: number,
  diskGiBPerCore: number,
  t: Translator['t'] = englishTranslator.t,
): string {
  if (largestCpu === null) {
    return t('admin.sandboxesLargestUnlimitedDesc', {
      memoryGiB: String(memoryGiBPerCore),
      diskGiB: String(diskGiBPerCore),
    });
  }
  return t('admin.sandboxesLargestLimitedDesc', {
    memoryGiB: String(memoryGiBPerCore),
    diskGiB: String(diskGiBPerCore),
    cores: cores(largestCpu, t),
    memoryTotal: String(largestCpu * memoryGiBPerCore),
    diskTotal: String(Math.ceil(largestCpu * diskGiBPerCore)),
  });
}

/**
 * Admin → Sandboxes (docs/sandbox-design.md §5): the largest sandbox an account may create or wake, in CPU cores.
 * 16 until an administrator changes it; an empty field is no limit. It holds from the next create and the next wake.
 */
export function AdminSandboxesPage() {
  const { t } = useLocale();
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
      message.success(
        saved.largestCpu === null
          ? t('admin.sandboxesNoLimitSaved')
          : t('admin.sandboxesLargestSaved', { cores: cores(saved.largestCpu, t) }),
      );
    },
    onError: (e: Error) => message.error(t('admin.couldNotChangeSetting'), e.message),
  });

  if (settings.isPending || settings.isError) {
    return (
      <div className="settings-page">
        <SettingsHeader title={t('admin.navSandboxes')} description={t('admin.sandboxesDesc')} />
        {settings.isPending ? (
          <Spinner />
        ) : (
          <p className="admin-signin-error" role="alert">
            {t('admin.sandboxesLoadError', { error: settings.error.message })}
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
      <SettingsHeader title={t('admin.navSandboxes')} description={t('admin.sandboxesDesc')} />
      <SettingsCard>
        <SettingsRow
          title={<label htmlFor={fieldId}>{t('admin.sandboxesLargestLabel')}</label>}
          description={largestSandboxText(largestCpu, settings.data.memoryGiBPerCore, settings.data.diskGiBPerCore, t)}
          control={
            <NumberInput
              id={fieldId}
              value={largestCpu}
              min={0.5}
              placeholder={t('admin.sandboxesNoLimit')}
              style={{ width: 120 }}
              onValueChange={setDraft}
            />
          }
        />
      </SettingsCard>
      <div className="admin-form-actions">
        <Button variant="primary" type="submit" disabled={!changed} loading={save.isPending}>
          {t('common.save')}
        </Button>
      </div>
    </form>
  );
}
