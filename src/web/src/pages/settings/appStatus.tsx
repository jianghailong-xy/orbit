import type { ReactNode } from 'react';
import { DatabaseOutlined, GlobalOutlined } from '@ant-design/icons';
import type { ServiceComponentView, ServiceState, ServiceView } from '../../api';
import { englishTranslator, type Translator } from '../../lib/locale';
import { formatPublicUntil } from '../../lib/sandboxRows';
import './Apps.css';

/** How Settings → Apps puts an app's state into words: the list and the drawer say the same. */

export type AppTone = 'healthy' | 'deploying' | 'warning' | 'danger' | 'stopped';

export const when = formatPublicUntil;

/** "38 min ago", or "just now". */
export function since(iso: string): string {
  const minutes = Math.floor((Date.now() - Date.parse(iso)) / 60_000);
  if (!(minutes >= 1)) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h ago`;
  const days = Math.floor(minutes / (24 * 60));
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}

export const coresText = (cpuMillis: number): string => `${cpuMillis / 1000} ${cpuMillis <= 1000 ? 'core' : 'cores'}`;

/** "web", "web and db", "web, worker and db". */
export const listText = (names: readonly string[]): string =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

export const publicLabel = (service: ServiceView): string =>
  service.publicUntil ? `Public until ${when(service.publicUntil)}` : 'Public until you turn it off';

/** "Postgres 17", from the image Orbit pins. */
const postgresName = ({ imageRef }: Pick<ServiceComponentView, 'imageRef'>): string =>
  `Postgres ${/^postgres:(\d+)/.exec(imageRef ?? '')?.[1] ?? ''}`.trim();

export const partLabel = (component: ServiceComponentView): string => (component.preset ? postgresName(component) : component.name);

/** What a component is made from. */
export const partKind = (component: ServiceComponentView): string =>
  component.preset ? postgresName(component)
    : component.sourceKind === 'SANDBOX' ? 'From a sandbox' : (component.imageRef ?? '').split('@')[0];

export function PartIcon({ component }: { component: Pick<ServiceComponentView, 'preset'> }): ReactNode {
  return component.preset === 'postgres' ? <DatabaseOutlined aria-hidden /> : <GlobalOutlined aria-hidden />;
}

export function serviceStateInfo(state: ServiceState, health?: ServiceView['health']): { label: string; tone: AppTone } {
  if (health === 'UNHEALTHY') return { label: 'Unhealthy', tone: 'warning' };
  switch (state) {
    case 'RUNNING':
      return { label: 'Healthy', tone: 'healthy' };
    case 'PROVISIONING':
    case 'DEPLOYING':
      return { label: 'Deploying', tone: 'deploying' };
    case 'QUEUED':
      return { label: 'Queued', tone: 'deploying' };
    case 'AWAITING_SECRETS':
      return { label: 'Awaiting secrets', tone: 'warning' };
    case 'CRASH_LOOP':
    case 'FAILED':
      return { label: state === 'FAILED' ? 'Failed' : 'Crash loop', tone: 'danger' };
    case 'STOPPED':
    case 'STOPPING':
    case 'DELETED':
    default:
      return { label: 'Stopped', tone: 'stopped' };
  }
}

export function Badge({ tone, children }: { tone: AppTone; children: ReactNode }) {
  return <span className="service-state-badge" data-tone={tone}>{children}</span>;
}

export const isRestoring = (service: ServiceView): boolean => service.state === 'DEPLOYING' && service.backup.restore?.state === 'RUNNING';

export function AppStateBadge({ service }: { service: ServiceView }) {
  const { label, tone } = isRestoring(service) ? { label: 'Restoring', tone: 'deploying' as const }
    // Only a new version is a deploy: a start or a restart keeps the one there is.
    : service.state === 'DEPLOYING' && service.health !== 'UNHEALTHY' && !service.nextRelease ? { label: 'Starting', tone: 'deploying' as const }
      : serviceStateInfo(service.state, service.health);
  return <Badge tone={tone}>{label}</Badge>;
}

export function serviceRunningNowLine(runningCount: number, cores: number): string {
  if (runningCount === 0) return 'Nothing is running right now';
  return `${runningCount === 1 ? '1 app' : `${runningCount} apps`} running (${coresText(cores * 1000)})`;
}

/** What is wrong with an app and what Orbit does about it, or null when there is nothing to say. */
export function appProblem(
  service: ServiceView,
  t: Translator['t'] = englishTranslator.t,
): { tone: 'warning' | 'danger'; text: string } | null {
  if (service.failure) return { tone: 'danger', text: service.failure };
  if (service.health === 'UNHEALTHY') {
    const from = service.unhealthySince ? ` since ${when(service.unhealthySince)}` : '';
    return { tone: 'warning', text: `Unhealthy${from}. ${service.healthDetail ?? ''}`.trim() };
  }
  if (service.state === 'CRASH_LOOP' && service.nextRetryAt) {
    return { tone: 'danger', text: `It keeps failing. Orbit tries again at ${when(service.nextRetryAt)}.` };
  }
  if (service.state === 'STOPPED' || service.state === 'STOPPING') {
    if (service.stopReason === 'PLAN_LIMIT') return { tone: 'warning', text: t('settings.servicesStoppedPlanLimit') };
    if (service.stopReason === 'PLAN_NOT_STARTED') return { tone: 'warning', text: t(service.planEnded ? 'settings.servicesStoppedPlanEnded' : 'settings.servicesStoppedPlanNotStarted') };
  }
  return null;
}

/** How old the newest copy of an app's data is, in a few words. */
export function backupNote({ backup }: Pick<ServiceView, 'backup'>): string {
  const at = backup.database?.completeUntil ?? backup.lastGoodAt;
  switch (backup.state) {
    case 'OFF': return 'Not backed up';
    case 'NOTHING_TO_BACK_UP': return 'No saved data';
    case 'WAITING': return 'Not backed up yet';
    case 'LATE': return backup.lastGoodAt ? `Backup is late, last one ${since(backup.lastGoodAt)}` : 'Backup is late';
    default: return at ? `Backed up ${since(at)}` : 'Not backed up yet';
  }
}
