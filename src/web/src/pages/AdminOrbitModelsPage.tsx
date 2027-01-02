import { queryOptions, useQuery } from '@tanstack/react-query';
import type { OrbitModelsAdminDay, OrbitModelsAdminUsage } from '@orbit/shared';
import { api } from '../api';
import { SettingsHeader, SettingsSection } from '../components/settings';
import { Spinner } from '../components/ui/Spinner';
import { TableFrame } from '../components/ui/Table';
import { useLocale } from '../lib/locale';

/** `GET /admin/orbit-models/usage` (docs/orbit-models-design.md §4, §5.3). */
export const orbitModelsAdminUsageQuery = () =>
  queryOptions({
    queryKey: ['admin', 'orbit-models', 'usage'] as const,
    queryFn: () => api<OrbitModelsAdminUsage>('/admin/orbit-models/usage'),
  });

/** Formats whole millionths of a currency as a decimal string without floating point. */
export function formatMicros(micros: string, currency: string): string {
  const raw = BigInt(micros);
  const neg = raw < 0n;
  const abs = neg ? -raw : raw;
  const whole = abs / 1_000_000n;
  const fracFull = (abs % 1_000_000n).toString().padStart(6, '0');
  const trimmed = fracFull.replace(/0+$/, '');
  const decimals = trimmed.length < 2 ? fracFull.slice(0, 2) : trimmed;
  const symbol = currency === 'CNY' ? '¥' : currency === 'USD' ? '$' : `${currency} `;
  return `${neg ? '-' : ''}${symbol}${whole.toString()}.${decimals}`;
}

function formatDayCharges(day: OrbitModelsAdminDay): string {
  const entries = Object.entries(day.charges).sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) return formatMicros('0', 'USD');
  return entries.map(([currency, amount]) => formatMicros(amount, currency)).join(' · ');
}

/**
 * Admin → Orbit models: shows each UTC day's recorded charges (per currency, never summed across currencies) and
 * DeepSeek's estimated USD cost for settled requests. DeepSeek exposes only current remaining balance to an API key.
 */
export function AdminOrbitModelsPage() {
  const { t } = useLocale();
  const usage = useQuery(orbitModelsAdminUsageQuery());

  return (
    <div className="settings-page settings-page--wide">
      <SettingsHeader title={t('admin.navOrbitModels')} description={t('admin.orbitModelsDesc')} />
      {usage.isPending ? (
        <Spinner />
      ) : usage.isError ? (
        <p className="admin-signin-error" role="alert">
          {t('admin.orbitModelsLoadError', { error: usage.error.message })}
        </p>
      ) : (
        <SettingsSection title={t('admin.navOrbitModels')} description={t('admin.orbitModelsFootNote')}>
          <TableFrame>
            <table className="orbit-table" aria-label={t('admin.navOrbitModels')}>
              <thead>
                <tr>
                  <th scope="col">{t('admin.orbitModelsColDay')}</th>
                  <th scope="col">{t('admin.orbitModelsColRequests')}</th>
                  <th scope="col">{t('admin.orbitModelsColCharged')}</th>
                  <th scope="col">{t('admin.orbitModelsColDeepSeekCost')}</th>
                </tr>
              </thead>
              <tbody>
                {usage.data.days.length === 0 ? (
                  <tr className="orbit-table-empty">
                    <td colSpan={4}>
                      <div>{t('admin.orbitModelsEmpty')}</div>
                    </td>
                  </tr>
                ) : (
                  usage.data.days.map((day) => (
                    <tr key={day.day} data-day={day.day}>
                      <td>{day.day}</td>
                      <td>
                        {day.peakRequests > 0
                          ? t('admin.orbitModelsPeakCount', { count: String(day.requests), peak: String(day.peakRequests) })
                          : String(day.requests)}
                      </td>
                      <td>{formatDayCharges(day)}</td>
                      <td>{formatMicros(day.deepseekCostUsd, 'USD')}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </TableFrame>
        </SettingsSection>
      )}
    </div>
  );
}
