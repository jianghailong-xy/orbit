import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import type { SandboxAdminChange, SandboxAdminSettings } from '@orbit/shared';
import { api, listAdminPublicPreviews, revokeAdminPreview } from '../api';
import { SettingsCard, SettingsHeader, SettingsRow, SettingsSection } from '../components/settings';
import { Button } from '../components/ui/Button';
import { NumberInput } from '../components/ui/NumberInput';
import { Spinner } from '../components/ui/Spinner';
import { Switch } from '../components/ui/Switch';
import { englishTranslator, useLocale, type Translator } from '../lib/locale';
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
  const { t, resolved: locale } = useLocale();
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
        message.success(
          saved.largestCpu === null
            ? t('admin.sandboxesNoLimitSaved')
            : t('admin.sandboxesLargestSaved', { cores: cores(saved.largestCpu, t) }),
        );
      } else if (sent.publicPreviews !== undefined && sent.largestCpu === undefined) {
        message.success(
          t(saved.publicPreviews ? 'admin.sandboxesPublicPreviewsSavedOn' : 'admin.sandboxesPublicPreviewsSavedOff'),
        );
      } else {
        message.success(t('admin.sandboxesSettingsSaved'));
      }
    },
    onError: (e: Error) => message.error(t('admin.couldNotChangeSetting'), e.message),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => revokeAdminPreview(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: adminPublicPreviewsQuery().queryKey });
      message.success(t('admin.sandboxesPreviewRevoked'));
    },
    onError: (e: Error) => message.error(t('admin.sandboxesPreviewRevokeError'), e.message),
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
          <SettingsRow
            title={t('admin.sandboxesPublicPreviewsLabel')}
            description={t('admin.sandboxesPublicPreviewsDesc')}
            control={
              <Switch
                aria-label={t('admin.sandboxesPublicPreviewsLabel')}
                checked={publicPreviews}
                onCheckedChange={setPublicDraft}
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

      <SettingsSection title={t('admin.sandboxesActivePublicRoutes')}>
        <SettingsCard>
          {previews.isPending ? (
            <div className="settings-row settings-empty">
              <Spinner />
            </div>
          ) : previews.isError ? (
            <div className="settings-row settings-empty">
              {t('admin.sandboxesActivePublicRoutesLoadError', { error: previews.error.message })}
            </div>
          ) : routes.length === 0 ? (
            <div className="settings-row settings-empty">{t('admin.sandboxesActivePublicRoutesEmpty')}</div>
          ) : (
            <div className="admin-previews-scroll" role="region" aria-label={t('admin.sandboxesActivePublicRoutes')} tabIndex={0}>
              <table className="admin-previews-table">
                <thead>
                  <tr>
                    <th>{t('admin.sandboxesColHost')}</th>
                    <th>{t('admin.sandboxesColPort')}</th>
                    <th>{t('admin.sandboxesColOwner')}</th>
                    <th>{t('admin.sandboxesColPublicUntil')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {routes.map((route) => (
                    <tr key={route.id} data-preview-route-id={route.id}>
                      <td>{route.host}</td>
                      <td>{route.port}</td>
                      <td>{route.ownerEmail}</td>
                      <td>{formatPublicUntil(route.publicUntil, locale)}</td>
                      <td>
                        <Button
                          size="small"
                          danger
                          loading={revoke.isPending && revoke.variables === route.id}
                          onClick={() => revoke.mutate(route.id)}
                        >
                          {t('admin.sandboxesRevoke')}
                        </Button>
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
