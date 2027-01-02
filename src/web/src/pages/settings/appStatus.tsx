import type { ReactNode } from 'react';
import { DatabaseOutlined, GlobalOutlined } from '@ant-design/icons';
import { formatUiNumber, type UiLanguage } from '@orbit/shared';
import type { ServiceComponentView, ServiceState, ServiceView } from '../../api';
import { englishTranslator, useLocale, type Translator } from '../../lib/locale';
import { formatPublicUntil } from '../../lib/sandboxRows';
import './Apps.css';

/** How Settings → Apps puts an app's state into words: the list and the drawer say the same. */

export type AppTone = 'healthy' | 'deploying' | 'warning' | 'danger' | 'stopped';

export const when = formatPublicUntil;

/** "38 min ago", or "just now". */
export function since(iso: string, t: Translator['t'] = englishTranslator.t): string {
  const minutes = Math.floor((Date.now() - Date.parse(iso)) / 60_000);
  if (!(minutes >= 1)) return t('settings.servicesJustNow');
  if (minutes < 60) return t('settings.servicesMinutesAgo', { minutes: String(minutes) });
  if (minutes < 24 * 60) return t('settings.servicesHoursAgo', { hours: String(Math.floor(minutes / 60)) });
  const days = Math.floor(minutes / (24 * 60));
  return t(days === 1 ? 'settings.servicesDayAgo' : 'settings.servicesDaysAgo', { days: String(days) });
}

export function coresText(
  cpuMillis: number,
  t: Translator['t'] = englishTranslator.t,
  locale: UiLanguage = 'en',
): string {
  const cores = formatUiNumber(cpuMillis / 1000, locale, { maximumFractionDigits: 2 });
  return t(cpuMillis <= 1000 ? 'settings.servicesCoreSingle' : 'settings.servicesCorePlural', { cores });
}

/** "web", "web and db", "web, worker and db". */
export function listText(names: readonly string[], t: Translator['t'] = englishTranslator.t): string {
  if (names.length < 2) return names.join('');
  return `${names.slice(0, -1).join(t('settings.servicesListComma'))}${t('settings.servicesListAnd')}${names[names.length - 1]}`;
}

export function publicLabel(
  service: ServiceView,
  t: Translator['t'] = englishTranslator.t,
  locale: UiLanguage = 'en',
): string {
  return service.publicUntil
    ? t('settings.servicesPublicUntil', { time: when(service.publicUntil, locale) })
    : t('settings.servicesPublicUntilOff');
}

/** "Postgres 17", from the image Orbit pins. */
const postgresName = ({ imageRef }: Pick<ServiceComponentView, 'imageRef'>): string =>
  `Postgres ${/^postgres:(\d+)/.exec(imageRef ?? '')?.[1] ?? ''}`.trim();

export const partLabel = (component: ServiceComponentView): string => (component.preset ? postgresName(component) : component.name);

/** What a component is made from. */
export const partKind = (component: ServiceComponentView, t: Translator['t'] = englishTranslator.t): string =>
  component.preset ? postgresName(component)
    : component.sourceKind === 'SANDBOX' ? t('settings.servicesFromSandbox') : (component.imageRef ?? '').split('@')[0];

export function PartIcon({ component }: { component: Pick<ServiceComponentView, 'preset'> }): ReactNode {
  return component.preset === 'postgres' ? <DatabaseOutlined aria-hidden /> : <GlobalOutlined aria-hidden />;
}

export function serviceStateInfo(
  state: ServiceState,
  health?: ServiceView['health'],
  t: Translator['t'] = englishTranslator.t,
): { label: string; tone: AppTone } {
  if (health === 'UNHEALTHY') return { label: t('settings.servicesStateUnhealthy'), tone: 'warning' };
  switch (state) {
    case 'RUNNING':
      return { label: t('settings.servicesStateHealthy'), tone: 'healthy' };
    case 'PROVISIONING':
    case 'DEPLOYING':
      return { label: t('settings.servicesStateDeploying'), tone: 'deploying' };
    case 'QUEUED':
      return { label: t('settings.servicesStateQueued'), tone: 'deploying' };
    case 'AWAITING_SECRETS':
      return { label: t('settings.servicesStateAwaitingSecrets'), tone: 'warning' };
    case 'CRASH_LOOP':
    case 'FAILED':
      return { label: t(state === 'FAILED' ? 'settings.servicesStateFailed' : 'settings.servicesStateCrashLoop'), tone: 'danger' };
    case 'STOPPED':
    case 'STOPPING':
    case 'DELETED':
    default:
      return { label: t('settings.servicesStateStopped'), tone: 'stopped' };
  }
}

export function Badge({ tone, children }: { tone: AppTone; children: ReactNode }) {
  return <span className="service-state-badge" data-tone={tone}>{children}</span>;
}

export const isRestoring = (service: ServiceView): boolean => service.state === 'DEPLOYING' && service.backup.restore?.state === 'RUNNING';

export function AppStateBadge({ service }: { service: ServiceView }) {
  const { t } = useLocale();
  const { label, tone } = isRestoring(service) ? { label: t('settings.servicesStateRestoring'), tone: 'deploying' as const }
    // Only a new version is a deploy: a start or a restart keeps the one there is.
    : service.state === 'DEPLOYING' && service.health !== 'UNHEALTHY' && !service.nextRelease
      ? { label: t('settings.servicesStateStarting'), tone: 'deploying' as const }
      : serviceStateInfo(service.state, service.health, t);
  return <Badge tone={tone}>{label}</Badge>;
}

export function serviceRunningNowLine(
  runningCount: number,
  cores: number,
  t: Translator['t'] = englishTranslator.t,
  locale: UiLanguage = 'en',
): string {
  if (runningCount === 0) return t('settings.servicesRunningNone');
  const coresLabel = coresText(cores * 1000, t, locale);
  return runningCount === 1
    ? t('settings.servicesRunningOne', { cores: coresLabel })
    : t('settings.servicesRunningMany', { count: String(runningCount), cores: coresLabel });
}

/** What is wrong with an app and what Orbit does about it, or null when there is nothing to say. */
export function appProblem(
  service: ServiceView,
  t: Translator['t'] = englishTranslator.t,
  locale: UiLanguage = 'en',
): { tone: 'warning' | 'danger'; text: string } | null {
  if (service.failure) return { tone: 'danger', text: service.failure };
  if (service.health === 'UNHEALTHY') {
    const detail = service.healthDetail?.trim() ?? '';
    if (service.unhealthySince) {
      const time = when(service.unhealthySince, locale);
      return {
        tone: 'warning',
        text: detail
          ? t('settings.servicesProblemUnhealthySince', { time, detail })
          : t('settings.servicesProblemUnhealthySinceNoDetail', { time }),
      };
    }
    return {
      tone: 'warning',
      text: detail
        ? t('settings.servicesProblemUnhealthy', { detail })
        : t('settings.servicesProblemUnhealthyNoDetail'),
    };
  }
  if (service.state === 'CRASH_LOOP' && service.nextRetryAt) {
    return { tone: 'danger', text: t('settings.servicesProblemCrashLoopRetry', { time: when(service.nextRetryAt, locale) }) };
  }
  if (service.state === 'STOPPED' || service.state === 'STOPPING') {
    if (service.stopReason === 'PLAN_LIMIT') return { tone: 'warning', text: t('settings.servicesStoppedPlanLimit') };
    if (service.stopReason === 'PLAN_NOT_STARTED') return { tone: 'warning', text: t(service.planEnded ? 'settings.servicesStoppedPlanEnded' : 'settings.servicesStoppedPlanNotStarted') };
  }
  return null;
}

/** How old the newest copy of an app's data is, in a few words. */
export function backupNote({ backup }: Pick<ServiceView, 'backup'>, t: Translator['t'] = englishTranslator.t): string {
  const at = backup.database?.completeUntil ?? backup.lastGoodAt;
  switch (backup.state) {
    case 'OFF': return t('settings.servicesBackupOff');
    case 'NOTHING_TO_BACK_UP': return t('settings.servicesBackupNothing');
    case 'WAITING': return t('settings.servicesBackupWaiting');
    case 'LATE': return backup.lastGoodAt
      ? t('settings.servicesBackupLateAt', { ago: since(backup.lastGoodAt, t) })
      : t('settings.servicesBackupLate');
    default: return at ? t('settings.servicesBackupOk', { ago: since(at, t) }) : t('settings.servicesBackupWaiting');
  }
}
