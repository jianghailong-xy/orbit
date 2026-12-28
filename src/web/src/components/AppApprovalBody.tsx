import type { JSX, ReactNode } from 'react';
import { DatabaseOutlined, GlobalOutlined } from '@ant-design/icons';
import type { ApprovalInfo } from '../api';
import '../pages/settings/Apps.css';

/**
 * Orbit's asks about a hosted app (service_create, service_deploy, service_grow_disk and the rest). The server writes
 * what the card shows, and the owner's answer covers all of it (`service-approval.ts`), so all of it is drawn: each
 * variable with its value, and a secret by its name alone, which is the only thing of it the card has.
 */
export interface AppAsk {
  heading: string;
  confirm: string;
  input: Record<string, unknown>;
}

const WORDS: Record<string, (name: string, input: Record<string, unknown>) => [heading: string, confirm: string]> = {
  orbit_service_create: (name) => [`Create the app ${name}?`, 'Create app'],
  orbit_service_deploy: (name) => [`Deploy a new version of ${name}?`, 'Deploy'],
  orbit_service_rollback: (name) => [`Return ${name} to its previous version?`, 'Go back'],
  orbit_service_restart: (name) => [`Restart the app ${name}?`, 'Restart app'],
  orbit_service_stop: (name) => [`Stop the app ${name}?`, 'Stop app'],
  orbit_service_start: (name) => [`Start the app ${name}?`, 'Start app'],
  orbit_service_delete: (name) => [`Delete the app ${name}?`, 'Delete app'],
  orbit_service_grow_disk: (name, { diskGiB }) => [`Grow the disk of ${name} to ${String(diskGiB)} GiB?`, 'Grow disk'],
};

export const isAppAsk = (a: Pick<ApprovalInfo, 'toolName'>): boolean => Object.hasOwn(WORDS, a.toolName ?? '');

/** Null for any other card, and for one the server did not describe: that one is drawn as a plain call. */
export function appAsk(a: Pick<ApprovalInfo, 'toolName' | 'input'>): AppAsk | null {
  const input = (a.input ?? {}) as Record<string, unknown>;
  if (!isAppAsk(a) || typeof input.name !== 'string' || typeof input.action !== 'string') return null;
  const [heading, confirm] = WORDS[a.toolName!](`“${input.name}”`, input);
  return { heading, confirm, input };
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const texts = (value: unknown): string[] => (Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string') : []);

function Line({ label, children }: { label: string; children: ReactNode }) {
  return <div className="app-approval-line">{label}: {children}</div>;
}

function Component({ part }: { part: Record<string, unknown> }) {
  const environment = Object.entries((part.environment ?? {}) as Record<string, unknown>);
  const [secrets, setByOrbit, folders, notKept, after] = [part.secretsItNeeds, part.setByOrbit, part.keptFolders, part.notKept, part.startsAfter].map(texts);
  const database = text(part.source).startsWith('Postgres');
  return (
    <div className="app-fact" data-component={text(part.name)}>
      <div className="app-fact-main">
        <div className="app-fact-title">{database ? <DatabaseOutlined aria-hidden /> : <GlobalOutlined aria-hidden />}{text(part.name)}</div>
        <div className="app-approval-lines">
          <Line label="Made from">{text(part.source)}</Line>
          {text(part.command) && <Line label="Command"><code>{text(part.command)}</code></Line>}
          <Line label="Reached from">{text(part.reachableFrom)}, on port {String(part.port)}</Line>
          {text(part.user) && <Line label="Runs as">{text(part.user)}</Line>}
          {text(part.healthPath) && <Line label="Health check">{text(part.healthPath)}</Line>}
          {text(part.stopSignal) && <Line label="Stops on">{text(part.stopSignal)}</Line>}
          {after.length > 0 && <Line label="Starts after">{after.join(', ')}</Line>}
          {environment.length > 0 && (
            <div className="app-approval-line" data-group="environment">
              Environment variables:
              {environment.map(([name, value]) => <div key={name}><code>{`${name}=${String(value)}`}</code></div>)}
            </div>
          )}
          {secrets.length + setByOrbit.length > 0 && (
            <div className="app-approval-line" data-group="secrets">
              Secrets, by name only: {[...secrets, ...setByOrbit.map((name) => `${name} (set by Orbit)`)].join(', ')}
            </div>
          )}
          {folders.length > 0 && <Line label="Folders kept on the disk">{folders.join(', ')}</Line>}
          {notKept.map((one) => <div key={one} className="app-row-problem">{one}</div>)}
        </div>
      </div>
    </div>
  );
}

export function AppApprovalBody({ ask: { input } }: { ask: AppAsk }): JSX.Element {
  const creating = input.action === 'create';
  const components = (Array.isArray(input.components) ? input.components : []) as Record<string, unknown>[];
  const changes = texts(input.changes);
  const asked = components.flatMap((part) => texts(part.secretsItNeeds));
  const size = (value: unknown): string => `${String(value)} GiB`;
  const isPublic = input.visibility === 'public';
  const minutes = typeof input.publicMinutes === 'number' ? ` for ${input.publicMinutes} minutes` : '';
  return (
    <div className="app-dialog app-approval">
      {text(input.purpose) && <p>{text(input.purpose)}</p>}
      {text(input.url) && <p className="service-drawer-muted">{text(input.url)}</p>}
      {changes.length > 0 && <ul className="app-approval-list">{changes.map((change) => <li key={change}>{change}</li>)}</ul>}
      {components.length > 0 && <div className="app-facts">{components.map((part) => <Component key={text(part.name)} part={part} />)}</div>}
      {typeof input.diskGiB === 'number' && (
        <div className="approval-meta">
          {typeof input.cpu === 'number' && <span>{input.cpu} {input.cpu <= 1 ? 'core' : 'cores'} · {Number(input.memoryMiB) / 1024} GiB memory</span>}
          <span>{typeof input.diskGiBNow === 'number' ? `Disk from ${size(input.diskGiBNow)} to ${size(input.diskGiB)}` : `${size(input.diskGiB)} disk`}</span>
          {text(input.usedNow) && <span>{text(input.usedNow)} used now</span>}
          {typeof input.monthlyCoreHours === 'number' && <span>About {input.monthlyCoreHours} core-hours a month</span>}
          {typeof input.backups === 'boolean' && <span className={input.backups ? undefined : 'is-warn'}>{input.backups ? 'Backups on' : 'No backups'}</span>}
          {creating && <span className={isPublic ? 'is-warn' : undefined}>{isPublic ? `Public${minutes}` : 'Only you can open it'}</span>}
        </div>
      )}
      {text(input.publicAccess) && <p className="service-drawer-muted">Public access: {text(input.publicAccess)}</p>}
      {[input.afterDeploy, input.noLongerMounted, input.notice].map(text).filter(Boolean).map((line) => (
        <p key={line} className="service-drawer-muted">{line}</p>
      ))}
      {creating && asked.length > 0 && (
        <p className="service-drawer-muted">You will be asked for {asked.join(', ')} next. Agents never see the values.</p>
      )}
    </div>
  );
}
